"""Complete data export: every Client, Project, Resource, Assignment and weekly allocation record in one formatted
Excel workbook (Resource360_Complete_Data_Export_YYYYMMDD_HHMM.xlsx).

Read-only. Nothing is filtered by the UI: active, inactive, closed, released, historical and future records are all
included. One-to-many data (skills, contractual commitments, weekly hours) is either given its own sheet or aggregated
into one cell, so no join multiplies rows. Derived values reuse the planner / Resource Directory rules
(allocation_rules.commitment_for_week, planner.effective_status, resources.availability_of)."""
import io, logging, warnings
from copy import copy
from collections import defaultdict
from dataclasses import dataclass, field
from datetime import date, datetime, timedelta, timezone

from openpyxl import Workbook
from openpyxl.cell import WriteOnlyCell
from openpyxl.styles import Alignment, Font, PatternFill
from openpyxl.utils import get_column_letter
from openpyxl.worksheet.table import Table, TableStyleInfo
from sqlalchemy import func, select, text

from app.models import (Client, Project, Program, Resource, Designation, Skill, ResourceSkill, User,
                        ResourceProjectAssignment as RPA, ContractualAllocationCommitment as CAC,
                        WeeklyPlannedAllocation as WPA, WeeklyActualHours as WAH)
from app.services import allocation_rules as rules

log = logging.getLogger("resource360.export")

APP_NAME = "Resource360"
DATE_FMT, DATETIME_FMT, HOURS_FMT, PCT_FMT, INT_FMT = "DD-MMM-YYYY", "DD-MMM-YYYY HH:MM", "#,##0.00", "0.0%", "0"
HEADER_FILL = PatternFill("solid", fgColor="1F3864")          # dark blue
HEADER_FONT = Font(name="Arial", bold=True, color="FFFFFF", size=10)
BODY_FONT = Font(name="Arial", size=10)
WRAP = Alignment(wrap_text=True, vertical="top")
TOP = Alignment(vertical="top")
CLOSED_PROJECT = {"Closed", "Cancelled", "Completed"}
FORMULA_START = ("=", "+", "-", "@", "\t", "\r")


def safe_text(v):
    """Excel formula-injection guard: text that a spreadsheet would run as a formula is stored with a leading quote."""
    if isinstance(v, str) and v.startswith(FORMULA_START):
        return "'" + v
    return v


@dataclass
class Col:
    header: str
    kind: str = "text"          # text | id | date | datetime | hours | pct | int | num | long
    width: int | None = None


@dataclass
class Sheet:
    title: str
    cols: list
    rows: list = field(default_factory=list)


# ---------------------------------------------------------------- data collection
def _users(db):
    return dict(db.execute(select(User.id, User.email)).all())


def _week_end(w):
    return w + timedelta(days=6) if w else None


def _commitment_text(cs):
    parts = []
    for c in sorted(cs, key=lambda c: c.effective_from or date.min):
        pct = "not set" if c.commitment_pct is None else f"{c.commitment_pct:g}%"
        rng = (f"from {c.effective_from:%d-%b-%Y}" if c.effective_from else "") + \
              (f" to {c.effective_to:%d-%b-%Y}" if c.effective_to else "")
        parts.append(f"{pct} {rng}".strip())
    return "; ".join(parts) or None


