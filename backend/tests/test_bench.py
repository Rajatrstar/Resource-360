"""Monthly bench (Heat Map > Monthly Bench): rules, summary / details reconciliation, live effect of project, assignment
and employment changes made through the real APIs, and permissions. Today is pinned to 2026-11-25 by conftest."""
from datetime import date
import pytest
from fastapi.testclient import TestClient
from app.main import app
from app.db import Base, engine, SessionLocal
from app.models import (Role, User, Client, Project, Resource, Designation, Skill, ResourceSkill, ResourceProjectAssignment as RPA,
                        ContractualAllocationCommitment as CAC, WeeklyPlannedAllocation as WPA, UserPortfolioAccess)
from app.core.security import hash_password

client = TestClient(app)
PW = 'pw-12345'
IDS = {}
D = date


@pytest.fixture(autouse=True)
def data():
    Base.metadata.drop_all(engine); Base.metadata.create_all(engine)
    IDS.clear()
    db = SessionLocal()
    try:
        for email, role in (('rm@t.local', 'Resource Manager'), ('dm@t.local', 'Delivery Manager'), ('emp@t.local', 'Employee')):
            r = Role(name=role); db.add(r); db.flush()
            u = User(email=email, password_hash=hash_password(PW), role_id=r.id); db.add(u); db.flush()
            IDS[email] = u.id
        acme, beta, rstar = Client(name='Acme'), Client(name='Beta'), Client(name='rSTAR')
        db.add_all([acme, beta, rstar]); db.flush()
        IDS['beta'] = beta.id
        for key, c, end, kw in (('jan31', acme, D(2027, 1, 31), {}), ('jan15', acme, D(2027, 1, 15), {}), ('long', beta, D(2027, 12, 31), {}),
                                ('internal', rstar, D(2027, 12, 31), {}), ('nbproject', acme, D(2027, 12, 31), {'billable_classification': 'Non-Billable'}),
                                ('open', acme, None, {}), ('inactive', acme, D(2027, 12, 31), {'status': 'Inactive'})):
            p = Project(**{'client_id': c.id, 'name': key, 'status': 'Active', 'start_date': D(2026, 1, 1), 'end_date': end, **kw})
            db.add(p); db.flush(); IDS[key] = p.id
        db.add(UserPortfolioAccess(user_id=IDS['dm@t.local'], client_id=beta.id))
        db.commit()
    finally:
        db.close()


def person(name, **kw):
    db = SessionLocal()
    try:
        r = Resource(employee_name=name, normalized_name=name.lower(), **kw); db.add(r); db.commit()
        IDS[name] = r.id
        return r.id
    finally:
        db.close()


def assign(name, project, start=D(2026, 1, 1), end=None, billing='Billable', pct=100, status='Active', commitments=None, hours=None, role='Dev', **kw):
    if name not in IDS:
        person(name)
    db = SessionLocal()
    try:
        a = RPA(resource_id=IDS[name], project_id=IDS[project], role_name=role, billable_classification=billing, lifecycle_status=status,
                start_date=start, end_date=end, **kw)
        db.add(a); db.flush()
        for p, f, t in commitments or [(pct, None, None)]:
            db.add(CAC(assignment_id=a.id, commitment_pct=p, effective_from=f, effective_to=t))
        if hours:
            db.add(WPA(assignment_id=a.id, week_start=D(2026, 11, 23), hours=hours))
        db.commit()
        return a.id
    finally:
        db.close()


def was_billable(*names):
    """A finished billable project in the past: only people with one on record are counted."""
    for n in names:
        assign(n, 'long', end=D(2026, 1, 30), role='Earlier role')


def h(email='rm@t.local'):
    return {'Authorization': 'Bearer ' + client.post('/api/auth/token', data={'username': email, 'password': PW}).json()['access_token']}


def bench(month, kind, email='rm@t.local'):
    r = client.get('/api/bench/resources', params={'month': month, 'type': kind}, headers=h(email))
    assert r.status_code == 200, r.text
    assert r.json()['count'] == len(r.json()['resources'])
    return {x['name']: x for x in r.json()['resources']}


def where(name, month):
    """'full' / 'partial' / None for one person."""
    found = [k for k in ('full', 'partial') if name in bench(month, k)]
    assert len(found) <= 1            # never counted twice in a month
    return found[0] if found else None


# ---------- project end date rules ----------
def test_month_end_completion_is_full_bench_from_the_next_month():
    assign('Ann', 'jan31')
    assert [where('Ann', m) for m in ('2026-12', '2027-01', '2027-02', '2027-03')] == [None, None, 'full', 'full']
    row = bench('2027-02', 'full')['Ann']
    assert (row['last_project'], row['last_client'], row['project_end_date'], row['bench_from']) == ('jan31', 'Acme', '2027-01-31', '2027-02-01')


