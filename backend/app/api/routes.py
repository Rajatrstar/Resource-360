from datetime import date, timedelta
from fastapi import APIRouter, Depends, HTTPException, Query
from fastapi.security import OAuth2PasswordRequestForm
from sqlalchemy.orm import Session
from sqlalchemy import select, func
from app.db import get_db
from app.models import Resource, Client, Project, ResourceProjectAssignment, WeeklyPlannedAllocation, WeeklyActualHours, User, AuditLog, UserPortfolioAccess
from app.services.calculations import calculate_weekly_capacity
from app.services import planning_horizon as horizon
from app.services.allocation_rules import week_start_of
from app.services.bench import bench_excluded
from app.core.security import current_user, require_roles, verify_password, create_access_token, assert_allocation_editor
from pydantic import BaseModel, Field
import json

router = APIRouter(prefix="/api")

@router.get('/health')
def health(): return {"status":"ok", "service":"resource360-api"}

@router.post('/auth/token')
def login(form: OAuth2PasswordRequestForm = Depends(), db: Session = Depends(get_db)):
    user = db.scalar(select(User).where(User.email == form.username, User.active == True))
    if not user or not verify_password(form.password, user.password_hash): raise HTTPException(status_code=401, detail="Incorrect email or password")
    return {"access_token":create_access_token(user.email),"token_type":"bearer","role":user.role.name}

@router.get('/auth/me')
def me(user: User = Depends(current_user)):
    return {"id":user.id,"email":user.email,"role":user.role.name}

# GET /api/resources (and Resource Master management) lives in app/api/resources.py.

# GET /api/clients and /api/projects (plus create / edit / close) live in app/api/master_data.py.

@router.get('/planning-horizon')
def planning_horizon(user: User = Depends(current_user)):
    """Single source of truth for the weekly planning timeline used by every module (planner, heat map, availability)."""
    return horizon.describe()


def require_in_horizon(d: date):
    if not horizon.first_week() <= d <= horizon.end_date():
        raise HTTPException(422, f"Date is outside the planning horizon ({horizon.first_week().isoformat()} to {horizon.end_date().isoformat()})")


def employed_between(r: Resource, start: date, end: date) -> bool:
    """Current employee (Active / On Notice) for at least one day of [start, end], by joining and exit date."""
    return (r.employment_status or "Active") in ("Active", "On Notice") and (r.date_of_joining is None or r.date_of_joining<=end) \
        and (r.date_of_exit is None or r.date_of_exit>=start)


@router.get('/heatmap')
def heatmap(week_start: date, db: Session = Depends(get_db), user: User = Depends(current_user)):
    require_in_horizon(week_start)
    week_start=week_start_of(week_start)  # plans are stored per Monday: any date shows the week it falls in
    rows=[]
    for r in db.scalars(select(Resource).order_by(Resource.employee_name)).all():
        assignments=db.scalars(select(ResourceProjectAssignment).where(ResourceProjectAssignment.resource_id==r.id)).all()
        plans=[]; actuals=[]; details=[]
        for a in assignments:
            p=db.get(Project,a.project_id)
            plan=db.scalar(select(WeeklyPlannedAllocation).where(WeeklyPlannedAllocation.assignment_id==a.id,WeeklyPlannedAllocation.week_start==week_start))
            act=db.scalar(select(WeeklyActualHours).where(WeeklyActualHours.assignment_id==a.id,WeeklyActualHours.week_start==week_start))
            if plan: plans.append((plan.hours,a.billable_classification))
            if act: actuals.append((act.hours,act.billable_classification or a.billable_classification))
            cl=db.get(Client,p.client_id) if p else None
            if plan or act: details.append({"assignment_id":a.id,"project":p.name if p else "Unknown","client":cl.name if cl else None,"planned_hours":plan.hours if plan else 0,"actual_hours":act.hours if act else 0,"classification":a.billable_classification,"project_start":p.start_date if p else None,"project_end":p.end_date if p else None,
                "past_project_end":bool(plan and plan.hours and p and p.end_date and week_start>p.end_date)})
        # Not yet joined, already left or inactive: not available, so not bench. Weeks with recorded hours stay visible.
        if not any(h for h,_ in plans+actuals) and not employed_between(r,week_start,week_start+timedelta(days=6)): continue
        c=calculate_weekly_capacity(plans,actuals,r.weekly_capacity_hours)
        rows.append({"resource_id":r.id,"resource":r.employee_name,"role":r.primary_role,"planned_hours":c.planned_hours,"planned_pct":round(c.planned_pct,1),"actual_hours":c.actual_hours,"actual_pct":round(c.actual_pct,1),"available_hours":c.available_hours,"over_allocation_hours":c.over_allocation_hours,"bench_excluded":bench_excluded(r,week_start),"details":details})
    return {"week_start":week_start,"resources":rows}

