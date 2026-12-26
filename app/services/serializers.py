from __future__ import annotations

import base64
import io
from datetime import timedelta

from sqlalchemy.orm import Session

from .. import config, models
from ..common import now, round_money, slot_bounds


def user_dict(user: models.AppUser) -> dict:
    from ..security import mask_phone, role_labels, roles_from_mask
    roles = roles_from_mask(user.role_mask)
    return {
        "id": user.id,
        "campus_uid": user.campus_uid,
        "nickname": user.nickname,
        "phone_masked": mask_phone(user.phone),
        "has_phone": bool(user.phone),
        "roles": roles,
        "role_labels": role_labels(roles),
        "credit_score": user.credit_score,
        "canteen_id": user.canteen_id,
        "stall_id": user.stall_id,
        "status": user.status,
    }


def nutrition_dict(n: models.DishNutrition | None) -> dict | None:
    if not n:
        return None
    return {
        "calories": n.calories,
        "protein": n.protein,
        "fat": n.fat,
        "carb": n.carb,
        "sodium": n.sodium,
        "allergens": n.allergens or [],
        "recipe": n.recipe_json or [],
        "updated_at": n.updated_at.isoformat() if n.updated_at else None,
    }


def dish_dict(dish: models.Dish) -> dict:
    return {
        "id": dish.id,
        "name": dish.name,
        "category": dish.category,
        "price": round_money(dish.price),
        "image_url": dish.image_url or "",
        "taste_tags": dish.taste_tags or [],
        "status": dish.status,
        "nutrition": nutrition_dict(dish.nutrition),
    }


def menu_dict(menu: models.Menu) -> dict:
    return {
        "id": menu.id,
        "canteen_id": menu.canteen_id,
        "serve_date": menu.serve_date.isoformat(),
        "meal_type": menu.meal_type,
        "meal_label": config.MEAL_LABELS.get(menu.meal_type, menu.meal_type),
        "publish_at": menu.publish_at.isoformat(timespec="seconds"),
        "cutoff_at": menu.cutoff_at.isoformat(timespec="seconds"),
        "status": menu.status,
        "status_label": config.MENU_STATUS_LABELS.get(menu.status, menu.status),
    }


def menu_item_dict(item: models.MenuItem) -> dict:
    dish = item.dish
    remaining = max(0, (item.planned_qty or 0) - (item.sold_qty or 0) - (item.reserved_qty or 0))
    return {
        "id": item.id,
        "menu_id": item.menu_id,
        "stall_id": item.stall_id,
        "stall_name": item.stall.name if item.stall else "",
        "dish_id": item.dish_id,
        "name": dish.name if dish else "",
        "category": dish.category if dish else "",
        "price": round_money(item.promo_price or (dish.price if dish else 0)),
        "promo_price": item.promo_price,
        "image_url": (dish.image_url if dish else "") or "",
        "taste_tags": (dish.taste_tags if dish else []) or [],
        "nutrition": nutrition_dict(dish.nutrition if dish else None),
        "prepared_qty": item.prepared_qty or 0,
        "planned_qty": item.planned_qty,
        "sold_qty": item.sold_qty,
        "reserved_qty": item.reserved_qty,
        "remaining": remaining,
        "status": item.status,
        "status_label": config.MENU_ITEM_STATUS_LABELS.get(item.status, item.status),
    }


def pickup_for_order(db: Session, order_id: int) -> models.PickupRecord | None:
    return db.query(models.PickupRecord).filter_by(order_id=order_id).first()


def order_windows(db: Session, order: models.OrderMain) -> list[str]:
    if not order.menu_id:
        return []
    stalls = (
        db.query(models.Stall)
        .join(models.MenuItem, models.MenuItem.stall_id == models.Stall.id)
        .join(models.OrderItem, models.OrderItem.dish_id == models.MenuItem.dish_id)
        .filter(models.MenuItem.menu_id == order.menu_id, models.OrderItem.order_id == order.id,
                models.MenuItem.stall_id == models.OrderItem.stall_id)
        .distinct()
        .all()
    )
    return [s.name for s in stalls]


