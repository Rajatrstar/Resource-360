"""Complete data export (GET /api/exports/resource360/complete): every record, no UI filters, read-only, role-gated,
audited, formatted. Today is pinned to 2026-11-25 (current week 2026-11-23) by conftest."""
import io, json
from datetime import date, datetime, timedelta
from fastapi.testclient import TestClient
from openpyxl import load_workbook
from sqlalchemy import select, func
from app.main import app
from app.db import Base, engine, SessionLocal
from app.models import (Role, User, Client, Project, Resource, Designation, Skill, ResourceSkill, AuditLog, UserPortfolioAccess,
                        ResourceProjectAssignment as RPA, ContractualAllocationCommitment as CAC, WeeklyPlannedAllocation as WPA,
                        WeeklyActualHours as WAH)
from app.core.security import hash_password
from app.services.complete_export import safe_text

client = TestClient(app)
IDS, TOKENS = {}, {}
URL = '/api/exports/resource360/complete'


def setup_module():
    Base.metadata.drop_all(engine); Base.metadata.create_all(engine)
    db = SessionLocal()
    try:
        roles = {n: Role(name=n) for n in ('Super Administrator', 'Resource Manager', 'PMO', 'Delivery Manager', 'Project Manager')}
        db.add_all(roles.values()); db.flush()
        for e, r in (('sa@t.local', 'Super Administrator'), ('rm@t.local', 'Resource Manager'), ('pmo@t.local', 'PMO'),
                     ('dm@t.local', 'Delivery Manager'), ('pm@t.local', 'Project Manager')):
            db.add(User(email=e, password_hash=hash_password('pw-12345'), role_id=roles[r].id))
        acme = Client(name='Acme', code='007')                                        # leading zeros must survive
        old = Client(name='OldCo', status='Closed', closed_date=date(2026, 6, 30))       # closed client
        db.add_all([acme, old]); db.flush()
        live = Project(client_id=acme.id, name='Portal', status='Active', start_date=date(2026, 1, 1), end_date=date(2027, 12, 31))
        done = Project(client_id=old.id, name='Legacy', status='Closed', start_date=date(2025, 1, 1), end_date=date(2026, 6, 30))
        idle = Project(client_id=acme.id, name='Idle', status='Inactive')
        db.add_all([live, done, idle]); db.flush()
        dev = Designation(name='Engineer'); db.add(dev); db.flush()
        py, sql = Skill(name='Python', category='Technical'), Skill(name='SQL', category='Technical')
        db.add_all([py, sql]); db.flush()
        ann = Resource(employee_name='Ann', normalized_name='ann', employee_id='0042', email='ann@t.local', designation_id=dev.id,
                       comments='=HYPERLINK("http://evil")')                             # formula-injection attempt
        gone = Resource(employee_name='Gone', normalized_name='gone', employment_status='Separated', active=False)
        bench = Resource(employee_name='Bench', normalized_name='bench')
        db.add_all([ann, gone, bench]); db.flush()
        db.add_all([ResourceSkill(resource_id=ann.id, skill_id=py.id, is_primary=True, proficiency='Expert'),
                    ResourceSkill(resource_id=ann.id, skill_id=sql.id, is_primary=False, proficiency='Intermediate')])
        a1 = RPA(resource_id=ann.id, project_id=live.id, role_name='Dev', billable_classification='Billable', lifecycle_status='Active',
                 start_date=date(2026, 1, 5), end_date=date(2027, 3, 31))
        a2 = RPA(resource_id=gone.id, project_id=done.id, role_name='QA', billable_classification='Non-Billable', lifecycle_status='Released',
                 start_date=date(2025, 1, 6), end_date=date(2026, 6, 30), release_date=date(2026, 6, 30))
        a3 = RPA(resource_id=bench.id, project_id=live.id, role_name='BA', billable_classification='Billable', lifecycle_status='Active')
        db.add_all([a1, a2, a3]); db.flush()
        db.add_all([CAC(assignment_id=a1.id, commitment_pct=50, effective_to=date(2026, 6, 30)),
                    CAC(assignment_id=a1.id, commitment_pct=100, effective_from=date(2026, 7, 1)),
                    CAC(assignment_id=a2.id, commitment_pct=25)])
        weeks = [date(2026, 1, 5) + timedelta(weeks=i) for i in range(70)]             # past and far future (to Apr 2027)
        for w in weeks:
            db.add(WPA(assignment_id=a1.id, week_start=w, hours=20 if w < date(2026, 7, 1) else 40))
        for i in range(10):
            db.add(WPA(assignment_id=a2.id, week_start=date(2025, 1, 6) + timedelta(weeks=i), hours=10))
        db.add(WAH(assignment_id=a1.id, week_start=date(2026, 11, 16), hours=38))
        db.add(WAH(assignment_id=a2.id, week_start=date(2024, 12, 30), hours=5))        # actual with no planned row
        db.add(UserPortfolioAccess(user_id=4, client_id=acme.id))
        db.commit()
        IDS.update(acme=acme.id, a1=a1.id, a2=a2.id, a3=a3.id, ann=ann.id, n_weeks=len(weeks))
    finally:
        db.close()


