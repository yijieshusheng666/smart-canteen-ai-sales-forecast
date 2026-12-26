from __future__ import annotations

import secrets
from ..database import lock_writes
from datetime import datetime, timedelta

from sqlalchemy import func
from sqlalchemy.orm import Session

from .. import config, models, security
from ..common import BizError, audit, now, rules_for, round_money, slot_bounds
from ..deps import ensure_canteen_scope
from . import gateway, menu_service

# ---------------------------------------------------------------------------
# 公共辅助
# ---------------------------------------------------------------------------
def _menu_items_for_dish(db: Session, menu_id: int, dish_id: int) -> list[models.MenuItem]:
    return db.query(models.MenuItem).filter_by(menu_id=menu_id, dish_id=dish_id).all()


def release_reserved(db: Session, menu_id: int | None, dish_id: int, qty: int, stall_id: int) -> None:
    """释放预占份数（取消、超时、退款）。"""
    left = qty
    for item in db.query(models.MenuItem).filter_by(menu_id=menu_id, dish_id=dish_id, stall_id=stall_id):
        if left <= 0:
            break
        take = min(left, item.reserved_qty or 0)
        item.reserved_qty = (item.reserved_qty or 0) - take
        left -= take


def commit_sold(db: Session, menu_id: int | None, dish_id: int, qty: int, stall_id: int) -> None:
    """核销时把预占转为已售。"""
    left = qty
    for item in db.query(models.MenuItem).filter_by(menu_id=menu_id, dish_id=dish_id, stall_id=stall_id):
        if left <= 0:
            break
        reserved = item.reserved_qty or 0
        take = min(left, reserved)
        item.reserved_qty = reserved - take
        item.sold_qty = (item.sold_qty or 0) + take
        left -= take
    if left > 0:
        # 历史/异常订单没有预占记录时，直接计入已售
        for item in db.query(models.MenuItem).filter_by(menu_id=menu_id, dish_id=dish_id, stall_id=stall_id):
            item.sold_qty = (item.sold_qty or 0) + left
            break


def user_no_show_block(db: Session, user: models.AppUser, canteen, rules) -> bool:
    since = now().date() - timedelta(days=rules["block_days"])
    count = db.query(models.OrderMain).filter(
        models.OrderMain.user_id == user.id,
        models.OrderMain.status == "NO_SHOW",
        models.OrderMain.canteen_id == canteen.id,
        models.OrderMain.serve_date > since,
    ).count()
    return count >= rules["no_show_limit"]


def _check_menu_orderable(menu: models.Menu, slot: str) -> None:
    if menu.status != "ORDERING":
        raise BizError(42202, "当前菜单不在预订时段")
    if now() >= menu.cutoff_at:
        raise BizError(42202, "已到截单时间，停止接单")
    if slot not in config.MEAL_SLOTS.get(menu.meal_type, []):
        raise BizError(40001, "取餐时段不合法")


def _slot_reserved_count(db: Session, menu_id: int, slot: str) -> int:
    return db.query(models.OrderMain).filter(
        models.OrderMain.menu_id == menu_id,
        models.OrderMain.pickup_slot == slot,
        models.OrderMain.status.in_(config.SLOT_OCCUPY_STATUSES),
    ).count()


def _user_dish_qty(db: Session, user_id: int, menu_id: int, dish_id: int) -> int:
    value = (
        db.query(func.coalesce(func.sum(models.OrderItem.qty), 0))
        .join(models.OrderMain, models.OrderMain.id == models.OrderItem.order_id)
        .filter(
            models.OrderMain.user_id == user_id,
            models.OrderMain.menu_id == menu_id,
            models.OrderItem.dish_id == dish_id,
            models.OrderMain.status.notin_(("CLOSED", "REFUNDED")),
        )
        .scalar()
    )
    return int(value or 0)


