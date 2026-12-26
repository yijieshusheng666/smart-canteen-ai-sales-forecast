from __future__ import annotations

from datetime import date

from sqlalchemy.orm import Session

from .. import models
from ..common import BizError, audit
from ..deps import ensure_canteen_scope
from ..database import lock_writes

TIME_TOLERANCE_MINUTES = 5
PAID_STATUSES = ("PAID", "PREPARING", "READY", "COMPLETED", "NO_SHOW")


def _confirmed_order_nos(db: Session, canteen_id: int, d: date) -> set[str]:
    prefix = f"{d.isoformat()}:{canteen_id}:"
    rows = db.query(models.AuditLog).filter(
        models.AuditLog.action == "RECONCILE_CONFIRM",
        models.AuditLog.target_id.like(prefix + "%"),
    ).all()
    return {r.target_id[len(prefix):] for r in rows}


def compute_differences(db: Session, canteen_id: int, d: date) -> list[dict]:
    orders = db.query(models.OrderMain).filter(
        models.OrderMain.canteen_id == canteen_id,
        models.OrderMain.serve_date == d,
    ).all()
    order_by_id = {o.id: o for o in orders}
    payments = db.query(models.PaymentTransaction).filter(
        models.PaymentTransaction.order_id.in_([o.id for o in orders] or [0])
    ).all()
    diffs: list[dict] = []
    seen_orders: set[int] = set()
    for p in payments:
        if p.status not in ("SUCCESS", "REFUNDED"):
            continue
        order = order_by_id.get(p.order_id)
        if not order:
            continue
        seen_orders.add(order.id)
        if p.status == "SUCCESS" and order.status in PAID_STATUSES:
            if p.amount - (p.refunded_amount or 0) != round(order.amount, 2):
                diffs.append({
                    "type": "AMOUNT",
                    "order_no": order.order_no,
                    "order_id": order.id,
                    "order_status": order.status,
                    "payment_status": p.status,
                    "order_amount": round(order.amount, 2),
                    "payment_amount": p.amount - (p.refunded_amount or 0),
                    "detail": "支付金额与订单金额不一致",
                })
            if p.paid_at and order.paid_at:
                gap = abs((p.paid_at - order.paid_at).total_seconds()) / 60
                if gap > TIME_TOLERANCE_MINUTES:
                    diffs.append({
                        "type": "TIME",
                        "order_no": order.order_no,
                        "order_id": order.id,
                        "order_status": order.status,
                        "payment_status": p.status,
                        "order_paid_at": order.paid_at.isoformat(timespec="seconds"),
                        "payment_paid_at": p.paid_at.isoformat(timespec="seconds"),
                        "gap_minutes": round(gap, 2),
                        "detail": "支付时间与订单支付时间相差超过五分钟",
                    })
        if order.status in ("UNPAID", "CLOSED") and p.status == "SUCCESS":
            diffs.append({
                "type": "STATUS",
                "order_no": order.order_no,
                "order_id": order.id,
                "order_status": order.status,
                "payment_status": p.status,
                "order_amount": round(order.amount, 2),
                "payment_amount": p.amount - (p.refunded_amount or 0),
                "detail": "渠道已支付但订单未更新为已支付",
            })

    # 系统内订单（有菜单归属）已支付却没有任何成功支付流水
    for order in orders:
        if order.id in seen_orders or order.menu_id is None:
            continue
        if order.status in PAID_STATUSES:
            diffs.append({
                "type": "STATUS",
                "order_no": order.order_no,
                "order_id": order.id,
                "order_status": order.status,
                "payment_status": "MISSING",
                "order_amount": round(order.amount, 2),
                "payment_amount": 0,
                "detail": "订单已支付但缺少渠道支付流水",
            })
    return diffs


def run_reconciliation(db: Session, user: models.AppUser | None, canteen_id: int, d: date, request) -> dict:
    if user:
        ensure_canteen_scope(user, canteen_id)
    lock_writes(db)
    diffs = compute_differences(db, canteen_id, d)
    settled = 0
    menus = db.query(models.Menu).filter_by(canteen_id=canteen_id, serve_date=d).all()
    for menu in menus:
        if menu.status in ("PREPARING", "SERVING", "FORECASTING", "CUTOFF"):
            menu.status = "SETTLED"
            settled += 1
    audit(db, user, "RECONCILE_RUN", "reconciliation", f"{d.isoformat()}:{canteen_id}",
          {"differences": len(diffs)}, request)
    if diffs:
        audit(db, user, "RECONCILE_ALERT", "reconciliation", f"{d.isoformat()}:{canteen_id}",
              {"differences": len(diffs)}, request)
    db.commit()
    return {
        "date": d.isoformat(),
        "canteen_id": canteen_id,
        "differences_count": len(diffs),
        "differences": diffs,
        "menus_settled": settled,
        "alert": "存在对账差异，请逐笔确认" if diffs else "",
    }


def list_differences(db: Session, canteen_id: int, d: date) -> list[dict]:
    diffs = compute_differences(db, canteen_id, d)
    confirmed = _confirmed_order_nos(db, canteen_id, d)
    for d_item in diffs:
        d_item["confirmed"] = d_item["order_no"] in confirmed
    return diffs


def confirm_difference(db: Session, user: models.AppUser, canteen_id: int, d: date,
                       order_no: str, note: str, request) -> dict:
    ensure_canteen_scope(user, canteen_id)
    diffs = [x for x in compute_differences(db, canteen_id, d) if x["order_no"] == order_no]
    if not diffs:
        raise BizError(40401, "该订单不存在对账差异")
    if order_no in _confirmed_order_nos(db, canteen_id, d):
        raise BizError(40908, "该差异已确认", http_status=409)
    audit(db, user, "RECONCILE_CONFIRM", "reconciliation",
          f"{d.isoformat()}:{canteen_id}:{order_no}",
          {"types": sorted({x["type"] for x in diffs}), "note": note or ""}, request)
    db.commit()
    return {"order_no": order_no, "confirmed": True, "types": sorted({x["type"] for x in diffs})}


def close_daily(db: Session, user: models.AppUser, canteen_id: int, d: date, request) -> dict:
    ensure_canteen_scope(user, canteen_id)
    menus = db.query(models.Menu).filter_by(canteen_id=canteen_id, serve_date=d).all()
    if not menus:
        raise BizError(40401, "该日期无菜单")
    for menu in menus:
        if menu.status in ("SETTLED", "SERVING", "PREPARING"):
            menu.status = "REVIEWED"
    audit(db, user, "DAILY_REVIEW", "report", f"{d.isoformat()}:{canteen_id}", {}, request)
    db.commit()
    return {"date": d.isoformat(), "canteen_id": canteen_id,
            "menus": [{"id": m.id, "status": m.status} for m in menus]}