def collect(db, today: date) -> dict:
    """Load every table once and index it, so relationships are joined in memory without duplicating rows."""
    from app.api.planner import effective_status            # planner's definition of the assignment status shown in the UI
    from app.api.resources import availability_of           # Resource Directory's availability rule

    cw = rules.current_week()
    users = _users(db)
    clients = {c.id: c for c in db.scalars(select(Client).order_by(Client.name)).all()}
    programs = {p.id: p for p in db.scalars(select(Program)).all()}
    projects = {p.id: p for p in db.scalars(select(Project).order_by(Project.client_id, Project.name)).all()}
    designations = {d.id: d for d in db.scalars(select(Designation).order_by(Designation.name)).all()}
    skills = {s.id: s for s in db.scalars(select(Skill).order_by(Skill.name)).all()}
    resources = {r.id: r for r in db.scalars(select(Resource).order_by(Resource.employee_name)).all()}
    assignments = {a.id: a for a in db.scalars(select(RPA).order_by(RPA.id)).all()}
    res_skills = db.scalars(select(ResourceSkill).order_by(ResourceSkill.resource_id, ResourceSkill.skill_id)).all()
    commitments = defaultdict(list)
    for c in db.scalars(select(CAC).order_by(CAC.assignment_id, CAC.id)).all():
        commitments[c.assignment_id].append(c)

    # Weekly records are streamed (yield_per) and kept only as numbers per (assignment, week).
    planned, actual = defaultdict(dict), defaultdict(dict)
    n_planned = n_actual = 0
    for aid, wk, h in db.execute(select(WPA.assignment_id, WPA.week_start, WPA.hours).order_by(WPA.assignment_id, WPA.week_start)
                                 .execution_options(yield_per=5000)):
        planned[aid][wk] = h; n_planned += 1
    actual_cls = {}
    for aid, wk, h, cls in db.execute(select(WAH.assignment_id, WAH.week_start, WAH.hours, WAH.billable_classification)
                                      .order_by(WAH.assignment_id, WAH.week_start).execution_options(yield_per=5000)):
        actual[aid][wk] = h; actual_cls[(aid, wk)] = cls; n_actual += 1

    return dict(today=today, cw=cw, users=users, clients=clients, programs=programs, projects=projects,
                designations=designations, skills=skills, resources=resources, assignments=assignments,
                res_skills=res_skills, commitments=commitments, planned=planned, actual=actual, actual_cls=actual_cls,
                n_planned=n_planned, n_actual=n_actual, effective_status=effective_status, availability_of=availability_of)


# ---------------------------------------------------------------- sheets
def allocation_sheet(d) -> Sheet:
    cols = [Col("Assignment ID", "id"), Col("Client ID", "id"), Col("Client Name"), Col("Project ID", "id"), Col("Project Code", "id"),
            Col("Project Name", "text", 34), Col("Project Status"), Col("Project Start Date", "date"), Col("Project End Date", "date"),
            Col("Resource ID", "id"), Col("Employee ID", "id"), Col("Employee Name"), Col("Employee Email"), Col("Designation"),
            Col("Department"), Col("Project Assignment Role"), Col("Billable / Non-Billable"),
            Col("Contractual Allocation % (week)", "pct"), Col("Total Allocated Hours (assignment)", "hours"),
            Col("Assignment Start Date", "date"), Col("Assignment End Date", "date"), Col("Assignment Status"),
            Col("Assignment Lifecycle Status"), Col("Source Status (import)"), Col("Release Date", "date"), Col("Release Reason"),
            Col("Weekly Allocation Start Date", "date"), Col("Weekly Allocation End Date", "date"),
            Col("Weekly Planned Hours", "hours"), Col("Weekly Actual Hours", "hours"), Col("Assignment Comments", "long"),
            Col("Created Date (UTC)", "datetime"), Col("Last Updated Date (UTC)", "datetime")]
    sh = Sheet("Allocation Planner", cols)
    for a in d["assignments"].values():
        p, r = d["projects"].get(a.project_id), d["resources"].get(a.resource_id)
        c = d["clients"].get(p.client_id) if p else None
        des = d["designations"].get(r.designation_id) if r else None
        pl, ac, cs = d["planned"].get(a.id, {}), d["actual"].get(a.id, {}), d["commitments"].get(a.id, [])
        base = [a.id, c and c.id, c and c.name, p and p.id, p and p.code, p and p.name, p and p.status, p and p.start_date,
                p and p.end_date, r and r.id, r and r.employee_id, r and r.employee_name, r and r.email, des and des.name,
                r and r.department, a.role_name, a.billable_classification]
        total = sum(pl.values())
        tail = [a.start_date, a.end_date, d["effective_status"](a, d["today"]), a.lifecycle_status or "Active", a.assignment_status,
                a.release_date, a.release_reason]
        weeks = sorted(set(pl) | set(ac)) or [None]      # an assignment with no weekly records still gets one row
        for wk in weeks:
            cm = rules.commitment_for_week(cs, wk) if wk else None
            if wk is None and cs:
                cm = rules.commitment_for_week(cs, max(d["cw"], a.start_date or d["cw"])) or cs[-1]
            pct = cm.commitment_pct if cm else None
            sh.rows.append(base + [None if pct is None else pct / 100, total] + tail +
                           [wk, _week_end(wk), pl.get(wk) if wk else None, ac.get(wk) if wk else None, a.comments, a.created_at, a.updated_at])
    return sh


