"""Database connection.

DB_BACKEND=sql   (default) SQLAlchemy talks to DATABASE_URL directly (PostgreSQL today; Azure SQL / any SQLAlchemy URL).
DB_BACKEND=mongo MongoDB Atlas is the system of record. The application code is unchanged: it runs against an
                 in-memory SQL working copy that app.mongo_store keeps in step with MongoDB (see that module).
"""
from sqlalchemy import create_engine
from sqlalchemy.orm import DeclarativeBase, sessionmaker
from app.core.config import settings

class Base(DeclarativeBase):
    pass

if settings.db_backend == "mongo":
    from app.mongo_store import MongoStore
    store = MongoStore(settings.mongodb_uri, settings.mongodb_db, Base.metadata, settings.db_timezone)
    engine = store.engine
    SessionLocal = store.session      # refreshes the working copy from MongoDB, then opens a session
elif settings.db_backend == "sql":
    store = None
    engine = create_engine(settings.database_url, pool_pre_ping=True)
    SessionLocal = sessionmaker(bind=engine, autoflush=False, autocommit=False)
else:
    raise RuntimeError(f"DB_BACKEND must be 'sql' or 'mongo', not {settings.db_backend!r}")

def get_db():
    if store is not None:
        store.request_lock.acquire()  # one request at a time per server process (see mongo_store)
    try:
        db = SessionLocal()
        try:
            yield db
        finally:
            db.close()
    finally:
        if store is not None:
            store.request_lock.release()