def test_mid_month_completion_is_partial_then_full():
    assign('Ben', 'jan15')
    assert [where('Ben', m) for m in ('2026-12', '2027-01', '2027-02')] == [None, 'partial', 'full']
    assert bench('2027-01', 'partial')['Ben']['bench_from'] == bench('2027-02', 'full')['Ben']['bench_from'] == '2027-01-16'
    assert bench('2027-01', 'partial')['Ben']['bench_days'] == 10            # 18-29 Jan


def test_weekend_only_gap_is_not_bench():
    assign('Cal', 'jan31', end=D(2027, 1, 29))                               # Friday; 30-31 Jan is a weekend
    assert (where('Cal', '2027-01'), where('Cal', '2027-02')) == (None, 'full')


def test_project_end_date_caps_a_longer_assignment():
    assign('Ann', 'jan15', end=D(2027, 12, 31))
    assert where('Ann', '2027-02') == 'full'


# ---------- what qualifies ----------
def test_internal_and_non_billable_work_does_not_qualify():
    assign('Int', 'internal', billing='Non-Billable')
    assign('IntB', 'internal', billing='Billable')
    assign('NonB', 'long', billing='Non-Billable')
    assign('NbP', 'nbproject')
    assert bench('2027-01', 'full') == {}                # nobody here has a billable client project on record
    was_billable('Int', 'IntB', 'NonB', 'NbP')
    assert set(bench('2027-01', 'full')) == {'Int', 'IntB', 'NonB', 'NbP'}
    row = bench('2027-01', 'full')['Int']
    assert row['last_project'] == 'long' and row['bench_from'] == '2026-01-31'


def test_people_with_no_billable_project_on_record_are_not_counted():
    assign('HR', 'internal', billing='Non-Billable'); person('NewJoiner'); assign('Ann', 'jan31')
    assign('Future', 'long', start=D(2027, 3, 1))                             # planned work is on record
    s = client.get('/api/bench/monthly-summary', headers=h()).json()
    assert (s['employees_considered'], s['never_billable']) == (2, 2)
    row = bench('2027-02', 'full')
    assert set(row) == {'Ann', 'Future'} and row['Future']['last_project'] is None and row['Future']['next_project'] == 'long'


def test_internal_work_after_a_billable_project_does_not_hide_bench():
    assign('Ann', 'jan31'); assign('Ann', 'internal', billing='Non-Billable')
    row = bench('2027-02', 'full')['Ann']
    assert row['last_project'] == 'jan31'


def test_zero_percent_cancelled_and_empty_allocations_do_not_qualify():
    assign('Zero', 'open', commitments=[(100, None, D(2026, 12, 31)), (0, D(2027, 1, 1), None)])
    assign('Canc', 'long', status='Cancelled')
    assign('Empty', 'long', pct=None)
    assign('Hours', 'long', pct=None, hours=20)
    assign('Open', 'open')
    was_billable('Canc', 'Empty')
    assert where('Zero', '2026-12') is None and bench('2027-01', 'full')['Zero']['bench_from'] == '2027-01-01'
    assert set(bench('2027-01', 'full')) == {'Zero', 'Canc', 'Empty'}


def test_inactive_project_stops_qualifying_today():
    assign('Ann', 'inactive')
    assert (where('Ann', '2026-10'), where('Ann', '2026-11'), where('Ann', '2026-12')) == (None, 'partial', 'full')


# ---------- several assignments ----------
def test_another_billable_project_prevents_bench():
    assign('Ann', 'jan15'); assign('Ann', 'long')
    assert [where('Ann', m) for m in ('2027-01', '2027-02')] == [None, None]


def test_gap_before_a_future_project():
    assign('Ann', 'jan15'); assign('Ann', 'long', start=D(2027, 2, 15))
    assert [where('Ann', m) for m in ('2027-01', '2027-02', '2027-03')] == ['partial', 'partial', None]
    row = bench('2027-02', 'partial')['Ann']
    assert (row['bench_from'], row['bench_until'], row['next_project'], row['bench_days']) == ('2027-01-16', '2027-02-14', 'long', 10)


def test_back_to_back_projects_leave_no_gap():
    assign('Ann', 'jan15'); assign('Ann', 'long', start=D(2027, 1, 18))       # Fri -> Mon
    assert where('Ann', '2027-01') is None


# ---------- people ----------
def test_puneet_gandhi_and_former_employees_are_excluded():
    person('Puneet Gandhi'); person('Free'); person('Notice', employment_status='On Notice')
    person('Gone', employment_status='Separated', active=False); person('Off', employment_status='Inactive', active=False)
    was_billable('Puneet Gandhi', 'Free', 'Notice', 'Gone', 'Off')
    assert set(bench('2027-01', 'full')) == {'Free', 'Notice'}