# ---------------------------------------------------------------------------
# 下单
# ---------------------------------------------------------------------------
def create_order(db: Session, user: models.AppUser, payload, request) -> models.OrderMain:
    menu = db.get(models.Menu, payload.menu_id)
    if not menu:
        raise BizError(40401, "菜单不存在")
    menu_service.advance_menu_status(db, menu)
    _check_menu_orderable(menu, payload.pickup_slot)

    canteen = db.get(models.Canteen, menu.canteen_id)
    if not canteen or canteen.status != "ACTIVE":
        raise BizError(42204, "食堂暂停营业")

    rules = rules_for(canteen)
    if user_no_show_block(db, user, canteen, rules):
        raise BizError(42205, f"近{rules['block_days']}日内未取餐次数过多，预订权限受限")

    # 合并重复菜品
    merged = {}
    totals = {}
    for it in payload.items:
        if it.qty <= 0:
            raise BizError(40001, "菜品份数必须大于零")
        key = (it.dish_id, it.stall_id)
        merged[key] = merged.get(key, 0) + it.qty
        totals[it.dish_id] = totals.get(it.dish_id, 0) + it.qty
    if not merged:
        raise BizError(40001, "订单至少包含一个菜品")

    # 时段容量
    from ..common import slot_capacity
    capacity = slot_capacity(db, menu.canteen_id, payload.pickup_slot)
    if capacity <= 0:
        raise BizError(42206, "该时段未配置容量")
    if _slot_reserved_count(db, menu.id, payload.pickup_slot) + 1 > capacity:
        raise BizError(42207, "该取餐时段已满，请选择相邻时段")

    order_items: list[models.OrderItem] = []
    total = round_money(0)
    for (dish_id, stall_id), qty in merged.items():
        menu_items = _menu_items_for_dish(db, menu.id, dish_id)
        if stall_id is not None:
            menu_items = [i for i in menu_items if i.stall_id == stall_id]
        if len(menu_items) > 1:
            raise BizError(40001, "请选择菜品所属档口")
        if not menu_items:
            raise BizError(42208, f"菜品 {dish_id} 不在本菜单")
        item = menu_items[0]
        dish = item.dish
        if dish.status != "ACTIVE" or item.status != "SELLING":
            raise BizError(42209, f"菜品「{dish.name}」已售罄或停售")
        if _user_dish_qty(db, user.id, menu.id, dish_id) + totals[dish_id] > rules["max_qty"]:
            raise BizError(42203, f"菜品「{dish.name}」超出单用户限购份数")
        # 原子预占：仅当剩余可售份数足够时更新成功，杜绝负库存（AC-03）
        affected = db.query(models.MenuItem).filter(
            models.MenuItem.id == item.id,
            models.MenuItem.planned_qty - models.MenuItem.sold_qty - models.MenuItem.reserved_qty >= qty,
        ).update(
            {models.MenuItem.reserved_qty: models.MenuItem.reserved_qty + qty},
            synchronize_session=False,
        )
        if not affected:
            raise BizError(42201, f"菜品「{dish.name}」余量不足")
        price = item.promo_price or dish.price
        amount = round_money(price * qty)
        total += amount
        order_items.append(models.OrderItem(
            dish_id=dish_id, qty=qty, stall_id=item.stall_id, is_promo=bool(item.promo_price),
            unit_price=price, amount=amount,
        ))

    order = models.OrderMain(
        order_no=_unique_order_no(db),
        user_id=user.id,
        canteen_id=menu.canteen_id,
        menu_id=menu.id,
        serve_date=menu.serve_date,
        meal_type=menu.meal_type,
        pickup_slot=payload.pickup_slot,
        note=(payload.note or "")[:128],
        amount=round_money(total),
        expires_at=now()+timedelta(minutes=rules["unpaid_minutes"]),
        status="UNPAID",
    )
    order.items = order_items
    db.add(order)
    db.flush()
    return order