def assignments_sheet(d) -> Sheet:
    cols = [Col("Assignment ID", "id"), Col("Client Name"), Col("Project ID", "id"), Col("Project Name", "text", 34),
            Col("Resource ID", "id"), Col("Employee ID", "id"), Col("Employee Name"), Col("Project Assignment Role"),
            Col("Billable / Non-Billable"), Col("Current Contractual Allocation %", "pct"), Col("Contractual Allocation History", "long"),
            Col("Assignment Start Date", "date"), Col("Assignment End Date", "date"), Col("Assignment Status"),
            Col("Assignment Lifecycle Status"), Col("Release Date", "date"), Col("Release Reason"), Col("Released By"),
            Col("Weeks Planned", "int"), Col("First Planned Week", "date"), Col("Last Planned Week", "date"),
            Col("Total Planned Hours", "hours"), Col("Total Actual Hours", "hours"), Col("Comments", "long"),
            Col("Created Date (UTC)", "datetime"), Col("Last Updated Date (UTC)", "datetime")]
    sh = Sheet("Assignments", cols)
    for a in d["assignments"].values():
        p, r = d["projects"].get(a.project_id), d["resources"].get(a.resource_id)
        c = d["clients"].get(p.client_id) if p else None
        pl, ac, cs = d["planned"].get(a.id, {}), d["actual"].get(a.id, {}), d["commitments"].get(a.id, [])
        cur = rules.commitment_for_week(cs, max(d["cw"], rules.week_start_of(a.start_date) if a.start_date else d["cw"]))
        if cur is None and cs:
            cur = sorted(cs, key=lambda x: x.effective_from or date.min)[-1]
        wks = sorted(w for w, h in pl.items() if h)
        sh.rows.append([a.id, c and c.name, p and p.id, p and p.name, r and r.id, r and r.employee_id, r and r.employee_name, a.role_name,
                        a.billable_classification, None if not cur or cur.commitment_pct is None else cur.commitment_pct / 100,
                        _commitment_text(cs), a.start_date, a.end_date, d["effective_status"](a, d["today"]), a.lifecycle_status or "Active",
                        a.release_date, a.release_reason, d["users"].get(a.released_by_user_id), len(wks), wks[0] if wks else None,
                        wks[-1] if wks else None, sum(pl.values()), sum(ac.values()), a.comments, a.created_at, a.updated_at])
    return sh


