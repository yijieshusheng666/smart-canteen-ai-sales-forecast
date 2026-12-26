from __future__ import annotations

from datetime import date
from sqlalchemy import func
from fastapi import APIRouter, Depends, Query, Request
from sqlalchemy.orm import Session

from .. import config, models, security
from ..common import (BizError, audit, ok, paginate,
                      require_idempotency_key, run_idempotent)
from ..database import get_db
from ..deps import get_current_user, require_perm
from ..schemas import CallbackIn, CancelIn, OrderCreateIn, PayIn
from ..services import gateway, order_service
from ..services.serializers import order_dict

router = APIRouter(prefix="/api", tags=["预订与支付"])


@router.post("/orders")
def create_order(payload: OrderCreateIn, request: Request,
                 user: models.AppUser = Depends(require_perm("menu_browse_order", write=True)),
                 db: Session = Depends(get_db)):
    key = require_idempotency_key(request)

    def action():
        order = order_service.create_order(db, user, payload, request)
        return {"order": order_dict(db, order, include_qr=True)}

    return run_idempotent(db, key, "POST /api/orders", action, user)


@router.get("/orders")
def list_orders(page: int = Query(1, ge=1), size: int = Query(20, ge=1, le=100),
                status: str | None = None, scope: str = "mine", serve_date: date | None = None,
                meal_type: str | None = None, keyword: str = "",
                user: models.AppUser = Depends(get_current_user),
                db: Session = Depends(get_db)):
    q = db.query(models.OrderMain)
    if scope == "canteen":
        if "CANTEEN_ADMIN" not in security.roles_from_mask(user.role_mask):
            raise BizError(40301, "无权限查看食堂订单", http_status=403)
        q = q.filter(models.OrderMain.canteen_id == user.canteen_id)
    else:
        q = q.filter(models.OrderMain.user_id == user.id)
    o = models.OrderMain
    if serve_date:
        q = q.filter(o.serve_date == serve_date)
    if meal_type:
        q = q.filter(o.meal_type == meal_type)
    counts = dict(q.with_entities(o.status, func.count(o.id)).group_by(o.status).all())
    if keyword:
        q = q.filter(o.order_no.contains(keyword) | o.user.has(models.AppUser.campus_uid.contains(keyword))
                     | o.items.any(models.OrderItem.dish.has(models.Dish.name.contains(keyword))))
    if status:
        q = q.filter(o.status == status)
    q = q.order_by(models.OrderMain.id.desc())
    def serialize(order):
        data = order_dict(db, order)
        if scope == "canteen":
            data.update(account=order.user.campus_uid, phone=security.mask_phone(order.user.phone))
        return data
    return ok({**paginate(q, page, size, serialize), "counts": counts})


@router.get("/orders/{order_id}")
def get_order(order_id: int, request: Request,
              user: models.AppUser = Depends(get_current_user),
              db: Session = Depends(get_db)):
    order = db.get(models.OrderMain, order_id)
    if not order:
        raise BizError(40401, "订单不存在")
    is_owner = order.user_id == user.id
    is_admin = ("CANTEEN_ADMIN" in security.roles_from_mask(user.role_mask)
                and user.canteen_id == order.canteen_id)
    if not (is_owner or is_admin):
        audit(db, user, "ACCESS_DENIED", "order", order_id, {"action": "view"}, request)
        db.commit()
        raise BizError(40304, "无权查看他人订单", http_status=403)
    return ok({"order": order_dict(db, order, include_qr=True)})


@router.post("/orders/{order_id}/pay")
def pay_order(order_id: int, payload: PayIn, request: Request,
              user: models.AppUser = Depends(get_current_user),
              db: Session = Depends(get_db)):
    key = require_idempotency_key(request)

    def action():
        return order_service.pay_order(db, user, order_id, payload.channel, request)

    response = run_idempotent(db, key, f"POST /api/orders/{order_id}/pay", action, user)
    # Commit the payment before notifying the gateway so an immediate callback can find it.
    if not config.DEMO_MODE and config.PAYMENT_GATEWAY_URL:
        gateway.checkout(response["data"])
    return response


@router.post("/orders/{order_id}/cancel")
def cancel_order(order_id: int, request: Request,
                 payload: CancelIn = CancelIn(),
                 user: models.AppUser = Depends(get_current_user),
                 db: Session = Depends(get_db)):
    key = require_idempotency_key(request)

    def action():
        return order_service.cancel_order(db, user, order_id, payload.items, request)

    return run_idempotent(db, key, f"POST /api/orders/{order_id}/cancel", action, user)


@router.post("/payments/callback")
def payment_callback(payload: CallbackIn, request: Request, db: Session = Depends(get_db)):
    """支付渠道异步回调。渠道可能重复投递，按 callback_id 幂等（AC-22）。"""
    return ok(order_service.handle_payment_callback(db, payload, request))
