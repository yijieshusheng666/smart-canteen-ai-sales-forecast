from __future__ import annotations

from datetime import date, datetime, timedelta

from sqlalchemy.orm import Session

from .. import config, models, security
from ..common import BizError, audit, rules_for, now, parse_slot
from ..deps import ensure_canteen_scope
from ..database import lock_writes


def advance_menu_status(db: Session, menu: models.Menu, at: datetime | None = None) -> bool:
    """按时间推进菜单状态：发布 -> 开放预订 -> 截单（SRS 表 4-1）。"""
    t = at or now()
    changed = False
    if menu.status == "MENU_PUBLISHED" and t >= menu.publish_at:
        menu.status = "ORDERING"
        changed = True
    if menu.status in ("MENU_PUBLISHED", "ORDERING") and t >= menu.cutoff_at:
        menu.status = "CUTOFF"
        changed = True
    if changed:
        db.flush()
    return changed


def default_cutoff(serve_date: date, meal_type: str, minutes=config.CUTOFF_MINUTES_BEFORE_SLOT) -> datetime:
    slots = config.MEAL_SLOTS.get(meal_type) or []
    if not slots:
        raise BizError(40001, "餐次无可用取餐时段")
    start_t, _ = parse_slot(slots[0])
    first_start = datetime.combine(serve_date, start_t)
    return first_start - timedelta(minutes=minutes)


def publish_menu(db: Session, user: models.AppUser, payload, request) -> models.Menu:
    ensure_canteen_scope(user, payload.canteen_id)
    lock_writes(db)
    if payload.meal_type not in config.MEAL_TYPES:
        raise BizError(40001, "餐次不合法")
    if payload.serve_date < date.today():
        raise BizError(40001, "不能编排历史日期菜单")
    if not payload.items:
        raise BizError(40001, "菜单至少包含一个菜品")

    canteen = db.get(models.Canteen, payload.canteen_id)
    if not canteen or canteen.status != "ACTIVE":
        raise BizError(40401, "食堂不存在或已停用")

    publish_at = payload.publish_at or now()
    cutoff_at = payload.cutoff_at or default_cutoff(payload.serve_date, payload.meal_type, rules_for(canteen)["cutoff_minutes"])
    if cutoff_at <= publish_at:
        raise BizError(40001, "截单时间必须晚于发布时间")

    existing = db.query(models.Menu).filter_by(
        canteen_id=payload.canteen_id, serve_date=payload.serve_date, meal_type=payload.meal_type
    ).first()
    if existing and existing.status != "MENU_PUBLISHED":
        raise BizError(40904, "菜单已发布并进入预订流程，变更须走变更流程", http_status=409)

    if existing:
        menu = existing
        menu.publish_at = publish_at
        menu.cutoff_at = cutoff_at
        db.query(models.MenuItem).filter_by(menu_id=menu.id).delete()
        action = "MENU_CHANGE"
        detail = {"reason": payload.change_reason or "未填写"}
    else:
        menu = models.Menu(
            canteen_id=payload.canteen_id, serve_date=payload.serve_date,
            meal_type=payload.meal_type, publish_at=publish_at, cutoff_at=cutoff_at,
            status="MENU_PUBLISHED",
        )
        db.add(menu)
        db.flush()
        action = "MENU_PUBLISH"
        detail = {}

    seen = set()
    for it in payload.items:
        key = (it.stall_id, it.dish_id)
        if key in seen:
            raise BizError(40001, "同一档口同一菜品不可重复编排")
        seen.add(key)
        stall = db.get(models.Stall, it.stall_id)
        if not stall or stall.canteen_id != menu.canteen_id or stall.status != "ACTIVE":
            raise BizError(40001, f"档口 {it.stall_id} 不属于该食堂")
        dish = db.get(models.Dish, it.dish_id)
        if not dish or dish.status != "ACTIVE":
            raise BizError(40001, f"菜品 {it.dish_id} 不存在或已停用")
        if it.promo_price and it.promo_price >= dish.price:
            raise BizError(40001, "促销价必须低于原价")
        if it.planned_qty < 0:
            raise BizError(40001, "计划份数不能为负数")
        db.add(models.MenuItem(
            menu_id=menu.id, stall_id=it.stall_id, dish_id=it.dish_id,
            planned_qty=it.planned_qty, promo_price=it.promo_price, status="SELLING",
        ))
    advance_menu_status(db, menu)
    audit(db, user, action, "menu", menu.id, detail, request)
    db.commit()
    db.refresh(menu)
    return menu


