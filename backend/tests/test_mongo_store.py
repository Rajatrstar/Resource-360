"""MongoDB backend: persistence, cascades, conflicts and rollback. Runs only with DB_BACKEND=mongo (resource360_test)."""
import os
from datetime import date
import pytest
from sqlalchemy import select, func

pytestmark = pytest.mark.skipif(os.environ.get('DB_BACKEND') != 'mongo', reason='MongoDB backend tests need DB_BACKEND=mongo')


@pytest.fixture(scope='module')
def env():
    from app.db import Base, engine, SessionLocal, store
    from app.core.config import settings
    from app.mongo_store import MongoStore
    import app.models as m
    assert settings.mongodb_db == 'resource360_test'
    Base.metadata.drop_all(engine); Base.metadata.create_all(engine)
    db = SessionLocal()
    c = m.Client(name='Acme'); db.add(c); db.flush()
    p = m.Project(client_id=c.id, name='Apollo', status='Active', start_date=date(2026, 1, 5))
    r = m.Resource(employee_name='Kim', normalized_name='kim')
    db.add_all([p, r]); db.flush()
    a = m.ResourceProjectAssignment(resource_id=r.id, project_id=p.id, role_name='Dev')
    db.add(a); db.flush()
    db.add_all([m.WeeklyPlannedAllocation(assignment_id=a.id, week_start=date(2026, 1, 5), hours=20),
                m.WeeklyPlannedAllocation(assignment_id=a.id, week_start=date(2026, 1, 12), hours=30)])
    a_id, p_id = a.id, p.id
    db.commit(); db.close()
    other = lambda: MongoStore(settings.mongodb_uri, settings.mongodb_db, Base.metadata, settings.db_timezone)  # a second server process
    return dict(m=m, SessionLocal=SessionLocal, store=store, other=other, a_id=a_id, p_id=p_id, Base=Base)


def _ms(v):  # MongoDB (BSON) keeps timestamps to the millisecond; PostgreSQL / the working copy keep microseconds
    from datetime import datetime
    return v.replace(microsecond=v.microsecond // 1000 * 1000) if isinstance(v, datetime) else v


def table_rows(store, table):
    with store.engine.connect() as c:
        return sorted((tuple(_ms(v) for v in r) for r in c.execute(select(table)).all()), key=repr)


def test_saved_data_is_in_mongodb_and_visible_to_another_server(env):
    m = env['m']
    doc = env['store'].mdb['projects'].find_one({'_id': env['p_id']})
    assert doc['name'] == 'Apollo' and doc['start_date'].year == 2026          # dates stored as BSON dates
    s2 = env['other']()
    db = s2.session()
    assert db.scalar(select(func.sum(m.WeeklyPlannedAllocation.hours))) == 50
    assert db.get(m.Project, env['p_id']).start_date == date(2026, 1, 5)       # and come back as dates
    db.close()


def test_every_table_matches_between_mongodb_and_the_working_copy(env):
    s2 = env['other'](); s2.ensure_fresh()
    for t in env['Base'].metadata.sorted_tables:
        assert table_rows(env['store'], t) == table_rows(s2, t), t.name


def test_update_and_cascade_delete_reach_mongodb(env):
    m, col = env['m'], env['store'].mdb
    db = env['SessionLocal']()
    w = db.scalar(select(m.WeeklyPlannedAllocation).where(m.WeeklyPlannedAllocation.hours == 20))
    w.hours = 25; db.commit()
    assert col['weekly_planned_allocations'].find_one({'_id': w.id})['hours'] == 25
    # deleting the assignment cascades (foreign key ON DELETE CASCADE) to its weekly rows, in MongoDB too
    tmp = m.ResourceProjectAssignment(resource_id=db.get(m.ResourceProjectAssignment, env['a_id']).resource_id,
                                      project_id=env['p_id'], role_name='Temp')
    db.add(tmp); db.flush()
    db.add(m.WeeklyPlannedAllocation(assignment_id=tmp.id, week_start=date(2026, 2, 2), hours=8)); db.commit()
    assert col['weekly_planned_allocations'].count_documents({'assignment_id': tmp.id}) == 1
    db.delete(db.get(m.ResourceProjectAssignment, tmp.id)); db.commit()
    assert col['resource_project_assignments'].count_documents({'_id': tmp.id}) == 0
    assert col['weekly_planned_allocations'].count_documents({'assignment_id': tmp.id}) == 0
    db.close()


def test_simultaneous_saves_conflict_instead_of_overwriting(env):
    from app.mongo_store import DataChangedConflict
    m = env['m']
    s1, s2 = env['other'](), env['other']()
    d1, d2 = s1.session(), s2.session()             # both load the same version
    d1.get(m.Project, env['p_id']).comments = 'from server 1'; d1.commit()
    d2.get(m.Project, env['p_id']).comments = 'from server 2'
    with pytest.raises(DataChangedConflict):
        d2.commit()
    d2.rollback(); d2.close(); d1.close()
    assert s1.mdb['projects'].find_one({'_id': env['p_id']})['comments'] == 'from server 1'
    d2 = s2.session()                               # server 2 reloads and now sees server 1's save
    assert d2.get(m.Project, env['p_id']).comments == 'from server 1'
    d2.close()


def test_rolled_back_changes_never_reach_mongodb(env):
    m = env['m']
    db = env['SessionLocal']()
    db.add(m.Client(name='Never saved')); db.flush(); db.rollback(); db.close()
    assert env['store'].mdb['clients'].count_documents({'name': 'Never saved'}) == 0
    db = env['SessionLocal']()
    assert db.scalar(select(m.Client).where(m.Client.name == 'Never saved')) is None
    db.close()


def test_duplicate_rule_still_enforced(env):
    from sqlalchemy.exc import IntegrityError
    m = env['m']
    db = env['SessionLocal']()
    a = db.get(m.ResourceProjectAssignment, env['a_id'])
    db.add(m.ResourceProjectAssignment(resource_id=a.resource_id, project_id=a.project_id, role_name='Dev'))
    with pytest.raises(IntegrityError):              # one ACTIVE assignment per resource + project + role
        db.commit()
    db.rollback(); db.close()
    assert env['store'].mdb['resource_project_assignments'].count_documents({'role_name': 'Dev'}) == 1


def test_production_database_cannot_be_dropped(env):
    from app.mongo_store import MongoStore
    from app.core.config import settings
    from sqlalchemy import MetaData, Table, Column, Integer
    prod = MongoStore(settings.mongodb_uri, 'resource360', env['Base'].metadata)
    prod._ensure_schema = lambda: None
    md = MetaData(); Table('roles', md, Column('id', Integer, primary_key=True))
    with pytest.raises(RuntimeError, match='Refusing to drop'):
        prod._after_drop(md, prod.engine.connect(), tables=list(md.sorted_tables))


def test_timestamps_stored_in_database_time_zone_like_postgresql(env):
    from datetime import datetime, timezone
    m = env['m']
    db = env['SessionLocal']()
    n = m.Notification(message='tz', created_at=datetime(2026, 12, 14, 10, 31, tzinfo=timezone.utc))
    db.add(n); db.commit()
    # PostgreSQL (TimeZone Asia/Kolkata) stores an aware 10:31 UTC as 16:01 in a timestamp-without-time-zone column
    assert env['store'].mdb['notifications'].find_one({'message': 'tz'})['created_at'] == datetime(2026, 12, 14, 16, 1)
    db.close()