def test_joining_and_exit_dates_limit_bench():
    person('New', date_of_joining=D(2027, 1, 11)); person('Leaver', employment_status='On Notice', date_of_exit=D(2027, 1, 20))
    was_billable('New', 'Leaver')
    assert [where('New', m) for m in ('2026-12', '2027-01', '2027-02')] == [None, 'partial', 'full']
    assert [where('Leaver', m) for m in ('2026-12', '2027-01', '2027-02')] == ['full', 'partial', None]


# ---------- changes made through the application take effect immediately ----------
def test_project_end_date_change():
    assign('Ann', 'jan31')
    assert where('Ann', '2027-02') == 'full'
    p = client.get(f"/api/projects/{IDS['jan31']}", headers=h()).json()
    r = client.put(f"/api/projects/{IDS['jan31']}", headers=h(), json={'version': p['version'], 'end_date': '2027-03-12'})
    assert r.status_code == 200, r.text
    assert [where('Ann', m) for m in ('2027-02', '2027-03', '2027-04')] == [None, 'partial', 'full']


def test_assignment_creation_and_release():
    was_billable('Ann')
    assert where('Ann', '2027-02') == 'full'
    r = client.post('/api/assignments', headers=h(), json={'resource_id': IDS['Ann'], 'project_id': IDS['long'], 'role_name': 'Dev', 'commitment_pct': 100,
                    'billable_classification': 'Billable', 'start_date': '2026-12-01', 'end_date': '2027-12-31'})
    assert r.status_code == 201, r.text
    assert where('Ann', '2027-02') is None
    r = client.post(f"/api/assignments/{r.json()['id']}/release", headers=h(),
                    json={'version': r.json()['version'], 'effective_date': '2027-02-15', 'reason': 'Planned roll-off'})
    assert r.status_code == 200, r.text
    assert [where('Ann', m) for m in ('2027-01', '2027-02', '2027-03')] == [None, 'partial', 'full']
    assert bench('2027-03', 'full')['Ann']['bench_from'] == '2027-02-15'


def test_employment_status_change():
    was_billable('Ann'); rid = IDS['Ann']
    assert where('Ann', '2027-02') == 'full'
    db = SessionLocal()
    try:
        r = db.get(Resource, rid); r.employment_status, r.active = 'Separated', False; db.commit()
    finally:
        db.close()
    assert where('Ann', '2027-02') is None


# ---------- API ----------
def test_summary_reconciles_with_details_for_every_month():
    assign('Ann', 'jan31'); assign('Ben', 'jan15'); assign('Cal', 'long'); assign('Dee', 'internal', billing='Non-Billable'); was_billable('Dee')
    assign('Eve', 'jan15'); assign('Eve', 'long', start=D(2027, 2, 15))
    s = client.get('/api/bench/monthly-summary', params={'start': '2026-01', 'months': 36}, headers=h()).json()
    assert len(s['months']) == 24 and (s['months'][0]['month'], s['months'][-1]['month']) == ('2026-01', '2027-12')
    for m in s['months']:
        full, part = bench(m['month'], 'full'), bench(m['month'], 'partial')
        assert (m['full'], m['partial']) == (len(full), len(part)) and not set(full) & set(part)
    feb = next(m for m in s['months'] if m['month'] == '2027-02')
    assert (feb['label'], feb['full'], feb['partial']) == ('February 2027', 3, 1)


def test_summary_window_and_validation():
    s = client.get('/api/bench/monthly-summary', headers=h()).json()
    assert len(s['months']) == 12 and s['months'][0]['month'] == '2026-11' and s['months'][0]['current']
    s = client.get('/api/bench/monthly-summary', params={'start': '2027-12'}, headers=h()).json()
    assert s['months'][0]['month'] == '2027-01' and s['months'][-1]['month'] == '2027-12'
    for params in ({'month': '2027-13', 'type': 'full'}, {'month': '2030-01', 'type': 'full'}, {'month': '0000-01', 'type': 'full'},
                   {'month': '2027-02', 'type': 'other'}, {'type': 'full'}):
        assert client.get('/api/bench/resources', params=params, headers=h()).status_code == 422


def test_details_show_resource_master_profile():
    db = SessionLocal()
    try:
        d, s1, s2 = Designation(name='Developer'), Skill(name='Azure'), Skill(name='Python'); db.add_all([d, s1, s2]); db.flush()
        r = Resource(employee_name='Ann', normalized_name='ann', employee_id='EMP1', designation_id=d.id); db.add(r); db.flush()
        db.add_all([ResourceSkill(resource_id=r.id, skill_id=s1.id), ResourceSkill(resource_id=r.id, skill_id=s2.id, is_primary=True)]); db.commit()
        IDS['Ann'] = r.id
    finally:
        db.close()
    was_billable('Ann')
    row = bench('2027-02', 'full')['Ann']
    assert (row['employee_id'], row['designation'], row['skills']) == ('EMP1', 'Developer', ['Python', 'Azure'])


