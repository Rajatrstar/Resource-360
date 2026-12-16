import argparse, json
from app.services.excel_import import parse_workbook, normalize

ROLE_NAMES=["Super Administrator","Director of Delivery","Delivery Manager","Resource Manager","Program Manager","Project Manager","PMO","Executive Leadership"]

def main():
    ap=argparse.ArgumentParser(); ap.add_argument('workbook'); ap.add_argument('--commit',action='store_true'); ap.add_argument('--report',default='migration-preview.json'); ap.add_argument('--sheet',default=None,help='Worksheet to import (default: "Current Project Allocation", else "Project Allocation")'); args=ap.parse_args()
    result=parse_workbook(args.workbook,args.sheet)
    with open(args.report,'w',encoding='utf-8') as f: json.dump(result,f,indent=2,ensure_ascii=False)
    print(json.dumps(result['summary'],indent=2)); print(f"Preview report: {args.report}")
    if not args.commit:
        print('PREVIEW ONLY: rerun with --commit after reviewing the report.'); return
    from datetime import date
    from sqlalchemy import select, or_
    from app.db import Base, engine, SessionLocal
    from app.models import Role, Client, Project, Resource, ResourceProjectAssignment, ContractualAllocationCommitment, WeeklyPlannedAllocation
    Base.metadata.create_all(engine)
    db=SessionLocal()
    try:
        for name in ROLE_NAMES:
            if not db.scalar(select(Role).where(Role.name==name)): db.add(Role(name=name))
        db.flush()
        blocked_rows={i['row'] for i in result['issues'] if i.get('severity') == 'blocking'}
        skipped=0
        for row in result['records']:
            if row['source_row'] in blocked_rows or not row['client'] or not row['project'] or not row['employee']:
                skipped += 1
                continue
            client=db.scalar(select(Client).where(Client.name==row['client']))
            if not client: client=Client(name=row['client'],source_name=row['client_source']); db.add(client); db.flush()
            # Also match the original spreadsheet name, so a project renamed in the app is reused, not imported again.
            project=db.scalars(select(Project).where(Project.client_id==client.id,or_(Project.name==row['project'],*([Project.source_name==row['project_source']] if row['project_source'] else []))).order_by(Project.id)).first()
            if not project: project=Project(client_id=client.id,name=row['project'],source_name=row['project_source'],status=row['status'],start_date=date.fromisoformat(row['project_start']) if row['project_start'] else None,end_date=date.fromisoformat(row['project_end']) if row['project_end'] else None); db.add(project); db.flush()
            employee=row['employee'] or f"Unresolved source row {row['source_row']}"
            norm=normalize(employee).casefold()
            resource=db.scalar(select(Resource).where(Resource.normalized_name==norm))
            if not resource: resource=Resource(employee_name=employee,normalized_name=norm,primary_role=row['role'],active=True,weekly_capacity_hours=40); db.add(resource); db.flush()
            assignment=db.scalar(select(ResourceProjectAssignment).where(ResourceProjectAssignment.resource_id==resource.id,ResourceProjectAssignment.project_id==project.id,ResourceProjectAssignment.role_name==row['role']))
            if not assignment: assignment=ResourceProjectAssignment(resource_id=resource.id,project_id=project.id,role_name=row['role'],billable_classification=row['billable_classification'],assignment_status=row['status'],source_row=row['source_row']); db.add(assignment); db.flush()
            commitment=db.scalar(select(ContractualAllocationCommitment).where(ContractualAllocationCommitment.assignment_id==assignment.id))
            if not commitment: db.add(ContractualAllocationCommitment(assignment_id=assignment.id,commitment_pct=row['contractual_allocation_pct'],source_value=row['contractual_source_value']))
            for w in row['weekly_allocations']:
                from datetime import date
                week=date.fromisoformat(w['week_start'])
                existing=db.scalar(select(WeeklyPlannedAllocation).where(WeeklyPlannedAllocation.assignment_id==assignment.id,WeeklyPlannedAllocation.week_start==week))
                if not existing: db.add(WeeklyPlannedAllocation(assignment_id=assignment.id,week_start=week,hours=w['hours']))
        db.commit(); print(f'Import committed successfully. Skipped {skipped} unresolved/duplicate source rows.')
    except Exception:
        db.rollback(); raise
    finally: db.close()
if __name__=='__main__': main()
