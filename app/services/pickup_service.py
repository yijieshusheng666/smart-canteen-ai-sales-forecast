from __future__ import annotations


from datetime import datetime, timedelta

from sqlalchemy.orm import Session

from .. import config, models, security
from ..common import BizError, audit, now, slot_bounds
from ..deps import ensure_canteen_scope, ensure_stall_scope
from . import order_service

def _check_locked(db, code):
    since = now() - timedelta(minutes=config.PICKUP_LOCK_MINUTES)
    failures = db.query(models.AuditLog).filter(
        models.AuditLog.target_id == code, models.AuditLog.action == "PICKUP_VERIFY_FAIL",
        models.AuditLog.created_at >= since,
    ).count()
    if failures >= config.PICKUP_FAIL_LIMIT:
        raise BizError(42216, "该取餐码校验失败次数过多，已临时锁定十分钟")


def _scope(user, order):
    ensure_canteen_scope(user, order.canteen_id)
    if "CANTEEN_ADMIN" not in security.roles_from_mask(user.role_mask):
        for item in order.items:
            ensure_stall_scope(user, item.stall_id)


def _window(order: models.OrderMain) -> tuple[datetime, datetime]:
    return slot_bounds(order.serve_date, order.pickup_slot)


def _in_window(order: models.OrderMain, at: datetime) -> bool:
    start, end = _window(order)
    return start <= at <= end


def _first_stall_name(db: Session, order: models.OrderMain) -> str:
    if not order.menu_id:
        return ""
    stall = (
        db.query(models.Stall)
        .join(models.MenuItem, models.MenuItem.stall_id == models.Stall.id)
        .join(models.OrderItem, models.OrderItem.dish_id == models.MenuItem.dish_id)
        .filter(models.MenuItem.menu_id == order.menu_id, models.OrderItem.order_id == order.id,
                models.MenuItem.stall_id == models.OrderItem.stall_id)
        .first()
    )
    return stall.name if stall else ""


def _do_verify(db: Session, order: models.OrderMain, record: models.PickupRecord,
               user: models.AppUser, verified_at: datetime, channel: str) -> None:
    record.verified_by = user.id
    record.verified_at = verified_at
    record.channel = channel
    order.status = "COMPLETED"
    order.updated_at = now()
    for item in order.items:
        order_service.commit_sold(db, order.menu_id, item.dish_id, item.qty, item.stall_id)


def verify_pickup(db: Session, user: models.AppUser, payload, request) -> dict:
    code = (payload.pickup_code or "").strip().upper()
    if not code:
        raise BizError(40001, "取餐码不能为空")
    _check_locked(db, code)

    record = db.query(models.PickupRecord).filter_by(pickup_code=code).first()
    if not record:
        audit(db, user, "PICKUP_VERIFY_FAIL", "pickup_code", code, {"reason": "not_found"}, request)
        db.commit()
        raise BizError(42217, "取餐码无效")

    order = db.get(models.OrderMain, record.order_id)
    if not order or not security.verify_pickup_code(code, order.order_no, order.user_id, order.created_at):
        audit(db, user, "PICKUP_VERIFY_FAIL", "pickup_code", code, {"reason": "bad_signature"}, request)
        db.commit()
        raise BizError(42217, "取餐码无效")

    _scope(user, order)
    if record.verified_at:
        raise BizError(40901, "该取餐码已核销", data={
            "first_verified_at": record.verified_at.isoformat(timespec="seconds"),
            "first_verified_by": record.verified_by,
            "stall": _first_stall_name(db, order),
        }, http_status=409)

    if order.status not in ("PAID", "PREPARING", "READY"):
        raise BizError(42218, "订单当前状态不可核销")
    at = now()
    force = bool(getattr(payload, "force", False))
    if not _in_window(order, at):
        if not (force and security.has_perm(user.role_mask, "pickup_verify", write=True)
                and "CANTEEN_ADMIN" in security.roles_from_mask(user.role_mask)):
            start, end = _window(order)
            raise BizError(42219, "不在取餐时段内，需管理员授权", data={
                "slot": order.pickup_slot,
                "slot_start": start.isoformat(timespec="seconds"),
                "slot_end": end.isoformat(timespec="seconds"),
            })
        audit(db, user, "PICKUP_FORCE_AUTH", "order", order.id,
              {"slot": order.pickup_slot, "verified_at": at.isoformat(timespec="seconds")}, request)

    _do_verify(db, order, record, user, at, payload.channel or "MANUAL")
    audit(db, user, "PICKUP_VERIFY", "order", order.id,
          {"pickup_code": code, "channel": payload.channel or "MANUAL"}, request)
    db.flush()
    return {
        "order_id": order.id,
        "order_no": order.order_no,
        "status": order.status,
        "verified_at": record.verified_at.isoformat(timespec="seconds"),
        "stall": _first_stall_name(db, order),
    }


def offline_sync(db: Session, user: models.AppUser, payload, request) -> dict:
    """断网时终端本地缓存的核销记录批量同步（FR-05-02、AC-07）。"""
    if not payload.records:
        raise BizError(40001, "同步记录为空")
    if len(payload.records) > 500:
        raise BizError(40001, "单次同步记录过多")

    # 同批次同一取餐码只保留最早时间，并记录批次内重复条数
    grouped: dict[str, datetime] = {}
    valid_count = 0
    for rec in payload.records:
        code = (rec.pickup_code or "").strip().upper()
        if not code or not rec.verified_at:
            continue
        if rec.verified_at.tzinfo:
            rec.verified_at = rec.verified_at.astimezone().replace(tzinfo=None)
        valid_count += 1
        if code not in grouped or rec.verified_at < grouped[code]:
            grouped[code] = rec.verified_at

    synced, duplicated = 0, max(0, valid_count - len(grouped))
    failed: list[dict] = []
    for code, at in grouped.items():
        record = db.query(models.PickupRecord).filter_by(pickup_code=code).first()
        if not record:
            failed.append({"pickup_code": code, "reason": "取餐码无效"})
            continue
        order = db.get(models.OrderMain, record.order_id)
        if not order or not security.verify_pickup_code(code, order.order_no, order.user_id, order.created_at):
            failed.append({"pickup_code": code, "reason": "取餐码签名校验失败"})
            continue
        try:
            _scope(user, order)
        except BizError:
            failed.append({"pickup_code": code, "reason": "超出核销范围"})
            continue
        if record.verified_at:
            duplicated += 1
            if _in_window(order, at) and at < record.verified_at:
                record.verified_at = at  # 重复记录以最早时间为准
            continue
        if order.status not in ("PAID", "PREPARING", "READY"):
            failed.append({"pickup_code": code, "reason": "订单当前状态不可核销"})
            continue
        if not _in_window(order, at):
            failed.append({"pickup_code": code, "reason": "核销时间不在取餐时段内"})
            continue
        _do_verify(db, order, record, user, at, "OFFLINE")
        synced += 1

    audit(db, user, "PICKUP_OFFLINE_SYNC", "terminal", payload.terminal_id,
          {"synced": synced, "duplicated": duplicated, "failed": len(failed)}, request)
    db.flush()
    return {
        "terminal_id": payload.terminal_id,
        "synced": synced,
        "duplicated": duplicated,
        "failed": failed,
    }
