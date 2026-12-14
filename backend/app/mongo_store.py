"""MongoDB Atlas as the system of record, with the application's SQL code unchanged.

How it works
------------
* Every table is a MongoDB collection with the same name; every row is one document with the same field names.
  `_id` is the row's primary key (the integer id, or a small document for composite keys such as resource_skills).
  Dates are stored as BSON dates at midnight. Nothing else is renamed or nested, so copying data back to
  PostgreSQL / Azure SQL is a straight copy (db_copy.py).
* Each server process keeps an in-memory SQLite working copy built from the same SQLAlchemy models. All queries,
  joins, totals and constraint checks run there exactly as they do on PostgreSQL, foreign keys included.
* Triggers record every row a transaction inserts, updates or deletes (cascades included). When the session
  commits, those rows are written to MongoDB in ONE MongoDB transaction, together with a +1 on a global data
  version (collection `_r360_meta`). If the MongoDB write fails, the commit fails and nothing is saved anywhere.
* Before each session the process compares its version with MongoDB's; if anyone else has saved since, it reloads
  the working copy (a consistent snapshot read). If two processes save at the same moment, the second one's
  version no longer matches: its commit is refused with 409 and it reloads, so nobody overwrites anyone.
* Requests are served one at a time per process (`request_lock`): the working copy is a single connection.
"""
import json
import threading
from datetime import date, datetime
from zoneinfo import ZoneInfo

from fastapi import HTTPException
from pymongo import MongoClient, ReplaceOne, DeleteOne
from pymongo.errors import DuplicateKeyError
from pymongo.read_concern import ReadConcern
from pymongo.write_concern import WriteConcern
from sqlalchemy import create_engine, event, select, and_, Date, DateTime, String, Text
from sqlalchemy.ext.compiler import compiles
from sqlalchemy.dialects.sqlite.base import DATETIME as SQLITE_DATETIME
from sqlalchemy.orm import Session
from sqlalchemy.pool import StaticPool

META = "_r360_meta"
CHANGES = "_r360_changes"


# ---------- text ordering like PostgreSQL's en_US.UTF-8 ----------
# SQLite sorts text byte by byte ("Zebra" before "apple"); PostgreSQL's en_US collation ignores case first. The
# working copy's text columns use this collation so lists (clients, projects, ...) come back in the same order.
# Only identical strings compare equal, so equality and unique constraints stay case-sensitive, as in PostgreSQL.
def _r360_collation(a, b):
    ka, kb = (a.casefold(), a.swapcase(), a), (b.casefold(), b.swapcase(), b)
    return (ka > kb) - (ka < kb)


def _string_ddl(element, compiler, **kw):
    ddl = compiler.visit_text(element, **kw) if isinstance(element, Text) else compiler.visit_string(element, **kw)
    if getattr(compiler.dialect, "r360_collation", False) and element.collation is None:
        ddl += " COLLATE r360"
    return ddl


compiles(String, "sqlite")(_string_ddl)
compiles(Text, "sqlite")(_string_ddl)


# ---------- timestamps like PostgreSQL's "timestamp without time zone" ----------
# The app writes timezone-aware UTC timestamps. PostgreSQL converts them to its TimeZone (Asia/Kolkata) and drops the
# zone; SQLite would keep the UTC wall time and drop the zone, putting new rows 5h30 "before" older ones. This type
# replaces the working copy's DATETIME so aware values are converted the PostgreSQL way (settings.db_timezone).
class _LocalDateTime(SQLITE_DATETIME):
    def bind_processor(self, dialect):
        base = super().bind_processor(dialect)
        tz = dialect.r360_tz

        def process(v):
            if isinstance(v, datetime) and v.tzinfo is not None:
                v = v.astimezone(tz).replace(tzinfo=None)
            return base(v) if base else v
        return process


class DataChangedConflict(HTTPException):
    def __init__(self):
        super().__init__(409, "Someone else saved changes at the same time. Nothing was saved: reload and try again.")


# ---------- row <-> document conversion (shared with db_copy.py) ----------
def to_mongo_value(v):
    if isinstance(v, date) and not isinstance(v, datetime):
        return datetime(v.year, v.month, v.day)
    return v


