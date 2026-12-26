from __future__ import annotations

import re
import secrets

from fastapi import APIRouter, Depends, Request
from sqlalchemy.orm import Session

from .. import models, security
from ..common import now, BizError, audit, ok
from ..database import get_db
from ..deps import get_current_user, validate_session
from ..schemas import BindPhoneIn, LoginIn, RefreshIn
from ..services.serializers import user_dict

router = APIRouter(prefix="/api/auth", tags=["认证"])

PHONE_RE = re.compile(r"^1[3-9]\d{9}$")


@router.post("/login")
def login(payload: LoginIn, request: Request, db: Session = Depends(get_db)):
    user = db.query(models.AppUser).filter_by(campus_uid=payload.campus_uid).first()
    if not user or not security.verify_password(payload.password, user.password_hash):
        raise BizError(40104, "校园账号或密码错误", http_status=401)
    if not security.config.DEMO_MODE and payload.password == "123456":
        raise BizError(40104, "生产环境禁用演示密码", http_status=401)
    if user.status != "ACTIVE":
        raise BizError(40103, "账号已停用", http_status=401)
    sid = secrets.token_urlsafe(32)
    db.add(models.LoginSession(id=sid, user_id=user.id, last_activity=now()))
    audit(db, user, "LOGIN", "app_user", user.id, {}, request)
    db.commit()
    return ok({
        "access_token": security.create_access_token(user.id, user.role_mask, sid),
        "refresh_token": security.create_refresh_token(user.id, user.role_mask, sid),
        "token_type": "bearer",
        "expires_in": security.config.ACCESS_TOKEN_MINUTES * 60,
        "must_bind_phone": user.phone is None,
        "user": user_dict(user),
    })


@router.post("/bind-phone")
def bind_phone(payload: BindPhoneIn, request: Request,
               user: models.AppUser = Depends(get_current_user),
               db: Session = Depends(get_db)):
    if user.phone:
        raise BizError(40005, "手机号已绑定，不可重复绑定")
    if not PHONE_RE.match(payload.phone):
        raise BizError(40001, "手机号格式不正确")
    exists = db.query(models.AppUser).filter(
        models.AppUser.phone == payload.phone, models.AppUser.id != user.id
    ).first()
    if exists:
        raise BizError(40005, "该手机号已被其他账号绑定")
    user.phone = payload.phone
    audit(db, user, "BIND_PHONE", "app_user", user.id, {"phone_masked": security.mask_phone(payload.phone)}, request)
    db.commit()
    db.refresh(user)
    return ok({"user": user_dict(user), "must_bind_phone": False})


@router.post("/refresh")
def refresh(payload: RefreshIn, db: Session = Depends(get_db)):
    try:
        data = security.decode_token(payload.refresh_token, "refresh")
    except Exception:
        raise BizError(40102, "刷新令牌无效或已过期", http_status=401)
    sid = validate_session(db, data)
    user = db.get(models.AppUser, int(data.get("sub", 0)))
    if not user or user.status != "ACTIVE":
        raise BizError(40103, "账号不存在或已停用", http_status=401)
    return ok({
        "access_token": security.create_access_token(user.id, user.role_mask, sid),
        "refresh_token": security.create_refresh_token(user.id, user.role_mask, sid),
        "token_type": "bearer",
        "expires_in": security.config.ACCESS_TOKEN_MINUTES * 60,
        "user": user_dict(user),
    })


@router.post("/logout")
def logout(request: Request, user=Depends(get_current_user), db: Session = Depends(get_db)):
    db.query(models.LoginSession).filter_by(id=request.state.sid, user_id=user.id).delete()
    db.commit()
    return ok()


@router.get("/me")
def me(user: models.AppUser = Depends(get_current_user)):
    return ok({"user": user_dict(user)})
