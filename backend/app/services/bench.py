"""Month-wise bench (Heat Map > Monthly Bench). One calculation, used by both the monthly summary and the employee
lists, so a count always equals the number of employees behind it. Nothing is stored: every request is computed from
the Resource, Client, Project, Assignment and contractual allocation records.

Bench here means "not on a billable client project", day by day:
- A QUALIFYING allocation is a Billable assignment on a project of an external client. rSTAR internal projects,
  Non-Billable assignments and projects classified Non-Billable never qualify, so they never keep anyone off the bench.
- It covers the days inside both the assignment dates and the project dates (so the Project End Date always applies),
  up to the day before a release. Cancelled assignments never qualify.
- A closed / completed / cancelled / inactive project (or a closed client) stops qualifying on its closure date, or
  today when no closure date is recorded.
- Days on which the contractual allocation is 0% are not covered; nor is an assignment that has neither an
  allocation % nor any planned hours (nothing is actually allocated).
- A month is judged on its working days (Mon-Fri), so a gap that is only a weekend is not bench:
    full    = no working day of the month is covered
    partial = some working days are covered and some are not
- Only people with a qualifying allocation on record, past or planned, are counted: HR, administration, leadership and
  anyone else who has only ever done internal / non-billable work is left out (user decision, 17 Dec 2026) and reported
  as `never_billable`. A new joiner therefore appears once a billable assignment is entered.
- Employees: Active / On Notice only. Days before joining or after a (planned) exit are not bench days.
This differs from the weekly Bench card on purpose: that one means "no planned hours on anything".
"""
from collections import defaultdict
from dataclasses import dataclass
from datetime import date, timedelta
from sqlalchemy import select
from app.models import (Client, Project, Resource, Designation, Skill, ResourceSkill, ResourceProjectAssignment as RPA,
                        ContractualAllocationCommitment as CAC, WeeklyPlannedAllocation as WPA)
from app.services import allocation_rules as rules
from app.services import planning_horizon as horizon
from app.services.reports import CURRENT_EMPLOYMENT, portfolio_project_ids

INTERNAL_CLIENTS = {"rstar"}                 # client names (lower case) whose projects are internal work
# People left out of bench, weekly and monthly, by employee name (lower case): None = always, a date = only before it.
BENCH_EXCLUSIONS = {
    "puneet gandhi": None,                          # user decision, 16 Dec 2026
    "aashish kumar": None,                          # user decision, 17 Dec 2026: fully allocated to Agoda
    "puneet jayee": date(2026, 11, 30),             # user decision, 17 Dec 2026: committed to El Paso, which starts that day
    "yashodhan kothari": date(2026, 11, 30),        # user decision, 17 Dec 2026: Cash Valve-CR3.1, then El Paso
}
ONE_DAY = timedelta(days=1)


@dataclass(frozen=True)
class Cover:
    """A continuous stretch of qualifying allocation, with the assignment's project."""
    start: date
    end: date
    project: Project


def bench_excluded(resource, day: date) -> bool:
    """True when the employee must not be shown as bench on that day, whatever the plan says."""
    name = " ".join((resource.employee_name or "").lower().split())
    return name in BENCH_EXCLUSIONS and (BENCH_EXCLUSIONS[name] is None or day < BENCH_EXCLUSIONS[name])


# ---------------------------------------------------------------- months
def month_key(d: date) -> str:
    return f"{d.year}-{d.month:02d}"


