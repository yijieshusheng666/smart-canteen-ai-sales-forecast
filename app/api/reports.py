from __future__ import annotations

from datetime import date

from fastapi import APIRouter, Depends, Query, Request
from fastapi.responses import Response
from sqlalchemy.orm import Session

from .. import models
from ..common import BizError, ok
from ..database import get_db
from ..deps import ensure_canteen_scope, require_perm
from ..schemas import DailyCloseIn, DifferenceConfirmIn, ReconcileRunIn
from ..services import reconcile_service, report_service

router = APIRouter(prefix="/api", tags=["报表与对账"])


def _canteen_id(user: models.AppUser, canteen_id: int | None) -> int:
    cid = canteen_id or user.canteen_id
    if not cid:
        raise BizError(40001, "缺少食堂参数")
    return cid


@router.get("/reports/daily")
def daily_report(date_: date | None = Query(None, alias="date"),
                 canteen_id: int | None = None,
                 user: models.AppUser = Depends(require_perm("reports")),
                 db: Session = Depends(get_db)):
    d = date_ or date.today()
    cid = _canteen_id(user, canteen_id)
    ensure_canteen_scope(user, cid)
    return ok(report_service.daily_report(db, cid, d))


@router.get("/reports/daily/export")
def export_daily(request: Request,
                 date_: date | None = Query(None, alias="date"),
                 canteen_id: int | None = None,
                 confirm: bool = False,
                 user: models.AppUser = Depends(require_perm("reports")),
                 db: Session = Depends(get_db)):
    if not confirm:
        raise BizError(40006, "导出需二次确认：请传入 confirm=true")
    d = date_ or date.today()
    cid = _canteen_id(user, canteen_id)
    ensure_canteen_scope(user, cid)
    text, filename = report_service.export_daily_csv(db, user, cid, d, request)
    return Response(
        content=text.encode("utf-8"),
        media_type="text/csv; charset=utf-8",
        headers={"Content-Disposition": f'attachment; filename="{filename}"'},
    )


@router.post("/reports/daily/close")
def close_daily(payload: DailyCloseIn, request: Request,
                user: models.AppUser = Depends(require_perm("reconcile", write=True)),
                db: Session = Depends(get_db)):
    return ok(reconcile_service.close_daily(db, user, payload.canteen_id, payload.date, request))


@router.post("/reconciliation/run")
def run_reconciliation(payload: ReconcileRunIn, request: Request,
                       user: models.AppUser = Depends(require_perm("reconcile", write=True)),
                       db: Session = Depends(get_db)):
    return ok(reconcile_service.run_reconciliation(
        db, user, payload.canteen_id, payload.serve_date, request
    ))


@router.get("/reconciliation/differences")
def list_differences(date_: date | None = Query(None, alias="date"),
                     canteen_id: int | None = None,
                     user: models.AppUser = Depends(require_perm("reconcile")),
                     db: Session = Depends(get_db)):
    d = date_ or date.today()
    cid = _canteen_id(user, canteen_id)
    ensure_canteen_scope(user, cid)
    rows = reconcile_service.list_differences(db, cid, d)
    return ok({"date": d.isoformat(), "canteen_id": cid, "differences": rows,
               "pending": [r for r in rows if not r.get("confirmed")]})


@router.post("/reconciliation/confirm")
def confirm_difference(payload: DifferenceConfirmIn, request: Request,
                       user: models.AppUser = Depends(require_perm("reconcile", write=True)),
                       db: Session = Depends(get_db)):
    return ok(reconcile_service.confirm_difference(
        db, user, payload.canteen_id, payload.serve_date, payload.order_no,
        payload.note or "", request,
    ))
