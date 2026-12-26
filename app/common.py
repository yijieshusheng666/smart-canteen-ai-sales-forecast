from __future__ import annotations

import hashlib
from fastapi.encoders import jsonable_encoder
from .database import lock_writes
from .money import round_money as round_money
from datetime import date, datetime, time, timedelta

from fastapi import Request
from sqlalchemy.orm import Session

from . import config, models


class BizError(Exception):
    """业务异常。code 为业务状态码，与 HTTP 状态码分离（SRS 6.2）。"""

    def __init__(self, code: int, message: str, http_status: int = 200, data=None):
        super().__init__(message)
        self.code = code
        self.message = message
        self.http_status = http_status
        self.data = data


def ok(data=None, message: str = "success") -> dict:
    return {"code": 0, "message": message, "data": data}


def fail_body(code: int, message: str, data=None) -> dict:
    return {"code": code, "message": message, "data": data}


# ---------------------------------------------------------------------------
# 时间与时段
# ---------------------------------------------------------------------------
def now() -> datetime:
    return datetime.now()


def parse_slot(slot: str) -> tuple[time, time]:
    try:
        start_s, end_s = slot.split("-")
        return time.fromisoformat(start_s.strip()), time.fromisoformat(end_s.strip())
    except Exception:
        raise BizError(40001, f"取餐时段格式错误：{slot}")


def slot_bounds(serve_date: date, slot: str) -> tuple[datetime, datetime]:
    start_t, end_t = parse_slot(slot)
    return (
        datetime.combine(serve_date, start_t),
        datetime.combine(serve_date, end_t),
    )


def slot_minutes(slot: str) -> int:
    s, e = parse_slot(slot)
    return int((datetime.combine(date.today(), e) - datetime.combine(date.today(), s)).total_seconds() // 60)


def valid_slots(meal_type: str) -> list[str]:
    return list(config.MEAL_SLOTS.get(meal_type, []))


def slot_capacity(db: Session, canteen_id: int, slot: str) -> int:
    stalls = db.query(models.Stall).filter_by(canteen_id=canteen_id, status="ACTIVE").all()
    per_hour = sum(s.capacity_per_hour or 0 for s in stalls)
    return max(0, int(per_hour * slot_minutes(slot) / 60))


# ---------------------------------------------------------------------------
# 幂等（SRS 6.2：下单、退款、核销等写接口必须携带幂等键）
# ---------------------------------------------------------------------------
def require_idempotency_key(request: Request) -> str:
    key = (request.headers.get("Idempotency-Key") or "").strip()
    if not key:
        raise BizError(40002, "写接口必须携带 Idempotency-Key 请求头", http_status=400)
    if len(key) > 128:
        raise BizError(40002, "Idempotency-Key 过长", http_status=400)
    return key


def get_idempotent_response(db: Session, key: str, endpoint: str):
    rec = db.query(models.IdempotencyRecord).filter_by(key=key).first()
    if not rec:
        return None
    if rec.endpoint != endpoint:
        raise BizError(40903, "幂等键已用于其他操作", http_status=409)
    return rec.response_json


def save_idempotent_response(db: Session, key: str, endpoint: str, response: dict) -> None:
    db.add(models.IdempotencyRecord(key=key, endpoint=endpoint, response_json=response))


def run_idempotent(db: Session, key: str, endpoint: str, fn, user) -> dict:
    # Bind cached responses to the actor, scope and environment.
    scope = (user.id, user.role_mask, user.canteen_id, user.stall_id, config.DEMO_MODE)
    key = hashlib.sha256(f"{scope}:{key}".encode()).hexdigest()
    lock_writes(db)
    cached = get_idempotent_response(db, key, endpoint)
    if cached is not None:
        return cached
    response = jsonable_encoder(ok(fn()))
    save_idempotent_response(db, key, endpoint, response)
    db.commit()
    return response


# ---------------------------------------------------------------------------
# 审计
# ---------------------------------------------------------------------------
def client_ip(request: Request) -> str:
    forwarded = request.headers.get("X-Forwarded-For")
    if forwarded:
        return forwarded.split(",")[0].strip()
    return request.client.host if request.client else ""


def audit(db: Session, user: models.AppUser | None, action: str, target_type: str = "",
          target_id: str | int | None = None, detail: dict | None = None,
          request: Request | None = None) -> None:
    db.add(models.AuditLog(
        user_id=user.id if user else None,
        action=action,
        target_type=target_type,
        target_id=str(target_id) if target_id is not None else "",
        detail=jsonable_encoder(detail or {}),
        ip=client_ip(request) if request else "",
    ))


# ---------------------------------------------------------------------------
# 杂项
# ---------------------------------------------------------------------------
def rules_for(canteen):
    return {
        "cutoff_minutes": config.CUTOFF_MINUTES_BEFORE_SLOT,
        "max_qty": config.MAX_QTY_PER_DISH_PER_USER,
        "auto_settle": True,
        "unpaid_minutes": config.UNPAID_TIMEOUT_MINUTES,
        "block_days": config.NO_SHOW_BLOCK_DAYS,
        "no_show_limit": config.NO_SHOW_LIMIT,
        **(canteen.rules or {}),
    }


def make_order_no() -> str:
    import secrets
    return "SO" + datetime.now().strftime("%Y%m%d%H%M%S") + secrets.token_hex(2).upper()


def paginate(query, page: int, size: int, serializer) -> dict:
    total = query.count()
    rows = query.offset((page - 1) * size).limit(size).all()
    return {"total": total, "page": page, "size": size, "list": [serializer(r) for r in rows]}


def days_ago(n: int, base: date | None = None) -> date:
    return (base or date.today()) - timedelta(days=n)