def get_or_create_menu(db: Session, canteen_id: int, serve_date: date, meal_type: str) -> models.Menu | None:
    return db.query(models.Menu).filter_by(
        canteen_id=canteen_id, serve_date=serve_date, meal_type=meal_type
    ).first()


def advance_menu_on_read(db: Session, menu: models.Menu) -> None:
    if advance_menu_status(db, menu):
        db.commit()


def serve_menu(db: Session, user: models.AppUser, menu_id: int, request) -> models.Menu:
    """菜品上架 / 开餐：状态进入 SERVING，已支付订单转为待取餐（SRS 4.2）。"""
    lock_writes(db)
    menu = db.get(models.Menu, menu_id)
    if not menu:
        raise BizError(40401, "菜单不存在")
    ensure_canteen_scope(user, menu.canteen_id)
    if menu.status not in ("PREPARING", "SERVING"):
        raise BizError(40905, "菜单尚未进入备餐阶段，无法开餐", http_status=409)
    is_admin = "CANTEEN_ADMIN" in security.roles_from_mask(user.role_mask)
    if not is_admin and not any(item.stall_id==user.stall_id for item in menu.items):
        raise BizError(40303,"本菜单无所属档口",http_status=403)
    menu.status = "SERVING"
    for item in menu.items:
        if item.status == "OFF_SHELF" and (is_admin or item.stall_id==user.stall_id):
            item.status = "SELLING"
    orders = db.query(models.OrderMain).filter(
        models.OrderMain.menu_id == menu.id,
        models.OrderMain.status.in_(("PAID", "PREPARING")),
    )
    if not is_admin:
        orders = orders.filter(~models.OrderMain.items.any(
            (models.OrderItem.stall_id!=user.stall_id) | models.OrderItem.stall_id.is_(None)))
    orders.update({models.OrderMain.status: "READY", models.OrderMain.updated_at: now()},
             synchronize_session=False)
    audit(db, user, "MENU_SERVE", "menu", menu.id, {}, request)
    db.commit()
    db.refresh(menu)
    return menu


def update_menu_item_status(db: Session, user: models.AppUser, item_id: int, status: str, request) -> models.MenuItem:
    """售罄与停售：实时更新菜品可售状态，联动前台展示（FR-02-03）。"""
    item = db.get(models.MenuItem, item_id)
    if not item:
        raise BizError(40401, "菜单明细不存在")
    ensure_canteen_scope(user, item.menu.canteen_id)
    if "CANTEEN_ADMIN" not in security.roles_from_mask(user.role_mask) and item.stall_id != user.stall_id:
        raise BizError(40303, "只能更新本档口菜品状态", http_status=403)
    if status not in config.MENU_ITEMS_STATUS:
        raise BizError(40001, "菜品状态不合法")
    before = item.status
    item.status = status
    audit(db, user, "MENU_ITEM_STATUS", "menu_item", item.id,
          {"before": before, "after": status}, request)
    db.commit()
    db.refresh(item)
    return item


def create_dish(db: Session, user: models.AppUser, payload, request) -> models.Dish:
    dish = models.Dish(
        name=payload.name, category=payload.category, price=payload.price,
        image_url=payload.image_url or "", taste_tags=payload.taste_tags or [],
        status=payload.status or "ACTIVE",
    )
    db.add(dish)
    db.flush()
    db.add(models.DishNutrition(dish_id=dish.id, recipe_json=[], allergens=[]))
    audit(db, user, "DISH_CREATE", "dish", dish.id, {"name": dish.name}, request)
    db.commit()
    db.refresh(dish)
    return dish


def update_dish(db: Session, user: models.AppUser, dish_id: int, payload, request) -> models.Dish:
    dish = db.get(models.Dish, dish_id)
    if not dish:
        raise BizError(40401, "菜品不存在")
    before = {}
    after = {}
    if payload.price is not None and round(payload.price, 2) != round(dish.price, 2):
        before["price"] = dish.price
        after["price"] = payload.price
        dish.price = payload.price
    if payload.name is not None:
        dish.name = payload.name
    if payload.category is not None:
        dish.category = payload.category
    if payload.image_url is not None:
        dish.image_url = payload.image_url
    if payload.taste_tags is not None:
        dish.taste_tags = payload.taste_tags
    if payload.status is not None:
        before["status"] = dish.status
        after["status"] = payload.status
        dish.status = payload.status
    if before:
        audit(db, user, "DISH_UPDATE", "dish", dish.id,
              {"before": before, "after": after}, request)
    db.commit()
    db.refresh(dish)
    return dish