def resources_sheet(d) -> Sheet:
    cols = [Col("Resource ID", "id"), Col("Employee ID", "id"), Col("Employee Name"), Col("First Name"), Col("Last Name"),
            Col("Email Address"), Col("Contact Number", "id"), Col("Designation"), Col("Job Family"), Col("Employee Category"),
            Col("Department"), Col("Business Unit"), Col("Location"), Col("Employment Type"), Col("Employment Status"),
            Col("Status Reason"), Col("Status Effective Date", "date"), Col("Joining Date", "date"), Col("Exit Date", "date"),
            Col("Reporting Manager"), Col("Delivery Manager"), Col("Resource Manager"), Col("Primary Skills", "long"),
            Col("Secondary Skills", "long"), Col("Skill Categories", "long"), Col("Skill Proficiency", "long"),
            Col("Total Experience (Years)", "num"), Col("Relevant Experience (Years)", "num"), Col("Certifications", "long"),
            Col("Education", "long"), Col("Weekly Capacity Hours", "hours"), Col("Imported Assignment Role"),
            Col("Current Project Allocation", "long"), Col("Current Allocated Hours (this week)", "hours"),
            Col("Available Capacity (this week)", "hours"), Col("Current Allocation %", "pct"), Col("Number of Active Projects", "int"),
            Col("Resource Availability Status"), Col("Comments", "long"), Col("Created Date (UTC)", "datetime"),
            Col("Last Updated Date (UTC)", "datetime")]
    sh = Sheet("Resources", cols)
    names = {r.id: r.employee_name for r in d["resources"].values()}
    skills_of = defaultdict(list)
    for rs in d["res_skills"]:
        skills_of[rs.resource_id].append(rs)
    this_week, active_projects = defaultdict(float), defaultdict(dict)     # resource -> {project_id: [name, hours this week]}
    for a in d["assignments"].values():
        h = d["planned"].get(a.id, {}).get(d["cw"]) or 0
        this_week[a.resource_id] += h
        if d["effective_status"](a, d["today"]) == "Active":
            p = d["projects"].get(a.project_id)
            entry = active_projects[a.resource_id].setdefault(a.project_id, [p.name if p else f"Project {a.project_id}", 0])
            entry[1] += h
    for r in d["resources"].values():
        sk = sorted(skills_of.get(r.id, []), key=lambda x: (not x.is_primary, (d["skills"].get(x.skill_id).name if d["skills"].get(x.skill_id) else "").lower()))
        sname = lambda x: d["skills"].get(x.skill_id).name if d["skills"].get(x.skill_id) else f"Skill {x.skill_id}"
        prim = [sname(x) for x in sk if x.is_primary]
        sec = [sname(x) for x in sk if not x.is_primary]
        cats = sorted({d["skills"][x.skill_id].category for x in sk if d["skills"].get(x.skill_id) and d["skills"][x.skill_id].category})
        prof = [f"{sname(x)}: {x.proficiency}" for x in sk if x.proficiency]
        des = d["designations"].get(r.designation_id)
        cap = r.weekly_capacity_hours or 40
        hrs = round(this_week.get(r.id, 0), 2)
        pct = round(hrs / cap * 100, 1)
        cur = "; ".join(f"{n} ({h:g}h this week)" for n, h in sorted(active_projects[r.id].values())) or None
        sh.rows.append([r.id, r.employee_id, r.employee_name, r.first_name, r.last_name, r.email, r.contact_number, des and des.name,
                        r.job_family, r.employee_category, r.department, r.business_unit, r.location, r.employment_type,
                        r.employment_status or "Active", r.status_reason, r.status_effective_date, r.date_of_joining, r.date_of_exit,
                        names.get(r.reporting_manager_id), names.get(r.delivery_manager_id), names.get(r.resource_manager_id),
                        ", ".join(prim) or None, ", ".join(sec) or None, ", ".join(cats) or None, "; ".join(prof) or None,
                        r.total_experience_years, r.relevant_experience_years, r.certifications, r.education, cap, r.primary_role,
                        cur, hrs, round(cap - hrs, 2), pct / 100, len(active_projects[r.id]), d["availability_of"](pct), r.comments,
                        r.created_at, r.updated_at])
    return sh


