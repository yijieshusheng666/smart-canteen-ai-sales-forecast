from __future__ import annotations

from datetime import date

from fastapi import APIRouter, Depends, Query, Request
from sqlalchemy.orm import Session

from .. import models, security
from ..common import BizError, audit, ok, paginate
from ..database import get_db
from ..deps import require_perm
from ..schemas import RoleUpdateIn
from ..services import forecast_service
from ..services.serializers import audit_dict, user_dict

router = APIRouter(prefix="/api", tags=["系统管理"])


@router.get("/users")
def list_users(page: int = Query(1, ge=1), size: int = Query(20, ge=1, le=100),
               keyword: str | None = None,
               user: models.AppUser = Depends(require_perm("system_config", write=True)),
               db: Session = Depends(get_db)):
    q = db.query(models.AppUser)
    if keyword:
        q = q.filter(models.AppUser.campus_uid.like(f"%{keyword}%")
                     | models.AppUser.nickname.like(f"%{keyword}%"))
    return ok(paginate(q.order_by(models.AppUser.id), page, size, user_dict))


@router.patch("/users/{user_id}/roles")
def update_roles(user_id: int, payload: RoleUpdateIn, request: Request,
                 user: models.AppUser = Depends(require_perm("system_config", write=True)),
                 db: Session = Depends(get_db)):
    target = db.get(models.AppUser, user_id)
    if not target:
        raise BizError(40401, "用户不存在")
    try:
        mask = security.mask_from_roles(payload.roles)
    except ValueError as exc:
        raise BizError(40001, str(exc))
    if mask == 0:
        raise BizError(40001, "至少保留一个角色")
    before = security.roles_from_mask(target.role_mask)
    if "canteen_id" in payload.model_fields_set:
        target.canteen_id = payload.canteen_id
    if "stall_id" in payload.model_fields_set:
        target.stall_id = payload.stall_id
    if set(payload.roles) & {"CANTEEN_ADMIN", "PREP", "STOREKEEPER"}:
        if not target.canteen_id or not db.get(models.Canteen, target.canteen_id):
            raise BizError(40001, "请选择所属食堂")
    if "PREP" in payload.roles:
        stall = db.get(models.Stall, target.stall_id) if target.stall_id else None
        if not stall or stall.canteen_id != target.canteen_id or stall.status != "ACTIVE":
            raise BizError(40001, "请选择所属食堂的有效档口")
    else:
        target.stall_id = None
    target.role_mask = mask
    db.query(models.LoginSession).filter_by(user_id=target.id).delete()
    audit(db, user, "ROLE_CHANGE", "app_user", target.id,
          {"before": before, "after": payload.roles}, request)
    db.commit()
    db.refresh(target)
    return ok({"user": user_dict(target)})


@router.get("/audit-logs")
def list_audit_logs(page: int = Query(1, ge=1), size: int = Query(20, ge=1, le=100),
                    action: str | None = None, user_id: int | None = None,
                    start: date | None = None, end: date | None = None,
                    user: models.AppUser = Depends(require_perm("system_config", write=True)),
                    db: Session = Depends(get_db)):
    q = db.query(models.AuditLog)
    if action:
        q = q.filter(models.AuditLog.action == action)
    if user_id:
        q = q.filter(models.AuditLog.user_id == user_id)
    if start:
        q = q.filter(models.AuditLog.created_at >= str(start))
    if end:
        q = q.filter(models.AuditLog.created_at <= str(end) + " 23:59:59")
    return ok(paginate(q.order_by(models.AuditLog.id.desc()), page, size, audit_dict))


@router.get("/models")
def list_models(user: models.AppUser = Depends(require_perm("system_config", write=True))):
    registry = forecast_service.list_models()
    return ok({"active": registry.get("active", {}),
               "versions": sorted(registry.get("versions", []),
                                  key=lambda v: v.get("created_at", ""), reverse=True)})


@router.post("/models/{version}/activate")
def activate_model(version: str, request: Request,
                   user: models.AppUser = Depends(require_perm("system_config", write=True)),
                   db: Session = Depends(get_db)):
    registry = forecast_service.activate_model(version)
    audit(db, user, "MODEL_ACTIVATE", "model", version,
          {"active": registry.get("active", {})}, request)
    db.commit()
    return ok({"active": registry.get("active", {})})
