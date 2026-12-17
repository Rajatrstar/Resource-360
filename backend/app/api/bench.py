"""Monthly bench API (read-only) behind the Heat Map's Monthly Bench view. Same access rule as the Bench & Availability
report: report roles only, and portfolio-scoped managers see only people assigned in their portfolio."""
from datetime import date
from typing import Literal
from fastapi import APIRouter, Depends, HTTPException, Query
from sqlalchemy.orm import Session
from app.db import get_db
from app.models import User
from app.core.security import current_user
from app.services import allocation_rules as rules
from app.services import bench
from app.services.reports import REPORT_ROLES

router = APIRouter(prefix="/api/bench")
MONTH = r"^\d{4}-(0[1-9]|1[0-2])$"


def require_bench(user: User = Depends(current_user)) -> User:
    if user.role.name not in REPORT_ROLES:
        raise HTTPException(403, "Your role does not have access to the monthly bench")
    return user


def parse_month(value: str) -> date:
    first = date(int(value[:4]), int(value[5:]), 1) if int(value[:4]) else date.min
    lo, hi = bench.first_month(), bench.last_month()
    if not lo <= first <= hi:
        raise HTTPException(422, f"Month is outside the planning horizon ({bench.month_key(lo)} to {bench.month_key(hi)})")
    return first


@router.get("/monthly-summary")
def monthly_summary(start: str | None = Query(None, pattern=MONTH, description="First month, YYYY-MM (default: current month)"),
                    months: int = Query(12, ge=1, le=36), db: Session = Depends(get_db), user: User = Depends(require_bench)):
    """Full-month and partial-month bench counts. The window is shifted, not cut, to stay inside the planning horizon."""
    lo, hi = bench.first_month(), bench.last_month()
    first = parse_month(start) if start else min(max(rules.today().replace(day=1), lo), hi)
    months = min(months, (hi.year - lo.year) * 12 + hi.month - lo.month + 1)
    first = max(lo, min(first, bench.add_months(hi, 1 - months)))
    return bench.BenchCalculator(db, user).summary(first, months)


@router.get("/resources")
def bench_resources(month: str = Query(pattern=MONTH, description="YYYY-MM"), type: Literal["full", "partial"] = Query(),
                    db: Session = Depends(get_db), user: User = Depends(require_bench)):
    """The employees behind one monthly count."""
    return bench.BenchCalculator(db, user).details(parse_month(month), type)