def order_notice(order: models.OrderMain, windows: list[str]) -> str:
    window = "、".join(windows) if windows else "指定档口"
    if order.status == "READY":
        return f"菜品已备好，请到{window}取餐"
    if order.status == "PREPARING":
        return f"正在备餐，完成后将提醒您到{window}取餐"
    if order.status == "COMPLETED":
        return "已取餐完成"
    if order.status == "NO_SHOW":
        return "取餐时段已结束，订单未核销"
    if order.status == "REFUNDED":
        return "订单已退款"
    if order.status == "CLOSED":
        return "订单已关闭"
    if order.status == "UNPAID":
        return "订单待支付，支付后生成取餐码"
    return ""


def order_dict(db: Session, order: models.OrderMain, include_qr: bool = False) -> dict:
    pickup = pickup_for_order(db, order.id)
    windows = order_windows(db, order)
    items = [{
        "dish_id": i.dish_id, "stall_id": i.stall_id,
        "dish_name": i.dish.name if i.dish else "",
        "qty": i.qty,
        "unit_price": round_money(i.unit_price),
        "amount": round_money(i.amount),
    } for i in order.items]
    data = {
        "id": order.id,
        "order_no": order.order_no,
        "user_id": order.user_id,
        "canteen_id": order.canteen_id,
        "menu_id": order.menu_id,
        "serve_date": order.serve_date.isoformat() if order.serve_date else None,
        "meal_type": order.meal_type,
        "meal_label": config.MEAL_LABELS.get(order.meal_type, order.meal_type),
        "pickup_slot": order.pickup_slot,
        "pickup_windows": windows,
        "note": order.note or "",
        "amount": round_money(order.amount),
        "pay_channel": order.pay_channel,
        "pay_channel_label": config.PAY_CHANNEL_LABELS.get(order.pay_channel, order.pay_channel),
        "status": order.status,
        "status_label": config.ORDER_STATUS_LABELS.get(order.status, order.status),
        "created_at": order.created_at.isoformat(timespec="seconds"),
        "paid_at": order.paid_at.isoformat(timespec="seconds") if order.paid_at else None,
        "expires_at": (order.expires_at or order.created_at + timedelta(minutes=config.UNPAID_TIMEOUT_MINUTES)).isoformat(timespec="seconds")
        if order.status == "UNPAID" else None,
        "items": items,
        "pickup_code": pickup.pickup_code if pickup else None,
        "pickup_verified_at": pickup.verified_at.isoformat(timespec="seconds") if pickup and pickup.verified_at else None,
        "pickup_channel": pickup.channel if pickup else None,
        "notice": order_notice(order, windows),
    }
    if include_qr and pickup and order.status != "UNPAID":
        data["pickup_qr"] = pickup_qr_data_url(pickup.pickup_code)
    return data


def pickup_qr_data_url(code: str) -> str:
    import qrcode
    img = qrcode.make(code)
    buf = io.BytesIO()
    img.save(buf, format="PNG")
    return "data:image/png;base64," + base64.b64encode(buf.getvalue()).decode()


def forecast_result_dict(result: models.ForecastResult) -> dict:
    return {
        "id": result.id,
        "dish_id": result.dish_id, "stall_id": result.stall_id,
        "dish_name": result.dish.name if result.dish else "",
        "pred_qty": result.pred_qty,
        "lower_bound": result.lower_bound,
        "upper_bound": result.upper_bound,
        "adjusted_qty": result.adjusted_qty,
        "adjust_reason": result.adjust_reason,
        "final_qty": result.adjusted_qty if result.adjusted_qty is not None else result.pred_qty,
    }