def _unique_order_no(db: Session) -> str:
    for _ in range(5):
        no = "SO" + datetime.now().strftime("%Y%m%d%H%M%S") + secrets.token_hex(3).upper()
        if not db.query(models.OrderMain).filter_by(order_no=no).first():
            return no
    raise BizError(50001, "订单号生成失败", http_status=500)


# ---------------------------------------------------------------------------
# 支付
# ---------------------------------------------------------------------------
def pay_order(db: Session, user: models.AppUser, order_id: int, channel: str, request) -> dict:
    order = db.get(models.OrderMain, order_id)
    if not order:
        raise BizError(40401, "订单不存在")
    if order.user_id != user.id:
        audit(db, user, "ACCESS_DENIED", "order", order_id, {"action": "pay"}, request)
        db.commit()
        raise BizError(40304, "无权操作他人订单", http_status=403)
    if channel not in config.PAY_CHANNELS:
        raise BizError(40001, "支付渠道不合法")
    if order.status != "UNPAID":
        raise BizError(42210, "订单当前状态不可支付")
    if now() > (order.expires_at or order.created_at + timedelta(minutes=config.UNPAID_TIMEOUT_MINUTES)):
        close_order(db, order)
        db.commit()
        raise BizError(42211, "订单已超时关闭，请重新下单")

    if not config.DEMO_MODE:
        existing = db.query(models.PaymentTransaction).filter_by(order_id=order.id, status="PENDING").first()
        if existing:
            if existing.channel != channel:
                raise BizError(40910, "请先完成已发起的支付或等待支付单关闭", http_status=409)
            return {"payment_no": existing.payment_no, "channel": channel,
                    "channel_label": config.PAY_CHANNEL_LABELS[channel], "order_no": order.order_no,
                    "amount": existing.amount, "status": "PENDING"}
    payment_no = "PAY" + datetime.now().strftime("%Y%m%d%H%M%S") + secrets.token_hex(3).upper()
    callback_id = "CB" + secrets.token_hex(8).upper()
    payment = models.PaymentTransaction(
        payment_no=payment_no, order_id=order.id, order_no=order.order_no,
        channel=channel, amount=round_money(order.amount), status="PENDING",
    )
    db.add(payment)
    order.pay_channel = channel
    db.flush()
    result = {
        "payment_no": payment_no, "channel": channel,
        "channel_label": config.PAY_CHANNEL_LABELS[channel],
        "amount": payment.amount, "order_no": order.order_no,
        "status": "PENDING",
    }
    if config.DEMO_MODE:
        result["mock_callback"] = {
            "payment_no": payment_no, "callback_id": callback_id,
            "status": "SUCCESS", "amount": payment.amount, "channel": channel,
            "sign": security.sign_callback(payment_no, callback_id, "SUCCESS", payment.amount, channel),
        }
    return result