def doc_id(table, row):
    pk = [c.name for c in table.primary_key.columns]
    return row[pk[0]] if len(pk) == 1 else {k: row[k] for k in pk}


def row_to_doc(table, row):
    doc = {c.name: to_mongo_value(row[c.name]) for c in table.columns}
    doc["_id"] = doc_id(table, row)
    return doc


def doc_to_row(table, doc):
    row = {}
    for c in table.columns:
        v = doc.get(c.name)
        if v is None and c.name not in doc and c.default is not None and c.default.is_scalar:
            v = c.default.arg                       # field added to the model after the document was written
        if isinstance(c.type, Date) and not isinstance(c.type, DateTime) and isinstance(v, datetime):
            v = v.date()
        row[c.name] = v
    return row


class MongoStore:
    def __init__(self, uri, dbname, metadata, timezone="Asia/Kolkata"):
        if not uri:
            raise RuntimeError("DB_BACKEND=mongo needs MONGODB_URI in backend/.env")
        self.client = MongoClient(uri, serverSelectionTimeoutMS=20000, tz_aware=False)
        self.dbname = dbname
        self.mdb = self.client.get_database(dbname, write_concern=WriteConcern("majority"))
        self.metadata = metadata
        self.engine = create_engine("sqlite://", poolclass=StaticPool, connect_args={"check_same_thread": False})
        self.engine.dialect.r360_collation = True     # only this engine's tables get the collation
        self.engine.dialect.r360_tz = ZoneInfo(timezone)
        self.engine.dialect.colspecs = {**self.engine.dialect.colspecs, DateTime: _LocalDateTime}
        event.listen(self.engine, "connect", self._on_connect)
        self.request_lock = threading.Lock()   # held by get_db for a whole request (may be released by another thread)
        self._sync_lock = threading.RLock()
        self.version = None                     # MongoDB data version the working copy reflects
        self._schema_ready = False
        self._sessionmaker_cls = type("MongoBackedSession", (Session,), {})
        event.listen(self._sessionmaker_cls, "before_commit", self._push)
        # If MongoDB accepted a push but the working copy then rolls back, it no longer matches: force a reload.
        event.listen(self._sessionmaker_cls, "after_rollback", self._after_rollback)
        event.listen(self._sessionmaker_cls, "after_commit", lambda s: s.info.pop("r360_pushed", None))
        event.listen(metadata, "after_create", self._after_create)
        event.listen(metadata, "after_drop", self._after_drop)

    @staticmethod
    def _on_connect(con, rec):
        con.create_collation("r360", _r360_collation)
        con.execute("PRAGMA foreign_keys=ON")

    # ---------- sessions ----------
    def session(self):
        self.ensure_fresh()
        return self._sessionmaker_cls(bind=self.engine, autoflush=False)

    def ensure_fresh(self):
        with self._sync_lock:
            self._ensure_schema()
            meta = self.mdb[META].find_one({"_id": "state"}) or {"version": 0}
            if meta["version"] != self.version:
                self._reload()

    # ---------- schema / change capture in the working copy ----------
    def _ensure_schema(self):
        if not self._schema_ready:
            import app.models  # noqa: F401  (registers every table on the metadata)
            self.metadata.create_all(self.engine)   # after_create adds the change-capture triggers
            self._schema_ready = True

    def _after_create(self, target, connection, tables=(), **kw):
        if connection.engine is not self.engine:
            return
        connection.exec_driver_sql(f"CREATE TABLE IF NOT EXISTS {CHANGES} (tbl TEXT NOT NULL, pk TEXT NOT NULL)")
        for t in tables:
            cols = [c.name for c in t.primary_key.columns]
            for op, ref in (("INSERT", "NEW"), ("UPDATE", "NEW"), ("DELETE", "OLD")):
                key = "json_object(" + ", ".join(f"'{c}', {ref}.{c}" for c in cols) + ")"
                extra = ""
                if op == "UPDATE":   # a changed primary key also removes the old document
                    old = "json_object(" + ", ".join(f"'{c}', OLD.{c}" for c in cols) + ")"
                    extra = f" INSERT INTO {CHANGES} VALUES ('{t.name}', {old});"
                connection.exec_driver_sql(
                    f"CREATE TRIGGER IF NOT EXISTS r360_{t.name}_{op.lower()} AFTER {op} ON {t.name} "
                    f"BEGIN INSERT INTO {CHANGES} VALUES ('{t.name}', {key});{extra} END")

    def _after_drop(self, target, connection, tables=(), **kw):
        """drop_all() on the working copy (only the test suite does this) also empties the MongoDB collections."""
        if connection.engine is not self.engine:
            return
        if not self.dbname.endswith("_test"):
            raise RuntimeError(f"Refusing to drop MongoDB data in database {self.dbname!r}: only *_test databases may be dropped")
        # Every collection of the metadata, not only the tables that happened to exist in this process's working copy.
        for t in getattr(target, "sorted_tables", tables):
            self.mdb[t.name].delete_many({})
        connection.exec_driver_sql(f"DROP TABLE IF EXISTS {CHANGES}")
        self.version = self.mdb[META].find_one_and_update({"_id": "state"}, {"$inc": {"version": 1}}, upsert=True,
                                                          return_document=True)["version"]
        self._schema_ready = False

    # ---------- MongoDB -> working copy ----------
    def _reload(self):
        tables = self.metadata.sorted_tables
        with self.client.start_session() as s:
            with s.start_transaction(read_concern=ReadConcern("snapshot")):   # version + data from one point in time
                version = (self.mdb[META].find_one({"_id": "state"}, session=s) or {"version": 0})["version"]
                data = {t.name: [doc_to_row(t, d) for d in self.mdb[t.name].find({}, session=s)] for t in tables}
        conn = self.engine.raw_connection()   # StaticPool: the one shared connection
        try:
            cur = conn.cursor()
            cur.execute("PRAGMA foreign_keys=OFF")
            for t in reversed(tables):
                cur.execute(f"DELETE FROM {t.name}")
            conn.commit()
        finally:
            conn.close()
        with self.engine.begin() as c:
            c.exec_driver_sql("PRAGMA defer_foreign_keys=ON")
            for t in tables:
                if data[t.name]:
                    c.execute(t.insert(), data[t.name])
            c.exec_driver_sql(f"DELETE FROM {CHANGES}")
        with self.engine.connect() as c:
            c.exec_driver_sql("PRAGMA foreign_keys=ON")
        self.version = version

    def _after_rollback(self, session):
        if session.info.pop("r360_pushed", None):
            self.version = None

    # ---------- working copy -> MongoDB (on every commit) ----------
    def _push(self, session):
        session.flush()
        conn = session.connection()
        changed = conn.exec_driver_sql(f"SELECT DISTINCT tbl, pk FROM {CHANGES}").all()
        if not changed:
            return
        tables = self.metadata.tables
        ops = {}
        for tbl, pk in changed:
            t = tables[tbl]
            key = json.loads(pk)
            row = conn.execute(select(t).where(and_(*[t.c[k] == v for k, v in key.items()]))).mappings().first()
            _id = key[next(iter(key))] if len(key) == 1 else key
            if row is None:
                ops.setdefault(tbl, []).append(DeleteOne({"_id": _id}))
            else:
                doc = row_to_doc(t, row)
                ops.setdefault(tbl, []).append(ReplaceOne({"_id": doc["_id"]}, doc, upsert=True))

        expected = self.version or 0

        def write(s):
            # Claims the next version only if nobody saved since our working copy was loaded; otherwise the upsert
            # tries to insert a second "state" document and fails with a duplicate key -> conflict.
            self.mdb[META].update_one({"_id": "state", "version": expected}, {"$inc": {"version": 1}},
                                      upsert=True, session=s)
            for name, batch in ops.items():
                self.mdb[name].bulk_write(batch, ordered=True, session=s)

        try:
            with self.client.start_session() as s:
                s.with_transaction(write)
        except DuplicateKeyError:
            self.version = None          # stale: reload before the next session
            raise DataChangedConflict()
        except Exception as e:
            if "E11000" in str(e) and f"{META}" in str(e):
                self.version = None
                raise DataChangedConflict()
            self.version = None
            raise
        self.version = expected + 1
        session.info["r360_pushed"] = True
        conn.exec_driver_sql(f"DELETE FROM {CHANGES}")