def tok(email):
    if email not in TOKENS:
        r = client.post('/api/auth/token', data={'username': email, 'password': 'pw-12345'})
        TOKENS[email] = r.json()['access_token']
    return {'Authorization': f'Bearer {TOKENS[email]}'}


def export(email='sa@t.local'):
    r = client.get(URL, headers=tok(email))
    assert r.status_code == 200, r.text
    return r, load_workbook(io.BytesIO(r.content))


def rows(ws):
    it = ws.iter_rows(values_only=True)
    hdr = next(it)
    return [dict(zip(hdr, r)) for r in it]


def db_snapshot():
    db = SessionLocal()
    try:
        out = {m.__tablename__: db.scalar(select(func.count()).select_from(m)) for m in (Client, Project, Resource, RPA, CAC, WPA, WAH, ResourceSkill)}
        out['updated'] = [str(x) for x in db.scalars(select(Resource.updated_at)).all()]
        return out
    finally:
        db.close()


def test_sheets_filename_and_counts():
    r, wb = export()
    fn = r.headers['content-disposition']
    assert 'Resource360_Complete_Data_Export_' in fn and fn.endswith('.xlsx"')
    assert wb.sheetnames == ['Allocation Planner', 'Resources', 'Clients', 'Projects', 'Assignments', 'Resource Skills',
                             'Skills Master', 'Designation Master', 'Export Summary']
    assert len(rows(wb['Clients'])) == 2 and len(rows(wb['Projects'])) == 3 and len(rows(wb['Resources'])) == 3
    assert len(rows(wb['Assignments'])) == 3


def test_all_weekly_records_past_future_and_actuals():
    _, wb = export()
    alloc = rows(wb['Allocation Planner'])
    a1 = [x for x in alloc if x['Assignment ID'] == str(IDS['a1'])]
    assert len(a1) == IDS['n_weeks']                                    # not limited to a visible window
    assert min(x['Weekly Allocation Start Date'] for x in a1).date() == date(2026, 1, 5)
    assert max(x['Weekly Allocation Start Date'] for x in a1).date() > date(2027, 4, 1)
    a2 = [x for x in alloc if x['Assignment ID'] == str(IDS['a2'])]
    assert len(a2) == 11 and sum(1 for x in a2 if x['Weekly Actual Hours'] == 5 and x['Weekly Planned Hours'] is None) == 1
    a3 = [x for x in alloc if x['Assignment ID'] == str(IDS['a3'])]
    assert len(a3) == 1 and a3[0]['Weekly Allocation Start Date'] is None   # assignment with no weeks still exported
    keys = [(x['Assignment ID'], x['Weekly Allocation Start Date']) for x in alloc]
    assert len(keys) == len(set(keys))                                  # no join duplication
    # contractual % follows its effective dates and stays separate from weekly hours
    jan = next(x for x in a1 if x['Weekly Allocation Start Date'].date() == date(2026, 1, 5))
    aug = next(x for x in a1 if x['Weekly Allocation Start Date'].date() == date(2026, 8, 3))
    assert (jan['Contractual Allocation % (week)'], jan['Weekly Planned Hours']) == (0.5, 20)
    assert (aug['Contractual Allocation % (week)'], aug['Weekly Planned Hours']) == (1, 40)
    assert jan['Weekly Actual Hours'] is None                           # actuals are never derived from planned
    summary = dict(wb['Export Summary'].iter_rows(values_only=True))
    assert summary['Total Weekly Planned Allocation Records'] == IDS['n_weeks'] + 10
    assert summary['Total Weekly Actual Hours Records'] == 2
    assert all(v.startswith('PASS') for k, v in summary.items() if k.startswith('Validation:'))