def handle_payment_callback(db: Session, payload, request) -> dict:
    if not security.verify_callback_sign(
        payload.payment_no, payload.callback_id, payload.status, payload.amount, payload.channel, payload.sign
    ):
        raise BizError(40003, "回调验签失败", http_status=400)

    lock_writes(db)
    payment = db.query(models.PaymentTransaction).filter_by(payment_no=payload.payment_no).first()
    if not payment:
        raise BizError(40401, "支付流水不存在")
    if payload.amount != payment.amount or payload.channel != payment.channel:
        raise BizError(40004, "回调金额或渠道与支付单不一致", http_status=400)
    if payment.callback_id == payload.callback_id:
        order = db.get(models.OrderMain, payment.order_id)
        return {"payment_no": payment.payment_no, "order_status": order.status, "idempotent": True}
    if payment.status == "SUCCESS":
        order = db.get(models.OrderMain, payment.order_id)
        return {"payment_no": payment.payment_no, "order_status": order.status, "idempotent": True}

    order = db.get(models.OrderMain, payment.order_id)
    if payload.status == "SUCCESS":
        if payment.status != "PENDING" or now() >= (order.expires_at or order.created_at + timedelta(minutes=config.UNPAID_TIMEOUT_MINUTES)):
            raise BizError(42211, "支付单已失效，请核对渠道流水")
        if order.status != "UNPAID":
            raise BizError(42212, "订单状态已变更，支付回调未生效")
        order.status = "PAID"
        order.paid_at = now()
        order.pay_channel = payload.channel
        payment.status = "SUCCESS"
        payment.callback_id = payload.callback_id
        payment.paid_at = now()
        _issue_pickup_code(db, order)
        audit(db, None, "PAYMENT_CALLBACK", "order", order.id,
              {"payment_no": payment.payment_no, "amount": payment.amount}, request)
        db.commit()
    elif payload.status in ("FAILED", "CLOSED"):
        payment.status = "FAILED"
        payment.callback_id = payload.callback_id
        audit(db, None, "PAYMENT_FAILED", "order", order.id, {"payment_no": payment.payment_no}, request)
        db.commit()
    else:
        raise BizError(40001, "回调状态不合法")

    db.refresh(payment)
    return {
        "payment_no": payment.payment_no,
        "order_status": order.status,
        "idempotent": False,
        "pickup_code": _pickup_code(order),
    }


def _issue_pickup_code(db: Session, order: models.OrderMain) -> models.PickupRecord:
    record = db.query(models.PickupRecord).filter_by(order_id=order.id).first()
    if record:
        return record
    code = security.generate_pickup_code(order.order_no, order.user_id, order.created_at)
    record = models.PickupRecord(order_id=order.id, pickup_code=code)
    db.add(record)
    return record


def _pickup_code(order: models.OrderMain) -> str | None:
    return security.generate_pickup_code(order.order_no, order.user_id, order.created_at) \
        if order.status not in ("UNPAID", "CLOSED") else None


# ---------------------------------------------------------------------------
# 取消与退款
# ---------------------------------------------------------------------------
def close_order(db: Session, order: models.OrderMain) -> None:
    if order.status != "UNPAID":
        return
    for item in order.items:
        release_reserved(db, order.menu_id, item.dish_id, item.qty, item.stall_id)
    order.status = "CLOSED"
    order.updated_at = now()
    for payment in db.query(models.PaymentTransaction).filter_by(order_id=order.id, status="PENDING"):
        payment.status = "FAILED"


