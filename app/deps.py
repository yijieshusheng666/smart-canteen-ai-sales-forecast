from __future__ import annotations

from fastapi import Depends, Request
from sqlalchemy.orm import Session

from . import common, models, security
from .common import BizError
from .database import get_db


def _bearer(request: Request) -> str:
    header = request.headers.get("Authorization", "")
    if not header.lower().startswith("bearer "):
        raise BizError(40101, "未登录或令牌缺失", http_status=401)
    return header[7:].strip()


def get_current_user(request: Request, db: Session = Depends(get_db)) -> models.AppUser:
    token = _bearer(request)
    try:
        payload = security.decode_token(token, "access")
    except Exception:
        raise BizError(40102, "访问令牌无效或已过期", http_status=401)
    user = db.get(models.AppUser, int(payload.get("sub", 0)))
    if not user or user.status != "ACTIVE":
        raise BizError(40103, "账号不存在或已停用", http_status=401)
    return user


def require_perm(perm: str, write: bool = False):
    def _dep(user: models.AppUser = Depends(get_current_user)) -> models.AppUser:
        if not security.has_perm(user.role_mask, perm, write=write):
            raise BizError(40301, "无权限执行该操作", http_status=403)
        return user
    return _dep


def ensure_canteen_scope(user: models.AppUser, canteen_id: int) -> None:
    """食堂管理员/库管的数据范围校验：本人所属食堂。"""
    if user.canteen_id and user.canteen_id != canteen_id:
        raise BizError(40302, "超出本食堂数据范围", http_status=403)


def ensure_stall_scope(user: models.AppUser, stall_id: int | None) -> None:
    """备餐员的数据范围校验：本档口。"""
    if user.stall_id and stall_id and user.stall_id != stall_id:
        raise BizError(40303, "超出本档口数据范围", http_status=403)
