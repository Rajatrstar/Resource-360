# Database backends: PostgreSQL / Azure SQL and MongoDB Atlas

Resource360 can keep its data in a SQL database (PostgreSQL today, Azure SQL later) or in MongoDB Atlas.
One setting in `backend/.env` chooses which, with no code change:

| `DB_BACKEND` | Data lives in | Connection settings |
|---|---|---|
| `sql` (default) | PostgreSQL, Azure SQL, any SQLAlchemy database | `DATABASE_URL` |
| `mongo` | MongoDB Atlas | `MONGODB_URI`, `MONGODB_DB`, `DB_TIMEZONE` |

## How the MongoDB mode works

* Every table is a MongoDB collection with the same name, and every row one document with the same fields and the
  same id (`_id`). Nothing is renamed or nested, so data copies between SQL and MongoDB one-to-one, in both directions.
* The application code is the same in both modes. In MongoDB mode each backend server keeps an in-memory SQL working
  copy (SQLite, built from the same models) where every query, total and validation rule runs as it does on
  PostgreSQL, foreign keys and unique rules included. See `backend/app/mongo_store.py`.
* Every save is written to MongoDB in one MongoDB transaction. If it fails, nothing is saved.
* Before each request the server checks MongoDB's data version and reloads its working copy if someone else saved.
  If two people save at the same moment, the second gets "Someone else saved changes at the same time... reload and
  try again" (HTTP 409) instead of overwriting the first.
* Text sorts like PostgreSQL (case-insensitive) and timestamps are stored in `DB_TIMEZONE` (Asia/Kolkata), as
  PostgreSQL did, so old and new rows agree.

### Limits of the MongoDB mode

* Each server handles one request at a time (fine for a team; not for hundreds of simultaneous users).
* MongoDB keeps timestamps to the millisecond (PostgreSQL: microsecond).
* Run one backend process per server (no `--workers N`): each process has its own working copy; several processes
  stay correct (conflicts are detected) but reload more often.
* Rows that tie on a list's sort key (e.g. two assignments of the same person on the same client) come back in id
  order; PostgreSQL returned such ties in its internal storage order. No values differ.

## Copying data: `backend/db_copy.py`

```bash
cd backend
.venv-mac/bin/python db_copy.py sql-to-mongo [--replace]            # DATABASE_URL  -> MongoDB
.venv-mac/bin/python db_copy.py mongo-to-sql --sql-url URL [--replace] [--create-schema]   # MongoDB -> SQL
.venv-mac/bin/python db_copy.py verify                              # compare every row of every table
```

Every copy ends with a row-by-row comparison of all tables and prints `ALL TABLES IDENTICAL` or the differences.
The copy refuses to overwrite a database that already holds data unless `--replace` is given.

## Switching to MongoDB (done 2026-12-14)

1. Back up: branch `backup-postgres` (code) and a `pg_dump` of the database.
2. `DB_BACKEND=sql .venv-mac/bin/python db_copy.py sql-to-mongo`
3. In `backend/.env` set `DB_BACKEND=mongo`, restart the backend.

## Switching back to PostgreSQL or Azure SQL (planned in 3-4 months)

1. Stop the backend so nobody saves during the copy.
2. Prepare the target database:
   * **PostgreSQL**: create an empty database, then `DATABASE_URL=<url> .venv-mac/bin/alembic upgrade head`.
   * **Azure SQL**: install the ODBC driver and `pyodbc`, use a URL like
     `mssql+pyodbc://USER:PASSWORD@SERVER.database.windows.net:1433/DB?driver=ODBC+Driver+18+for+SQL+Server`.
     The Alembic migrations were written for PostgreSQL: create the schema with `--create-schema` (or adapt the
     migrations), and add an `mssql_where` to the partial unique index in `app/models/entities.py`
     (`uq_active_assignment_resource_project_role`), which today has PostgreSQL and SQLite variants only.
     Test the whole app on Azure SQL before switching; the Azure SQL path has not been tested yet.
3. `.venv-mac/bin/python db_copy.py mongo-to-sql --sql-url "<url>"` and check it prints `ALL TABLES IDENTICAL`.
4. In `backend/.env` set `DB_BACKEND=sql` and `DATABASE_URL=<url>`, restart the backend.

Model changes made while on MongoDB need no MongoDB migration (missing fields read as their default), but they DO
need an Alembic migration before switching back to SQL, as they always did.

## Tests

```bash
.venv-mac/bin/python -m pytest                       # SQLite, as before (whatever backend/.env says)
DB_BACKEND=mongo .venv-mac/bin/python -m pytest      # the same suite on MongoDB Atlas, database resource360_test
```

The MongoDB run also includes `tests/test_mongo_store.py` (persistence, cascades, conflicts, rollback, time zone).
Only databases whose name ends in `_test` can be wiped by the tests.
