"""Complete data export (read-only): GET /api/exports/resource360/complete returns one Excel workbook with every
Client, Project, Resource, Assignment and weekly allocation record. Organization-wide roles only: a portfolio-scoped
user (Delivery / Program / Project Manager) may not download the whole organization's data."""
import json, logging
from datetime import datetime, timezone
from fastapi import APIRouter, Depends, HTTPException, Response
from sqlalchemy.orm import Session
from app.db import get_db
from app.models import User, AuditLog
from app.core.security import current_user
from app.services.reports import ORG_WIDE_REPORT_ROLES
from app.services import complete_export as X

router = APIRouter(prefix="/api/exports")
log = logging.getLogger("resource360.export")
EXPORT_ROLES = ORG_WIDE_REPORT_ROLES      # Super Administrator, Resource Manager, Director of Delivery, Executive Leadership, PMO
XLSX = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"


def require_export(user: User = Depends(current_user)) -> User:
    if user.role.name not in EXPORT_ROLES:
        raise HTTPException(403, "Only Super Administrators, Resource Managers, Directors of Delivery, Executive Leadership "
                                 "and PMO can export the complete Resource360 data")
    return user


@router.get("/resource360/complete")
def export_complete(db: Session = Depends(get_db), user: User = Depends(require_export)):
    # Plain `def`: FastAPI runs it in a worker thread, so a large export does not block other requests.
    uid, email, role = user.id, user.email, user.role.name
    now = datetime.now()
    try:
        X.begin_snapshot(db)
        body, counts = X.build_workbook(db, email, role, now)
    except X.ExportValidationError as e:
        db.rollback()
        log.error("Complete export validation failed: %s", e)
        raise HTTPException(500, f"Export stopped: the extracted data did not match the database ({e}). Nothing was downloaded.")
    except Exception:
        db.rollback()
        log.exception("Complete export failed")
        raise HTTPException(500, "The export could not be generated. See the server log for details.")
    db.rollback()                         # end the read-only snapshot before writing the audit entry
    fname = f"Resource360_Complete_Data_Export_{now:%Y%m%d_%H%M}.xlsx"
    db.add(AuditLog(actor_user_id=uid, entity_type="report", entity_id="complete-data-export", action="export",
                    after_json=json.dumps({"report": "Complete Data Export", "format": "xlsx", "file": fname, "counts": counts,
                                           "context": {"name": f"Complete Data Export ({fname})"}}),
                    created_at=datetime.now(timezone.utc)))
    db.commit()
    return Response(content=body, media_type=XLSX, headers={"Content-Disposition": f'attachment; filename="{fname}"',
                                                            "Access-Control-Expose-Headers": "Content-Disposition"})
