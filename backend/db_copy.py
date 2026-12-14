"""Copy all Resource360 data between a SQL database and MongoDB, in either direction, then verify it.

    python db_copy.py sql-to-mongo [--sql-url URL] [--mongo-db NAME] [--replace]
    python db_copy.py mongo-to-sql [--sql-url URL] [--mongo-db NAME] [--replace] [--create-schema]
    python db_copy.py verify       [--sql-url URL] [--mongo-db NAME]

--sql-url   defaults to DATABASE_URL, --mongo-db to MONGODB_DB (MONGODB_URI is always read from backend/.env).
--replace   allows overwriting a target that already holds data (otherwise the copy refuses).
--create-schema (mongo-to-sql) creates missing tables from the models. For PostgreSQL prefer `alembic upgrade head`
            first, so Alembic keeps tracking the schema.

The source is only read. Every table is copied with its ids unchanged, and afterwards every row of every table is
compared between the two databases (timestamps to the millisecond, the precision MongoDB stores).
See docs/DATABASE_BACKENDS.md for the full switch-over steps.
"""
import argparse
import sys
from datetime import datetime

from pymongo import MongoClient
from sqlalchemy import create_engine, select, func, inspect, text, update

from app.core.config import settings
from app.db import Base
import app.models  # noqa: F401
from app.mongo_store import META, row_to_doc, doc_to_row


def _ms(v):
    return v.replace(microsecond=v.microsecond // 1000 * 1000) if isinstance(v, datetime) else v


def _norm(table, row):
    return tuple(_ms(row[c.name]) for c in table.columns)


def sql_rows(engine, table):
    with engine.connect() as c:
        return [dict(r) for r in c.execute(select(table)).mappings().all()]


def mongo_rows(mdb, table):
    return [doc_to_row(table, d) for d in mdb[table.name].find({})]


def verify(engine, mdb):
    ok = True
    print(f"{'table':38} {'sql':>7} {'mongo':>7}  result")
    for t in Base.metadata.sorted_tables:
        a = sorted((_norm(t, r) for r in sql_rows(engine, t)), key=repr)
        b = sorted((_norm(t, r) for r in mongo_rows(mdb, t)), key=repr)
        same = a == b
        ok &= same
        print(f"{t.name:38} {len(a):>7} {len(b):>7}  {'identical' if same else 'DIFFERENT'}")
    print("ALL TABLES IDENTICAL" if ok else "DIFFERENCES FOUND")
    return ok


def sql_to_mongo(engine, client, mdb, replace):
    tables = Base.metadata.sorted_tables
    existing = {t.name: mdb[t.name].estimated_document_count() for t in tables}
    if any(existing.values()) and not replace:
        sys.exit(f"MongoDB database {mdb.name!r} already holds data {[(k, v) for k, v in existing.items() if v]}; "
                 "use --replace to overwrite it")
    data = {t.name: [row_to_doc(t, r) for r in sql_rows(engine, t)] for t in tables}
    with client.start_session() as s:
        def write(s):
            for t in tables:
                mdb[t.name].delete_many({}, session=s)
                if data[t.name]:
                    mdb[t.name].insert_many(data[t.name], session=s)
            # new data version: every running server reloads its working copy before its next request
            mdb[META].update_one({"_id": "state"}, {"$inc": {"version": 1}}, upsert=True, session=s)
        s.with_transaction(write)
    print(f"copied {sum(len(v) for v in data.values())} rows from {engine.url.render_as_string(hide_password=True)} "
          f"to MongoDB database {mdb.name!r}")


def mongo_to_sql(engine, mdb, replace, create_schema):
    tables = Base.metadata.sorted_tables
    names = set(inspect(engine).get_table_names())
    missing = [t.name for t in tables if t.name not in names]
    if missing:
        if not create_schema:
            sys.exit(f"target is missing tables {missing}: run `alembic upgrade head` against it, or pass --create-schema")
        Base.metadata.create_all(engine)
    data = {t.name: mongo_rows(mdb, t) for t in tables}
    dialect = engine.dialect.name
    with engine.begin() as c:
        counts = {t.name: c.execute(select(func.count()).select_from(t)).scalar() for t in tables}
        if any(counts.values()):
            if not replace:
                sys.exit(f"target already holds data {[(k, v) for k, v in counts.items() if v]}; use --replace to overwrite it")
            for t in reversed(tables):
                c.execute(t.delete())
        for t in tables:
            rows = data[t.name]
            if not rows:
                continue
            # self-references (resources -> reporting manager etc.): insert them empty, fill in once every row exists
            selfref = [fk.parent.name for fk in t.foreign_keys if fk.column.table is t]
            first = [{**r, **{k: None for k in selfref}} for r in rows] if selfref else rows
            if dialect == "mssql" and "id" in t.c:
                c.execute(text(f"SET IDENTITY_INSERT {t.name} ON"))
            c.execute(t.insert(), first)
            if dialect == "mssql" and "id" in t.c:
                c.execute(text(f"SET IDENTITY_INSERT {t.name} OFF"))
            pk = list(t.primary_key.columns)[0]
            for r in rows:
                vals = {k: r[k] for k in selfref if r[k] is not None}
                if vals:
                    c.execute(update(t).where(pk == r[pk.name]).values(**vals))
        if dialect == "postgresql":   # next new id continues after the copied ones
            for t in tables:
                if "id" in t.c and t.c.id.primary_key and data[t.name]:
                    c.execute(text(f"SELECT setval(pg_get_serial_sequence('{t.name}', 'id'), "
                                   f"(SELECT MAX(id) FROM {t.name}))"))
    print(f"copied {sum(len(v) for v in data.values())} rows from MongoDB database {mdb.name!r} "
          f"to {engine.url.render_as_string(hide_password=True)}")


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("direction", choices=["sql-to-mongo", "mongo-to-sql", "verify"])
    ap.add_argument("--sql-url", default=settings.database_url)
    ap.add_argument("--mongo-db", default=settings.mongodb_db)
    ap.add_argument("--replace", action="store_true")
    ap.add_argument("--create-schema", action="store_true")
    a = ap.parse_args()
    if not settings.mongodb_uri:
        sys.exit("MONGODB_URI is not set in backend/.env")
    engine = create_engine(a.sql_url)
    client = MongoClient(settings.mongodb_uri, tz_aware=False)
    mdb = client[a.mongo_db]
    if a.direction == "sql-to-mongo":
        sql_to_mongo(engine, client, mdb, a.replace)
    elif a.direction == "mongo-to-sql":
        mongo_to_sql(engine, mdb, a.replace, a.create_schema)
    sys.exit(0 if verify(engine, mdb) else 1)


if __name__ == "__main__":
    main()