def test_inactive_closed_and_separated_included():
    _, wb = export()
    assert {x['Client Status'] for x in rows(wb['Clients'])} == {'Active', 'Closed'}
    assert {x['Project Status'] for x in rows(wb['Projects'])} == {'Active', 'Closed', 'Inactive'}
    assert 'Separated' in {x['Employment Status'] for x in rows(wb['Resources'])}
    assert 'Released' in {x['Assignment Lifecycle Status'] for x in rows(wb['Assignments'])}


def test_skills_aggregated_without_duplicates():
    _, wb = export()
    res = {x['Employee Name']: x for x in rows(wb['Resources'])}
    assert len(res) == 3
    assert res['Ann']['Primary Skills'] == 'Python' and res['Ann']['Secondary Skills'] == 'SQL'
    assert res['Ann']['Skill Proficiency'] == 'Python: Expert; SQL: Intermediate'
    assert res['Ann']['Designation'] == 'Engineer'
    assert res['Ann']['Current Allocated Hours (this week)'] == 40 and res['Ann']['Resource Availability Status'] == 'Allocated'
    assert len(rows(wb['Resource Skills'])) == 2


def test_derived_client_and_project_figures():
    _, wb = export()
    acme = next(x for x in rows(wb['Clients']) if x['Client Name'] == 'Acme')
    assert (acme['Total Projects'], acme['Active Projects'], acme['Closed Projects'], acme['Total Assigned Resources']) == (2, 1, 0, 2)
    portal = next(x for x in rows(wb['Projects']) if x['Project Name'] == 'Portal')
    assert portal['Total Assigned Resources'] == 2 and portal['Total Contractual Allocation % (current assignments)'] == 1
    assert portal['Total Planned Allocation Hours'] == 26 * 20 + 44 * 40


def test_formatting_ids_dates_and_injection_guard():
    _, wb = export()
    ws = wb['Allocation Planner']
    assert ws.freeze_panes == 'A2' and ws.tables and list(ws.tables.values())[0].tableStyleInfo.showRowStripes
    hdr = {c.value: c.column for c in ws[1]}
    assert ws.cell(1, 1).fill.fgColor.rgb.endswith('1F3864') and ws.cell(1, 1).font.b
    row = 2
    assert ws.cell(row, hdr['Weekly Allocation Start Date']).number_format == 'DD-MMM-YYYY'
    assert ws.cell(row, hdr['Weekly Planned Hours']).number_format == '#,##0.00'
    pct = next(r for r in range(2, ws.max_row + 1) if ws.cell(r, hdr['Contractual Allocation % (week)']).value is not None)
    assert ws.cell(pct, hdr['Contractual Allocation % (week)']).number_format == '0.0%'
    res = wb['Resources']; h = {c.value: c.column for c in res[1]}
    ann = next(r for r in range(2, res.max_row + 1) if res.cell(r, h['Employee Name']).value == 'Ann')
    assert res.cell(ann, h['Employee ID']).value == '0042' and res.cell(ann, h['Employee ID']).data_type == 's'
    assert res.cell(ann, h['Comments']).value == '\'=HYPERLINK("http://evil")' and res.cell(ann, h['Comments']).data_type == 's'
    cl = wb['Clients']; hc = {c.value: c.column for c in cl[1]}
    assert '007' in [cl.cell(r, hc['Client Code']).value for r in range(2, cl.max_row + 1)]
    assert safe_text('+1') == "'+1" and safe_text('Plain') == 'Plain' and safe_text(5) == 5


def test_read_only_and_audited():
    before = db_snapshot()
    db = SessionLocal(); n_audit = db.scalar(select(func.count()).select_from(AuditLog)); db.close()
    export('rm@t.local')
    assert db_snapshot() == before
    db = SessionLocal()
    try:
        logs = db.scalars(select(AuditLog).where(AuditLog.entity_id == 'complete-data-export')).all()
        assert db.scalar(select(func.count()).select_from(AuditLog)) == n_audit + 1
        body = json.loads(logs[-1].after_json)
        assert logs[-1].action == 'export' and body['counts']['Assignments'] == 3
    finally:
        db.close()


def test_access_control():
    for e in ('sa@t.local', 'rm@t.local', 'pmo@t.local'):
        assert client.get(URL, headers=tok(e)).status_code == 200
    for e in ('dm@t.local', 'pm@t.local'):                             # portfolio-scoped roles cannot export everything
        assert client.get(URL, headers=tok(e)).status_code == 403
    assert client.get(URL).status_code == 401