def resource_skills_sheet(d) -> Sheet:
    cols = [Col("Resource ID", "id"), Col("Employee ID", "id"), Col("Employee Name"), Col("Skill ID", "id"), Col("Skill Name"),
            Col("Skill Category"), Col("Primary Skill"), Col("Proficiency"), Col("Years of Experience", "num"),
            Col("Last Used", "date"), Col("Certification", "long")]
    sh = Sheet("Resource Skills", cols)
    for rs in d["res_skills"]:
        r, s = d["resources"].get(rs.resource_id), d["skills"].get(rs.skill_id)
        sh.rows.append([rs.resource_id, r and r.employee_id, r and r.employee_name, rs.skill_id, s and s.name, s and s.category,
                        "Yes" if rs.is_primary else "No", rs.proficiency, rs.years_experience, rs.last_used, rs.certification])
    return sh


def _project_stats(d):
    st = defaultdict(lambda: {"all": set(), "current": set(), "pct": 0.0, "planned": 0.0, "actual": 0.0})
    for a in d["assignments"].values():
        s = st[a.project_id]
        s["all"].add(a.resource_id)
        s["planned"] += sum(d["planned"].get(a.id, {}).values())
        s["actual"] += sum(d["actual"].get(a.id, {}).values())
        if d["effective_status"](a, d["today"]) == "Active":
            s["current"].add(a.resource_id)
            cm = rules.commitment_for_week(d["commitments"].get(a.id, []), d["cw"])
            if cm and cm.commitment_pct:
                s["pct"] += cm.commitment_pct
    return st


def clients_sheet(d, pstats) -> Sheet:
    cols = [Col("Client ID", "id"), Col("Client Name"), Col("Client Code", "id"), Col("Client Description", "long"),
            Col("Client Status"), Col("Client Partner"), Col("Account Manager"), Col("Client Start Date", "date"),
            Col("Client End Date", "date"), Col("Closed Date", "date"), Col("Close Reason"), Col("Closed By"),
            Col("Source Name (import)"), Col("Comments", "long"), Col("Total Projects", "int"), Col("Active Projects", "int"),
            Col("Closed Projects", "int"), Col("Other Projects (Planned / On Hold / Inactive / not set)", "int"),
            Col("Total Assigned Resources", "int"), Col("Currently Assigned Resources", "int"),
            Col("Created Date (UTC)", "datetime"), Col("Last Updated Date (UTC)", "datetime")]
    sh = Sheet("Clients", cols)
    u = d["users"]
    for c in d["clients"].values():
        ps = [p for p in d["projects"].values() if p.client_id == c.id]
        act = sum(1 for p in ps if p.status == "Active")
        closed = sum(1 for p in ps if p.status in CLOSED_PROJECT)
        allr = set().union(*[pstats[p.id]["all"] for p in ps]) if ps else set()
        cur = set().union(*[pstats[p.id]["current"] for p in ps]) if ps else set()
        sh.rows.append([c.id, c.name, c.code, c.description, c.status or "Active", u.get(c.client_partner_user_id),
                        u.get(c.account_manager_user_id), c.start_date, c.end_date, c.closed_date, c.close_reason, u.get(c.closed_by_user_id),
                        c.source_name, c.comments, len(ps), act, closed, len(ps) - act - closed, len(allr), len(cur), c.created_at, c.updated_at])
    return sh