def test_permissions_and_portfolio_scope():
    assign('Ann', 'jan31'); assign('Bea', 'long', end=D(2027, 1, 31)); assign('Cy', 'long', end=D(2027, 1, 31)); assign('Cy', 'open')
    for path, params in (('/api/bench/monthly-summary', {}), ('/api/bench/resources', {'month': '2027-02', 'type': 'full'})):
        assert client.get(path, params=params).status_code == 401
        assert client.get(path, params=params, headers=h('emp@t.local')).status_code == 403
        assert client.post(path, headers=h()).status_code == 405                # read-only
    assert set(bench('2027-02', 'full')) == {'Ann', 'Bea'}
    # The Delivery Manager sees Beta people only; Cy is busy on another client, so is not shown as free.
    assert set(bench('2027-02', 'full', 'dm@t.local')) == {'Bea'}


def test_weekly_heat_map_is_unchanged():
    assign('Ann', 'internal', billing='Non-Billable', hours=40)
    row = client.get('/api/heatmap', params={'week_start': '2026-11-23'}, headers=h()).json()['resources'][0]
    assert (row['planned_hours'], row['planned_pct'], row['available_hours']) == (40, 100, 0)


def test_weekly_heat_map_uses_the_week_of_any_date():
    """A mid-week date used to match no stored plan, so everyone looked like bench."""
    assign('Ann', 'long', hours=40)
    for day in ('2026-11-23', '2026-11-26', '2026-11-29'):                     # Mon, Thu, Sun
        r = client.get('/api/heatmap', params={'week_start': day}, headers=h()).json()
        assert r['week_start'] == '2026-11-23' and r['resources'][0]['planned_hours'] == 40
    assert client.get('/api/heatmap', params={'week_start': '2026-11-30'}, headers=h()).json()['resources'][0]['planned_hours'] == 0


def test_weekly_views_leave_out_people_not_employed_that_week():
    """Before joining, after leaving or once inactive a person is not available; weeks with planned hours stay visible."""
    person('Joins', date_of_joining=D(2026, 12, 16)); person('Left', employment_status='On Notice', date_of_exit=D(2026, 11, 27))
    assign('Resigned', 'long', end=D(2026, 11, 27), hours=40)
    db = SessionLocal()
    try:
        r = db.get(Resource, IDS['Resigned']); r.employment_status, r.active = 'Inactive', False; db.commit()
    finally:
        db.close()

    def names(path, **params):
        return {x['resource'] for x in client.get(path, params=params, headers=h()).json()['resources']}
    assert names('/api/heatmap', week_start='2026-11-23') == {'Left', 'Resigned'}
    assert names('/api/heatmap', week_start='2026-12-07') == set()
    assert names('/api/heatmap', week_start='2026-12-14') == {'Joins'}
    assert names('/api/availability', start='2026-11-30', days=7) == set()
    assert names('/api/availability', start='2026-11-23', days=30) == {'Joins', 'Left', 'Resigned'}


def test_dated_bench_exclusion_applies_to_weekly_and_monthly():
    """Puneet Jayee is left out of bench before 30 Nov 2026 only; afterwards the real assignments decide."""
    assign('Puneet Jayee', 'jan15', start=D(2026, 11, 30)); person('Puneet Gandhi'); assign('Ann', 'jan15', start=D(2026, 11, 30))
    assert [where('Puneet Jayee', m) for m in ('2026-10', '2026-11', '2026-12', '2027-01', '2027-02')] == [None, None, None, 'partial', 'full']
    assert where('Ann', '2026-10') == 'full'

    def excluded(week):
        return {x['resource'] for x in client.get('/api/heatmap', params={'week_start': week}, headers=h()).json()['resources'] if x['bench_excluded']}
    assert excluded('2026-11-23') == {'Puneet Jayee', 'Puneet Gandhi'}
    assert excluded('2026-11-30') == {'Puneet Gandhi'}


def test_aashish_kumar_is_never_on_bench():
    assign('Aashish Kumar', 'jan31'); assign('Aashish Soam', 'jan31')         # only the exact name is left out
    assert set(bench('2027-02', 'full')) == {'Aashish Soam'}
    rows = client.get('/api/heatmap', params={'week_start': '2027-02-01'}, headers=h()).json()['resources']
    assert {x['resource']: x['bench_excluded'] for x in rows} == {'Aashish Kumar': True, 'Aashish Soam': False}
