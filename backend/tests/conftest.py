import os, sys
from datetime import date
from pathlib import Path
import pytest
os.environ.setdefault('DATABASE_URL','sqlite:////tmp/resource360-test.db')
# Tests run on SQLite by default, whatever backend/.env says. DB_BACKEND=mongo pytest runs the same suite against
# MongoDB Atlas, always in the separate resource360_test database (drop_all is refused anywhere else).
os.environ.setdefault('DB_BACKEND', 'sql')
if os.environ['DB_BACKEND'] == 'mongo':
    os.environ['MONGODB_DB'] = 'resource360_test'
os.environ.setdefault('JWT_SECRET','test-only-secret-change-me')
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

TEST_TODAY = date(2026, 11, 25)  # Wednesday; current week starts Monday 2026-11-23

@pytest.fixture(autouse=True)
def pinned_today(monkeypatch):
    """Pin 'today' so past-week locking is deterministic regardless of when the suite runs."""
    from app.services import allocation_rules
    monkeypatch.setattr(allocation_rules, 'today', lambda: TEST_TODAY)