def forecast_task_dict(db: Session, task: models.ForecastTask, with_results: bool = True, stall_id=None) -> dict:
    menu = db.query(models.Menu).filter_by(
        canteen_id=task.canteen_id, serve_date=task.serve_date, meal_type=task.meal_type
    ).first()
    results = sorted((r for r in task.results if not stall_id or stall_id == r.stall_id), key=lambda r: r.dish_id)
    data = {
        "id": task.id,
        "canteen_id": task.canteen_id,
        "serve_date": task.serve_date.isoformat(),
        "meal_type": task.meal_type,
        "meal_label": config.MEAL_LABELS.get(task.meal_type, task.meal_type),
        "model_version": task.model_version,
        "fallback": (task.model_version or "").startswith("rule-fallback"),
        "status": task.status,
        "started_at": task.started_at.isoformat(timespec="seconds") if task.started_at else None,
        "finished_at": task.finished_at.isoformat(timespec="seconds") if task.finished_at else None,
        "menu_id": menu.id if menu else None,
        "result_count": len(results),
        "missing_dish_ids": [],
    }
    if with_results:
        data["results"] = [forecast_result_dict(r) for r in results]
        if menu:
            expected = {(i.stall_id, i.dish_id) for i in menu.items if not stall_id or i.stall_id == stall_id}
            actual = {(r.stall_id, r.dish_id) for r in results}
            data["missing_dish_ids"] = sorted({dish for _, dish in expected - actual})
    return data


def prep_plan_dict(plan: models.PrepPlan) -> dict:
    return {
        "id": plan.id,
        "menu_id": plan.menu_id,
        "stall_id": plan.stall_id,
        "stall_name": plan.stall.name if plan.stall else "",
        "dish_id": plan.dish_id,
        "dish_name": plan.dish.name if plan.dish else "",
        "plan_qty": plan.plan_qty,
        "confirmed_qty": plan.confirmed_qty,
        "confirmed_by": plan.confirmed_by,
        "confirmed_at": plan.confirmed_at.isoformat(timespec="seconds") if plan.confirmed_at else None,
    }


def review_dict(review: models.Review) -> dict:
    return {
        "id": review.id,
        "order_id": review.order_id,
        "dish_id": review.dish_id,
        "dish_name": review.dish.name if review.dish else "",
        "score": review.score_json or {},
        "avg_score": round(sum((review.score_json or {}).values()) / max(1, len(review.score_json or {})), 2),
        "content": review.content or "",
        "status": review.status,
        "reply": review.reply or "",
        "reply_status": review.reply_status,
        "created_at": review.created_at.isoformat(timespec="seconds") if review.created_at else None,
        "low_score": (sum((review.score_json or {}).values()) / max(1, len(review.score_json or {}))) < config.REVIEW_LOW_SCORE,
    }


def audit_dict(log: models.AuditLog) -> dict:
    return {
        "id": log.id,
        "user_id": log.user_id,
        "action": log.action,
        "target_type": log.target_type,
        "target_id": log.target_id,
        "detail": log.detail or {},
        "ip": log.ip,
        "created_at": log.created_at.isoformat(timespec="seconds") if log.created_at else None,
    }


def menu_slots(db: Session, menu: models.Menu) -> list[dict]:
    rows = []
    for slot in config.MEAL_SLOTS.get(menu.meal_type, []):
        capacity = _slot_capacity(db, menu.canteen_id, slot)
        reserved = db.query(models.OrderMain).filter(
            models.OrderMain.menu_id == menu.id,
            models.OrderMain.pickup_slot == slot,
            models.OrderMain.status.in_(config.SLOT_OCCUPY_STATUSES),
        ).count()
        remaining = max(0, capacity - reserved)
        start_dt, end_dt = slot_bounds(menu.serve_date, slot)
        rows.append({
            "value": slot,
            "start": start_dt.isoformat(timespec="minutes"),
            "end": end_dt.isoformat(timespec="minutes"),
            "capacity": capacity,
            "reserved": reserved,
            "remaining": remaining,
            "enabled": remaining > 0 and now() < menu.cutoff_at and menu.status == "ORDERING",
        })
    return rows


def _slot_capacity(db: Session, canteen_id: int, slot: str) -> int:
    from ..common import slot_capacity
    return slot_capacity(db, canteen_id, slot)


def estimated_wait(db: Session, menu: models.Menu, slot: str, stall: models.Stall | None) -> int:
    """预计等待时间：该时段已占订单数 / 出餐能力 折算分钟。"""
    capacity_per_hour = (stall.capacity_per_hour if stall else 120) or 120
    reserved = db.query(models.OrderMain).filter(
        models.OrderMain.menu_id == menu.id,
        models.OrderMain.pickup_slot == slot,
        models.OrderMain.status.in_(config.SLOT_OCCUPY_STATUSES),
    ).count()
    return max(0, round(reserved / capacity_per_hour * 60))