def add_months(first: date, n: int) -> date:
    i = first.year * 12 + first.month - 1 + n
    return date(i // 12, i % 12 + 1, 1)


def first_month() -> date:
    return horizon.start_date().replace(day=1)


def last_month() -> date:
    return horizon.end_date().replace(day=1)


def month_days(first: date) -> list[date]:
    """Working days (Mon-Fri) of the month."""
    n = (add_months(first, 1) - first).days
    return [d for d in (first + timedelta(days=i) for i in range(n)) if d.weekday() < rules.WORKING_DAYS_PER_WEEK]


# ---------------------------------------------------------------- qualifying allocation
def is_internal(client) -> bool:
    return client is None or (client.name or "").strip().lower() in INTERNAL_CLIENTS


def is_qualifying(assignment, project, client) -> bool:
    return (project is not None and not is_internal(client)
            and (assignment.billable_classification or "") == "Billable"
            and (project.billable_classification or "Billable") == "Billable"
            and (assignment.lifecycle_status or "Active") != "Cancelled")


def _last_qualifying_day(assignment, project, client) -> date:
    """Last day from release and from project / client closure (date.max = no limit)."""
    last = date.max
    if assignment.lifecycle_status == "Released" and assignment.release_date:
        last = assignment.release_date - ONE_DAY
    if (project.status or "").strip().lower() in rules.INACTIVE_PROJECT_STATUSES:
        last = min(last, (project.closed_date or rules.today()) - ONE_DAY)
    if (client.status or "Active") == "Closed":
        last = min(last, (client.closed_date or rules.today()) - ONE_DAY)
    return last


def covers(assignment, project, client, commitments, has_hours: bool) -> list[Cover]:
    """The stretches during which this assignment keeps the employee off the bench."""
    if not is_qualifying(assignment, project, client):
        return []
    if not has_hours and all(c.commitment_pct is None for c in commitments):
        return []
    start, end = rules.effective_window(assignment, project)
    start, end = start or date.min, min(end or date.max, _last_qualifying_day(assignment, project, client))
    if start > end:
        return []
    # Split where the contractual % can change, then drop the stretches at 0%.
    cuts = {start}
    for c in commitments:
        if c.effective_from:
            cuts.add(c.effective_from)
        if c.effective_to and c.effective_to < date.max:
            cuts.add(c.effective_to + ONE_DAY)
    cuts = sorted(d for d in cuts if start <= d <= end)
    out = []
    for i, s in enumerate(cuts):
        e = cuts[i + 1] - ONE_DAY if i + 1 < len(cuts) else end
        c = rules.commitment_for_day(commitments, s)
        if c is not None and c.commitment_pct is not None and c.commitment_pct <= 0:
            continue
        if out and out[-1].end + ONE_DAY == s:
            out[-1] = Cover(out[-1].start, e, project)
        else:
            out.append(Cover(s, e, project))
    return out


# ---------------------------------------------------------------- classification
def classify(resource, stretches: list[Cover], first: date):
    """None when the employee is not on bench in the month, else the bench type and its dates."""
    days = month_days(first)
    employed = [d for d in days if (resource.date_of_joining is None or d >= resource.date_of_joining)
                and (resource.date_of_exit is None or d <= resource.date_of_exit)]
    free = [d for d in employed if not any(c.start <= d <= c.end for c in stretches) and not bench_excluded(resource, d)]
    if not free:
        return None
    before = [c for c in stretches if c.end < free[0]]
    after = [c for c in stretches if c.start > free[0]]
    last = max(before, key=lambda c: c.end, default=None)
    nxt = min(after, key=lambda c: c.start, default=None)
    bench_from = last.end + ONE_DAY if last else None
    if resource.date_of_joining and (bench_from is None or bench_from < resource.date_of_joining):
        bench_from = resource.date_of_joining
    return {"type": "full" if len(free) == len(days) else "partial", "last": last, "next": nxt,
            "bench_from": bench_from, "bench_days": len(free), "month_days": len(days)}


# ---------------------------------------------------------------- service
class BenchCalculator:
    """Loads the records once; every month is then classified by the same function."""

    def __init__(self, db, user):
        self._db = db
        self.clients = {c.id: c for c in db.scalars(select(Client)).all()}
        self.projects = {p.id: p for p in db.scalars(select(Project)).all()}
        assignments = db.scalars(select(RPA)).all()
        commitments = defaultdict(list)
        for c in db.scalars(select(CAC)).all():
            commitments[c.assignment_id].append(c)
        with_hours = set(db.scalars(select(WPA.assignment_id).where(WPA.hours > 0).distinct()).all())

        # Portfolio-scoped roles see the people assigned in their portfolio, but bench is always calculated from ALL of
        # a person's assignments - otherwise someone busy on another portfolio would wrongly look free.
        scope = portfolio_project_ids(db, user)
        self.scoped = scope is not None
        visible = None if scope is None else {a.resource_id for a in assignments
                                              if a.project_id in scope and (a.lifecycle_status or "Active") != "Cancelled"}
        self.resources = [r for r in db.scalars(select(Resource).order_by(Resource.employee_name)).all()
                          if (r.employment_status or "Active") in CURRENT_EMPLOYMENT and r.active is not False
                          and not bench_excluded(r, date.max)
                          and (visible is None or r.id in visible)]
        self.stretches = defaultdict(list)
        for a in assignments:
            p = self.projects.get(a.project_id)
            client = self.clients.get(p.client_id) if p else None
            self.stretches[a.resource_id] += covers(a, p, client, commitments[a.id], a.id in with_hours)
        everyone = self.resources
        self.resources = [r for r in everyone if self.stretches[r.id]]
        self.never_billable = len(everyone) - len(self.resources)

    def month(self, first: date) -> list[tuple]:
        """[(resource, classification)] for everyone on bench in the month; each employee appears once."""
        out = []
        for r in self.resources:
            c = classify(r, self.stretches[r.id], first)
            if c:
                out.append((r, c))
        return out

    def summary(self, start: date, months: int) -> dict:
        today = rules.today()
        rows = []
        for i in range(months):
            first = add_months(start, i)
            types = [c["type"] for _, c in self.month(first)]
            rows.append({"month": month_key(first), "label": first.strftime("%B %Y"), "full": types.count("full"),
                         "partial": types.count("partial"), "current": month_key(first) == month_key(today)})
        return {"months": rows, "employees_considered": len(self.resources), "never_billable": self.never_billable,
                "scoped": self.scoped,
                "first_month": month_key(first_month()), "last_month": month_key(last_month()),
                "current_month": month_key(today)}

    def details(self, first: date, kind: str) -> dict:
        designations = {d.id: d.name for d in self._db.scalars(select(Designation)).all()}
        names = {s.id: s.name for s in self._db.scalars(select(Skill)).all()}
        skills = defaultdict(list)
        for rs in self._db.scalars(select(ResourceSkill)).all():
            if rs.skill_id in names:
                skills[rs.resource_id].append((not rs.is_primary, names[rs.skill_id]))
        rows = []
        for r, c in self.month(first):
            if c["type"] != kind:
                continue
            last, nxt = c["last"], c["next"]
            rows.append({"resource_id": r.id, "employee_id": r.employee_id, "name": r.employee_name,
                         "designation": designations.get(r.designation_id), "skills": [n for _, n in sorted(skills[r.id])],
                         "last_project": last.project.name if last else None,
                         "last_client": self.clients[last.project.client_id].name if last else None,
                         "project_end_date": last.project.end_date if last else None,
                         "allocation_end_date": last.end if last else None,
                         "bench_from": c["bench_from"],
                         "bench_until": nxt.start - ONE_DAY if nxt else None,
                         "next_project": nxt.project.name if nxt else None,
                         "bench_days": c["bench_days"], "month_days": c["month_days"]})
        return {"month": month_key(first), "label": first.strftime("%B %Y"), "type": kind, "count": len(rows),
                "resources": rows, "scoped": self.scoped}