@router.get('/availability')
def availability(start: date, days: int = Query(30, ge=7, le=366), overall: bool = False,
                 db: Session = Depends(get_db), user: User = Depends(current_user)):
    """Forward-looking availability over a horizon (e.g. 30/60/90 days).

    Covers every plan week (Monday start) that overlaps [start, start + days - 1].
    Each week is evaluated with the same calculate_weekly_capacity rule as the weekly heat map,
    then summed, so horizon totals always reconcile with the weekly view.
    """
    require_in_horizon(start)
    first_week=start-timedelta(days=start.weekday())
    end=start+timedelta(days=days-1)
    if overall:
        # "Overall" horizon: from the start week to the last week that has any planned hours (all resources).
        last=db.scalar(select(func.max(WeeklyPlannedAllocation.week_start)).where(WeeklyPlannedAllocation.week_start>=first_week,WeeklyPlannedAllocation.hours>0))
        end=(last+timedelta(days=6)) if last else first_week+timedelta(days=6)
    # Never look past the last weekly period of the planning horizon.
    end=min(end,horizon.last_week()+timedelta(days=horizon.INTERVAL_DAYS-1)); days=(end-start).days+1
    weeks=[]; w=first_week
    while w<=end: weeks.append(w); w+=timedelta(days=7)
    projects={p.id:p for p in db.scalars(select(Project)).all()}
    assignments_by_resource={}
    for a in db.scalars(select(ResourceProjectAssignment)).all(): assignments_by_resource.setdefault(a.resource_id,[]).append(a)
    hours={}
    for pl in db.scalars(select(WeeklyPlannedAllocation).where(WeeklyPlannedAllocation.week_start>=weeks[0],WeeklyPlannedAllocation.week_start<=weeks[-1])).all():
        hours[(pl.assignment_id,pl.week_start)]=pl.hours
    rows=[]
    for r in db.scalars(select(Resource).order_by(Resource.employee_name)).all():
        cap=r.weekly_capacity_hours or 40
        assignments=assignments_by_resource.get(r.id,[])
        week_rows=[]; details=[]
        for a in assignments:
            a_hours=[hours.get((a.id,wk),0) for wk in weeks]
            if any(a_hours):
                p=projects.get(a.project_id)
                active=[wk for wk,h in zip(weeks,a_hours) if h]
                end_date=p.end_date if p else None
                past=[wk for wk in active if end_date and wk>end_date]
                cl=db.get(Client,p.client_id) if p else None
                details.append({"assignment_id":a.id,"project":p.name if p else "Unknown","client":cl.name if cl else None,"planned_hours":sum(a_hours),"classification":a.billable_classification,"first_week":active[0],"last_week":active[-1],
                    "project_start":p.start_date if p else None,"project_end":end_date,"past_project_end_weeks":len(past),"past_project_end_hours":sum(h for wk,h in zip(weeks,a_hours) if h and end_date and wk>end_date)})
        for wk in weeks:
            plans=[(hours[(a.id,wk)],a.billable_classification) for a in assignments if (a.id,wk) in hours]
            c=calculate_weekly_capacity(plans,[],cap)
            week_rows.append({"week_start":wk,"planned_hours":c.planned_hours,"planned_pct":round(c.planned_pct,1),"available_hours":c.available_hours,"over_allocation_hours":c.over_allocation_hours})
        if not details and not employed_between(r,weeks[0],weeks[-1]+timedelta(days=6)): continue
        capacity_hours=cap*len(weeks)
        planned=sum(x["planned_hours"] for x in week_rows)
        first_available=next((x["week_start"] for x in week_rows if x["available_hours"]>0),None)
        first_free=next((x["week_start"] for x in week_rows if x["planned_hours"]==0),None)
        rows.append({"resource_id":r.id,"resource":r.employee_name,"role":r.primary_role,
            "capacity_hours":capacity_hours,"planned_hours":planned,"planned_pct":round(planned/capacity_hours*100,1),
            "available_hours":sum(x["available_hours"] for x in week_rows),"over_allocation_hours":sum(x["over_allocation_hours"] for x in week_rows),
            "free_weeks":sum(1 for x in week_rows if x["planned_hours"]==0),"over_allocated_weeks":sum(1 for x in week_rows if x["over_allocation_hours"]>0),
            "first_available_week":first_available,"first_free_week":first_free,"weeks":week_rows,"details":details,
            "past_project_end_hours":sum(d["past_project_end_hours"] for d in details)})
    return {"start":start,"end":end,"days":days,"overall":overall,"weeks":weeks,"resources":rows}

# PUT /api/allocations and the other planner writes live in app/api/planner.py (shared validation + audit path).
