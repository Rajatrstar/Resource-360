from datetime import date
from pydantic_settings import BaseSettings, SettingsConfigDict

class Settings(BaseSettings):
    # Which database holds the data: "sql" (PostgreSQL / Azure SQL via DATABASE_URL) or "mongo" (MongoDB Atlas via
    # MONGODB_URI). See docs/DATABASE_BACKENDS.md. Switching needs no code change: copy the data with db_copy.py.
    db_backend: str = "sql"
    database_url: str = "postgresql+psycopg://resource360:resource360@localhost:5432/resource360"
    mongodb_uri: str = ""
    mongodb_db: str = "resource360"
    # MongoDB mode only: the time zone timestamps are stored in. PostgreSQL stored the app's UTC timestamps as local
    # time in its TimeZone setting (Asia/Kolkata); the MongoDB working copy does the same so old and new rows agree.
    db_timezone: str = "Asia/Kolkata"
    jwt_secret: str = "CHANGE_ME_IN_ENVIRONMENT"
    access_token_minutes: int = 60
    cors_origins: str = "http://localhost:5173"
    # Planning horizon: the single source of truth for every weekly view and allocation write
    # (see app/services/planning_horizon.py). Override with PLANNING_HORIZON_START / PLANNING_HORIZON_END.
    planning_horizon_start: date = date(2026, 1, 5)   # first week of the imported plan (workbook column K)
    planning_horizon_end: date = date(2027, 12, 31)   # the last weekly period must cover this date
    model_config = SettingsConfigDict(env_file=".env", extra="ignore")

settings = Settings()