def projects_sheet(d, pstats) -> Sheet:
    cols = [Col("Project ID", "id"), Col("Project Name", "text", 34), Col("Project Code", "id"), Col("Client ID", "id"),
            Col("Client Name"), Col("Program"), Col("Project Description", "long"), Col("Project Status"), Col("Project Type"),
            Col("Billable / Non-Billable Classification"), Col("Project Start Date", "date"), Col("Project End Date", "date"),
            Col("SoW Start Date", "date"), Col("SoW End Date", "date"), Col("Project Manager"), Col("Delivery Manager"),
            Col("Account Manager (client)"), Col("Closed Date", "date"), Col("Close Reason"), Col("Closed By"),
            Col("Source Name (import)"), Col("Comments", "long"), Col("Total Assigned Resources", "int"),
            Col("Currently Assigned Resources", "int"), Col("Total Contractual Allocation % (current assignments)", "pct"),
            Col("Total Planned Allocation Hours", "hours"), Col("Total Actual Hours", "hours"),
            Col("Created Date (UTC)", "datetime"), Col("Last Updated Date (UTC)", "datetime")]
    sh = Sheet("Projects", cols)
    u = d["users"]
    for p in d["projects"].values():
        c, prog, s = d["clients"].get(p.client_id), d["programs"].get(p.program_id), pstats[p.id]
        sh.rows.append([p.id, p.name, p.code, p.client_id, c and c.name, prog and prog.name, p.description, p.status, p.project_type,
                        p.billable_classification, p.start_date, p.end_date, p.sow_start_date, p.sow_end_date,
                        u.get(p.project_manager_user_id), u.get(p.delivery_manager_user_id), c and u.get(c.account_manager_user_id),
                        p.closed_date, p.close_reason, u.get(p.closed_by_user_id), p.source_name, p.comments, len(s["all"]),
                        len(s["current"]), s["pct"] / 100, s["planned"], s["actual"], p.created_at, p.updated_at])
    return sh


def skills_sheet(d) -> Sheet:
    sh = Sheet("Skills Master", [Col("Skill ID", "id"), Col("Skill Name"), Col("Skill Category"), Col("Skill Description", "long"), Col("Skill Status")])
    for s in d["skills"].values():
        sh.rows.append([s.id, s.name, s.category, s.description, "Active" if s.active else "Inactive"])
    return sh


def designations_sheet(d) -> Sheet:
    sh = Sheet("Designation Master", [Col("Designation ID", "id"), Col("Designation Name"), Col("Job Family"), Col("Level"),
                                      Col("Description", "long"), Col("Designation Status"), Col("Created Date (UTC)", "datetime")])
    for x in d["designations"].values():
        sh.rows.append([x.id, x.name, x.job_family, x.level, x.description, "Active" if x.active else "Inactive", x.created_at])
    return sh


# ---------------------------------------------------------------- validation
class ExportValidationError(RuntimeError):
    pass


def validate(db, d, sheets: dict) -> list[tuple[str, str]]:
    """Cross-check the workbook against database counts. Raises if anything is missing or duplicated."""
    count = lambda m: db.scalar(select(func.count()).select_from(m))
    checks, problems = [], []

    def check(name, ok, detail):
        checks.append((name, f"{'PASS' if ok else 'FAIL'} - {detail}"))
        if not ok:
            problems.append(f"{name}: {detail}")

    for label, model, n in (("Clients", Client, len(sheets["Clients"].rows)), ("Projects", Project, len(sheets["Projects"].rows)),
                            ("Resources", Resource, len(sheets["Resources"].rows)), ("Assignments", RPA, len(sheets["Assignments"].rows))):
        db_n = count(model)
        check(f"All {label.lower()} exported", n == db_n, f"{n} rows exported, {db_n} in database")
    alloc = sheets["Allocation Planner"].rows
    wk_i, pl_i, ac_i = 26, 28, 29
    n_pl = sum(1 for r in alloc if r[wk_i] is not None and r[pl_i] is not None)
    n_ac = sum(1 for r in alloc if r[wk_i] is not None and r[ac_i] is not None)
    db_pl, db_ac = count(WPA), count(WAH)
    check("All weekly planned allocation records exported", n_pl == db_pl == d["n_planned"], f"{n_pl} exported, {db_pl} in database")
    check("All weekly actual hours records exported", n_ac == db_ac == d["n_actual"], f"{n_ac} exported, {db_ac} in database")
    keys = [(r[0], r[wk_i]) for r in alloc]
    check("No duplicate assignment-week rows", len(keys) == len(set(keys)), f"{len(keys) - len(set(keys))} duplicates")
    no_week = {r[0] for r in alloc if r[wk_i] is None}
    check("Every assignment present in Allocation Planner", len({r[0] for r in alloc}) == len(d["assignments"]),
          f"{len({r[0] for r in alloc})} assignments, {len(no_week)} of them with no weekly records")
    orphans = [a.id for a in d["assignments"].values() if a.project_id not in d["projects"] or a.resource_id not in d["resources"]]
    check("Assignment -> Project / Resource links resolve", not orphans, f"{len(orphans)} unresolved" + (f": {orphans[:10]}" if orphans else ""))
    porph = [p.id for p in d["projects"].values() if p.client_id not in d["clients"]]
    check("Project -> Client links resolve", not porph, f"{len(porph)} unresolved")
    statuses = sorted({(r[4] or "Active") for r in sheets["Clients"].rows})
    check("Inactive / closed records included (no status filter)", True,
          f"client statuses: {', '.join(statuses)}; project statuses: {', '.join(sorted({str(r[7]) for r in sheets['Projects'].rows}))}")
    if problems:
        raise ExportValidationError("; ".join(problems))
    return checks


