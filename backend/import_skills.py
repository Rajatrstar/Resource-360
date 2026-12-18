"""Import employee skill sets from the 'Skill Set Offshore' workbook into the Skill Master.

Usage (from backend/):
    python import_skills.py "<workbook.xlsx>"              # PREVIEW only (default) - writes nothing
    python import_skills.py "<workbook.xlsx>" --commit     # apply in ONE transaction
Options: --sheet NAME (default 'Sheet1'), --user EMAIL (audit actor, default first Resource Manager)

Source: one row per (employee, skill); column A = "<Emp ID> <Employee Name>", column B = skill name.
Rules:
- Skills go into the Skill Master (`skills`); employee links into `resource_skills`. Proficiency, years, category and
  primary are left empty: the workbook does not carry them.
- Skill names are matched case-insensitively, against the Skill Master and within the sheet ("Web Development" and
  "Web development" are one skill; the first spelling seen is kept).
- Employees are matched by name first (the sheet's IDs do not always agree with Resource360), then by employee ID when
  the sheet's name words all appear in the Resource360 name ("Manish Rajput" -> "Manish Singh Rajput").
  Every match that is not an exact ID + name match is listed in the preview. Unmatched employees are skipped.
- Additive and safe to re-run: existing skills and links are kept, never changed or removed.
"""
import argparse, re, sys, unicodedata
from collections import defaultdict
from openpyxl import load_workbook
from sqlalchemy import select
from app.db import SessionLocal
from app.models import Resource, Skill, ResourceSkill, User, Role
from app.api.resources import audit, res_context


def norm(v):
    return None if v is None else (re.sub(r"\s+", " ", unicodedata.normalize("NFKC", str(v))).strip() or None)


def read_source(path, sheet):
    wb = load_workbook(path, read_only=True, data_only=True)
    if sheet not in wb.sheetnames:
        raise SystemExit(f"STOP: sheet '{sheet}' not found (sheets: {', '.join(wb.sheetnames)})")
    people, bad = {}, []
    for i, (emp, skill, *_) in enumerate(wb[sheet].iter_rows(min_row=2, values_only=True), start=2):
        emp, skill = norm(emp), norm(skill)
        if not emp and not skill:
            continue
        m = re.match(r"(RSTR\d+)\s+(.+)", emp or "", re.I)
        if not m or not skill:
            bad.append((i, emp, skill))
            continue
        p = people.setdefault((m.group(1).upper(), m.group(2)), [])
        if skill.casefold() not in {s.casefold() for s in p}:
            p.append(skill)
    return people, bad


def match(resources, eid, name):
    by_name = [r for r in resources if norm(r.employee_name).casefold() == name.casefold()]
    if len(by_name) == 1:
        return by_name[0]
    r = next((r for r in resources if (r.employee_id or "").upper() == eid), None)
    if r and set(name.casefold().split()) <= set(norm(r.employee_name).casefold().split()):
        return r
    return None


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("workbook")
    ap.add_argument("--sheet", default="Sheet1")
    ap.add_argument("--commit", action="store_true")
    ap.add_argument("--user", default=None)
    args = ap.parse_args()
    people, bad = read_source(args.workbook, args.sheet)
    db = SessionLocal()
    try:
        resources = db.scalars(select(Resource)).all()
        skills = {s.name.casefold(): s for s in db.scalars(select(Skill)).all()}
        links = {(x.resource_id, x.skill_id) for x in db.scalars(select(ResourceSkill)).all()}
        actor = None
        if args.commit:
            q = select(User).join(Role, Role.id == User.role_id)
            actor = db.scalar(q.where(User.email == args.user)) if args.user else db.scalar(q.where(Role.name == "Resource Manager"))
            if not actor:
                raise SystemExit("STOP: audit user not found. Nothing was changed.")

        new_skills, added, kept, unmatched, remapped = {}, defaultdict(list), 0, [], []
        for (eid, name), skill_names in sorted(people.items(), key=lambda kv: kv[0][1]):
            r = match(resources, eid, name)
            if not r:
                unmatched.append((eid, name, len(skill_names)))
                continue
            if (r.employee_id or "").upper() != eid or norm(r.employee_name) != name:
                remapped.append((eid, name, r.employee_id, r.employee_name))
            for sn in skill_names:
                s = skills.get(sn.casefold())
                if not s:
                    s = Skill(name=sn[:120], active=True)
                    skills[sn.casefold()] = new_skills[sn.casefold()] = s
                    if args.commit:
                        db.add(s)
                        db.flush()
                        audit(db, actor, "skill", s.id, "create", None, {"name": s.name, "source": "Skill_Set_Offshore import"},
                              context={"name": s.name})
                if s.id is not None and (r.id, s.id) in links:
                    kept += 1
                    continue
                added[r].append(s.name)
                if args.commit:
                    db.add(ResourceSkill(resource_id=r.id, skill_id=s.id, is_primary=False))
                    links.add((r.id, s.id))
            if args.commit and added[r]:
                audit(db, actor, "resource", r.id, "skill_add", None, {"skills": added[r], "source": "Skill_Set_Offshore import"},
                      context=res_context(r))

        print(f"Source: {sum(len(v) for v in people.values())} skill rows, {len(people)} employees, sheet '{args.sheet}'")
        if bad:
            print(f"Skipped {len(bad)} unreadable rows: {bad[:10]}")
        print(f"New Skill Master entries: {len(new_skills)}")
        print(f"New employee-skill links: {sum(len(v) for v in added.values())} across {len(added)} employees (already present: {kept})")
        if remapped:
            print("Matched with a different ID or name in Resource360:")
            for eid, name, rid, rname in remapped:
                print(f"  sheet {eid} {name}  ->  {rid} {rname}")
        if unmatched:
            print("NOT IMPORTED (no Resource360 employee found):")
            for eid, name, n in unmatched:
                print(f"  {eid} {name} ({n} skills)")
        if args.commit:
            db.commit()
            print("Committed.")
        else:
            db.rollback()
            print("PREVIEW only - nothing written. Re-run with --commit to apply.")
    finally:
        db.close()


if __name__ == "__main__":
    sys.exit(main())