def cancel_order(db: Session, user: models.AppUser, order_id: int, refund_items, request) -> dict:
    order = db.get(models.OrderMain, order_id)
    if not order:
        raise BizError(40401, "订单不存在")
    is_owner = order.user_id == user.id
    is_admin = ("CANTEEN_ADMIN" in security.roles_from_mask(user.role_mask)
                and user.id != order.user_id)
    if not is_owner:
        if not is_admin:
            audit(db, user, "ACCESS_DENIED", "order", order.id, {"action": "cancel"}, request)
            db.commit()
            raise BizError(40304, "无权操作他人订单", http_status=403)
        ensure_canteen_scope(user, order.canteen_id)

    if order.status == "UNPAID":
        close_order(db, order)
        audit(db, user, "ORDER_CANCEL", "order", order.id, {"refund": 0, "type": "unpaid"}, request)
        db.flush()
        return {"order_id": order.id, "status": order.status, "refund_amount": 0}

    if order.status not in ("PAID", "PREPARING", "READY"):
        raise BizError(42213, "订单当前状态不可取消")
    menu = db.get(models.Menu, order.menu_id) if order.menu_id else None
    if menu and now() >= menu.cutoff_at:
        raise BizError(42202, "已到截单时间，不可取消订单")

    items = list(order.items)
    if not items:
        raise BizError(42215, "订单明细为空")

    # 计算退款范围
    refund_map: dict[int, int] = {}
    if refund_items:
        for ri in refund_items:
            refund_map[ri.dish_id] = refund_map.get(ri.dish_id, 0) + ri.qty
        for dish_id, qty in refund_map.items():
            available = sum(i.qty for i in items if i.dish_id == dish_id)
            if qty <= 0 or qty > available:
                raise BizError(40001, "退款明细不合法")
        full = sum(refund_map.values()) == sum(i.qty for i in items)
    else:
        full = True

    refund_amount = round_money(0)
    remaining = refund_map.copy()
    for item in sorted(items, key=lambda i: i.id):
        qty = item.qty if full else min(item.qty, remaining.get(item.dish_id, 0))
        if not full and qty:
            remaining[item.dish_id] -= qty
        if qty <= 0:
            continue
        refund_amount += round_money(item.unit_price * qty)
        release_reserved(db, order.menu_id, item.dish_id, qty, item.stall_id)
        if qty >= item.qty:
            db.delete(item)
        else:
            item.qty -= qty
            item.amount = round_money(item.unit_price * item.qty)

    payments = db.query(models.PaymentTransaction).filter_by(order_id=order.id, status="SUCCESS").all()
    if not config.DEMO_MODE:
        if len(payments) != 1:
            raise BizError(42231, "未匹配唯一支付流水，请人工核对")
        gateway.refund(payments[0], refund_amount)
    for payment in payments:
        payment.refunded_amount = (payment.refunded_amount or 0) + refund_amount
    if full:
        order.status = "REFUNDED"
        order.amount = 0
        for payment in db.query(models.PaymentTransaction).filter_by(order_id=order.id, status="SUCCESS"):
            payment.status = "REFUNDED"
    else:
        order.amount = round_money(order.amount - refund_amount)
    order.updated_at = now()
    audit(db, user, "REFUND" if order.status != "REFUNDED" else "REFUND_FULL", "order", order.id, {
        "refund_amount": round_money(refund_amount),
        "channel": order.pay_channel,
        "items": refund_map if not full else "ALL",
        "original_amount": round_money(order.amount + refund_amount),
    }, request)
    db.flush()
    return {
        "order_id": order.id,
        "status": order.status,
        "refund_amount": round_money(refund_amount),
        "refund_channel": order.pay_channel,
        "channel": order.pay_channel,
    }


# ---------------------------------------------------------------------------
# 定时任务辅助
# ---------------------------------------------------------------------------
def close_expired_orders(db: Session) -> int:
    lock_writes(db)
    threshold = now() - timedelta(minutes=config.UNPAID_TIMEOUT_MINUTES)
    orders = db.query(models.OrderMain).filter(
        models.OrderMain.status == "UNPAID",
        (models.OrderMain.expires_at <= now()) | ((models.OrderMain.expires_at.is_(None)) & (models.OrderMain.created_at < threshold)),
    ).all()
    for order in orders:
        close_order(db, order)
    db.commit()
    return len(orders)


def mark_no_shows(db: Session) -> int:
    """取餐时段结束后仍未核销的订单标记为未取餐（SRS 4.2）。"""
    lock_writes(db)
    menus = db.query(models.Menu).filter(models.Menu.status == "SERVING").all()
    count = 0
    for menu in menus:
        for slot in config.MEAL_SLOTS.get(menu.meal_type, []):
            _, end_dt = slot_bounds(menu.serve_date, slot)
            if now() < end_dt + timedelta(minutes=30):
                continue
            orders = db.query(models.OrderMain).filter(
                models.OrderMain.menu_id == menu.id,
                models.OrderMain.pickup_slot == slot,
                models.OrderMain.status.in_(("PAID", "PREPARING", "READY")),
            ).all()
            for order in orders:
                order.status = "NO_SHOW"
                order.updated_at = now()
                if order.user:
                    order.user.credit_score = max(0, (order.user.credit_score or 100) - 10)
                audit(db, None, "ORDER_NO_SHOW", "order", order.id, {}, None)
                count += 1
    db.commit()
    return count