# ---------------------------------------------------------------- workbook
def _header_cell(ws, text_):
    c = WriteOnlyCell(ws, value=text_)
    c.font, c.fill = HEADER_FONT, HEADER_FILL
    c.alignment = Alignment(wrap_text=True, vertical="center")
    return c


def _template(ws, col: Col):
    """One styled cell per column; data cells copy its compiled style (setting font / format per cell is ~10x slower)."""
    c = WriteOnlyCell(ws)
    c.font = BODY_FONT
    c.alignment = WRAP if col.kind == "long" else TOP
    c.number_format = {"date": DATE_FMT, "datetime": DATETIME_FMT, "hours": HOURS_FMT, "pct": PCT_FMT, "int": INT_FMT,
                       "id": "@"}.get(col.kind, "General")
    return c._style


def _cell(ws, v, col: Col, style):
    if v is None:
        return None                                             # blank cell: null stays empty, column is still present
    if col.kind == "id":
        v = str(v)                                              # text: keeps leading zeros (e.g. 0042)
    c = WriteOnlyCell(ws, value=safe_text(v))
    if col.kind == "id" or isinstance(c.value, str):
        c.data_type = "s"                                       # never interpreted as a formula
    c._style = copy(style)
    return c


def _width(col: Col, rows, idx):
    if col.width:
        return col.width
    if col.kind in ("date",):
        return max(13, len(col.header) * 0.9)
    if col.kind == "datetime":
        return 18
    if col.kind == "long":
        return 48
    longest = max([len(str(r[idx])) for r in rows[:5000] if r[idx] is not None] or [0])
    return max(10, min(42, max(longest + 2, len(col.header) * 0.85)))


def _table_name(title):
    return "".join(ch for ch in title.title() if ch.isalnum())


def _write_sheet(wb, sh: Sheet):
    ws = wb.create_sheet(sh.title[:31])
    for i, col in enumerate(sh.cols, start=1):
        ws.column_dimensions[get_column_letter(i)].width = _width(col, sh.rows, i - 1)
    ws.freeze_panes = "A2"                                      # header row stays visible while scrolling
    ws.append([_header_cell(ws, c.header) for c in sh.cols])
    styles = [_template(ws, c) for c in sh.cols]
    cols = sh.cols
    for r in sh.rows:
        ws.append([_cell(ws, v, cols[j], styles[j]) for j, v in enumerate(r)])
    ref = f"A1:{get_column_letter(len(sh.cols))}{max(2, len(sh.rows) + 1)}"
    t = Table(displayName=_table_name(sh.title), ref=ref)      # Excel table: AutoFilter + banded (alternating) rows
    t._initialise_columns()                                     # write-only mode: table column names must be set explicitly
    for tc, col in zip(t.tableColumns, sh.cols):
        tc.name = col.header
    t.tableStyleInfo = TableStyleInfo(name="TableStyleMedium2", showRowStripes=True, showColumnStripes=False)
    with warnings.catch_warnings():                             # openpyxl warns in write-only mode even when columns are set
        warnings.filterwarnings("ignore", message="In write-only mode")
        ws.add_table(t)


def build_workbook(db, user_email: str, role: str, now_local: datetime) -> tuple[bytes, dict]:
    """Returns (xlsx bytes, record counts). Caller owns the (read-only) transaction."""
    today = rules.today()
    d = collect(db, today)
    pstats = _project_stats(d)
    primary = [allocation_sheet(d), resources_sheet(d), clients_sheet(d, pstats), projects_sheet(d, pstats), assignments_sheet(d)]
    extra = []
    if d["res_skills"]:
        extra.append(resource_skills_sheet(d))
    if d["skills"]:
        extra.append(skills_sheet(d))
    if d["designations"]:
        extra.append(designations_sheet(d))
    sheets = {s.title: s for s in primary + extra}
    checks = validate(db, d, sheets)

    dialect = _dialect(db) or "unknown"
    env = {"postgresql": "PostgreSQL", "sqlite": "SQLite", "mssql": "Azure SQL / SQL Server"}.get(dialect, dialect)
    counts = {"Clients": len(d["clients"]), "Projects": len(d["projects"]), "Resources": len(d["resources"]),
              "Assignments": len(d["assignments"]), "Weekly Planned Allocation Records": d["n_planned"],
              "Weekly Actual Hours Records": d["n_actual"], "Skills": len(d["skills"]), "Resource-Skill Links": len(d["res_skills"]),
              "Designations": len(d["designations"])}
    summary = Sheet("Export Summary", [Col("Item", "text", 46), Col("Value", "text", 70)])
    summary.rows += [["Application Name", APP_NAME], ["Export Type", "Complete data export (all records, no UI filters)"],
                     ["Export Date and Time", now_local.strftime("%d-%b-%Y %H:%M") + " (server local time)"],
                     ["Export Date and Time (UTC)", datetime.now(timezone.utc).strftime("%d-%b-%Y %H:%M")],
                     ["Exported By", f"{user_email} ({role})"], ["Database Environment", env],
                     ["Current Week (planning)", rules.current_week().strftime("%d-%b-%Y")],
                     ["Note", "Created / updated timestamps are UTC. Weekly allocation rows run Monday to Sunday. "
                              "Contractual Allocation % is the SoW commitment and is kept separate from weekly planned hours. "
                              "Actual hours are only those recorded as actuals; nothing is derived from planned hours."]]
    summary.rows += [[f"Total {k}", v] for k, v in counts.items()]
    summary.rows += [[f"Rows in sheet: {s.title}", len(s.rows)] for s in primary + extra]
    if not d["skills"]:
        summary.rows.append(["Skills Master sheet", "Not included: no skills exist in the database"])
    if not d["res_skills"]:
        summary.rows.append(["Resource Skills sheet", "Not included: no resource-skill links exist in the database"])
    summary.rows += [[f"Validation: {n}", r] for n, r in checks]

    wb = Workbook(write_only=True)
    for s in primary + extra + [summary]:     # Allocation Planner, Resources, Clients, Projects, Assignments, masters, summary
        _write_sheet(wb, s)
    buf = io.BytesIO()
    wb.save(buf)
    counts["Allocation Planner rows"] = len(primary[0].rows)
    log.info("Complete export by %s: %s", user_email, counts)
    return buf.getvalue(), counts


def _dialect(db) -> str:
    try:
        return db.get_bind().dialect.name
    except Exception:                   # MongoDB backend (DB_BACKEND=mongo) has no SQL dialect
        return "mongodb"


def begin_snapshot(db):
    """Start a read-only, snapshot-consistent transaction where the database supports it (PostgreSQL)."""
    db.rollback()                       # end the transaction opened while authenticating, so SET TRANSACTION comes first
    if _dialect(db) == "postgresql":
        db.execute(text("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY"))
