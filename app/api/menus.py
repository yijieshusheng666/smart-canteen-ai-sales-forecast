from __future__ import annotations

from datetime import date

from fastapi import APIRouter, Depends, Query, Request
from sqlalchemy.orm import Session

from .. import config, models, security
from ..common import BizError, ok, rules_for
from ..database import get_db
from ..deps import ensure_canteen_scope, get_current_user, require_perm
from ..schemas import (DishCreateIn, DishUpdateIn, MenuItemStatusIn, MenuPublishIn,
                       NutritionIn)
from ..services import menu_service, nutrition_service, prep_service
from ..services.serializers import (dish_dict, estimated_wait, menu_dict, menu_item_dict,
                                    menu_slots, nutrition_dict)

router = APIRouter(prefix="/api", tags=["菜单与菜品"])


@router.get("/canteens")
def list_canteens(user: models.AppUser = Depends(get_current_user), db: Session = Depends(get_db)):
    rows = db.query(models.Canteen).filter_by(status="ACTIVE").all()
    data = []
    for c in rows:
        data.append({
            "id": c.id, "name": c.name, "campus_id": c.campus_id,
            "open_hours": c.open_hours or {}, "rules": rules_for(c),
            "stalls": [{"id": s.id, "name": s.name, "capacity_per_hour": s.capacity_per_hour}
                       for s in c.stalls if s.status == "ACTIVE"],
        })
    return ok({"canteens": data})


@router.get("/stalls")
def list_stalls(canteen_id: int | None = None,
                user: models.AppUser = Depends(get_current_user),
                db: Session = Depends(get_db)):
    q = db.query(models.Stall).filter_by(status="ACTIVE")
    if canteen_id:
        q = q.filter_by(canteen_id=canteen_id)
    return ok({"stalls": [{"id": s.id, "canteen_id": s.canteen_id, "name": s.name,
                           "capacity_per_hour": s.capacity_per_hour} for s in q.all()]})


@router.get("/menus/today")
def menus_today(canteen_id: int = Query(...), meal_type: str | None = None,
                serve_date: date | None = None,
                slot: str | None = None,
                user: models.AppUser = Depends(require_perm("menu_browse_order")),
                db: Session = Depends(get_db)):
    roles = set(security.roles_from_mask(user.role_mask))
    if roles & {"PREP", "CANTEEN_ADMIN", "STOREKEEPER"} and "DINER" not in roles:
        ensure_canteen_scope(user, canteen_id)
    d = serve_date or date.today()
    q = db.query(models.Menu).filter_by(canteen_id=canteen_id, serve_date=d)
    if meal_type:
        if meal_type not in config.MEAL_TYPES:
            raise BizError(40001, "餐次不合法")
        q = q.filter_by(meal_type=meal_type)
    menus = q.order_by(models.Menu.meal_type).all()
    for m in menus:
        menu_service.advance_menu_status(db, m)
    db.commit()

    out = []
    for menu in menus:
        slots = menu_slots(db, menu)
        active_slot = slot if slot in [s["value"] for s in slots] else (
            next((s["value"] for s in slots if s["enabled"]), slots[0]["value"] if slots else ""))
        stalls_out = []
        for stall in db.query(models.Stall).filter_by(canteen_id=menu.canteen_id, status="ACTIVE").all():
            if "PREP" in roles and not roles & {"DINER","CANTEEN_ADMIN","STOREKEEPER"} and user.stall_id != stall.id:
                continue
            items = [i for i in menu.items if i.stall_id == stall.id]
            if not items:
                continue
            item_rows = []
            for item in items:
                row = menu_item_dict(item)
                row["estimated_wait_minutes"] = estimated_wait(db, menu, active_slot, stall)
                item_rows.append(row)
            stalls_out.append({
                "id": stall.id, "name": stall.name,
                "capacity_per_hour": stall.capacity_per_hour,
                "items": item_rows,
            })
        out.append({
            "menu": {**menu_dict(menu), **rules_for(db.get(models.Canteen, canteen_id))},
            "slots": slots,
            "active_slot": active_slot,
            "stalls": stalls_out,
        })
    return ok({"date": d.isoformat(), "canteen_id": canteen_id, "menus": out})


@router.get("/menus")
def list_menus(canteen_id: int | None = None,
               serve_date: date | None = None,
               user: models.AppUser = Depends(get_current_user),
               db: Session = Depends(get_db)):
    q = db.query(models.Menu)
    roles = security.roles_from_mask(user.role_mask)
    if set(roles) & {"PREP", "CANTEEN_ADMIN", "STOREKEEPER"} and "DINER" not in roles:
        ensure_canteen_scope(user, canteen_id or user.canteen_id)
        q = q.filter_by(canteen_id=user.canteen_id)
    if canteen_id:
        q = q.filter_by(canteen_id=canteen_id)
    if serve_date:
        q = q.filter_by(serve_date=serve_date)
    menus = q.order_by(models.Menu.serve_date.desc(), models.Menu.id.desc()).limit(100).all()
    for m in menus:
        menu_service.advance_menu_status(db, m)
    db.commit()
    return ok({"menus": [{**menu_dict(m), "items": [
        {"name": i.dish.name, "dish_id": i.dish_id, "stall_id": i.stall_id,
         "price": i.promo_price or i.dish.price, "planned_qty": i.planned_qty}
        for i in m.items if "PREP" not in roles or set(roles) & {"DINER","CANTEEN_ADMIN","STOREKEEPER"} or i.stall_id == user.stall_id]} for m in menus]})


@router.post("/menus")
def publish_menu(payload: MenuPublishIn, request: Request,
                 user: models.AppUser = Depends(require_perm("menu_price", write=True)),
                 db: Session = Depends(get_db)):
    menu = menu_service.publish_menu(db, user, payload, request)
    return ok({"menu": menu_dict(menu)})


@router.post("/menus/{menu_id}/serve")
def serve_menu(menu_id: int, request: Request,
               user: models.AppUser = Depends(get_current_user),
               db: Session = Depends(get_db)):
    if not (security.has_perm(user.role_mask, "prep_plan", write=True) or "PREP" in security.roles_from_mask(user.role_mask)):
        raise BizError(40301, "无权限执行该操作", http_status=403)
    menu = menu_service.serve_menu(db, user, menu_id, request)
    return ok({"menu": menu_dict(menu)})


@router.patch("/menu-items/{item_id}/status")
def update_item_status(item_id: int, payload: MenuItemStatusIn, request: Request,
                       user: models.AppUser = Depends(get_current_user),
                       db: Session = Depends(get_db)):
    if not (security.has_perm(user.role_mask, "menu_price", write=True)
            or "PREP" in security.roles_from_mask(user.role_mask)):
        raise BizError(40301, "无权限执行该操作", http_status=403)
    item = menu_service.update_menu_item_status(db, user, item_id, payload.status, request)
    return ok({"item": menu_item_dict(item)})


@router.get("/dishes")
def list_dishes(include_inactive: bool = False,
                user: models.AppUser = Depends(require_perm("menu_browse_order")),
                db: Session = Depends(get_db)):
    q = db.query(models.Dish)
    if not include_inactive:
        q = q.filter_by(status="ACTIVE")
    return ok({"dishes": [dish_dict(d) for d in q.order_by(models.Dish.id).all()]})


@router.get("/dishes/{dish_id}")
def get_dish(dish_id: int,
             user: models.AppUser = Depends(require_perm("menu_browse_order")),
             db: Session = Depends(get_db)):
    dish = db.get(models.Dish, dish_id)
    if not dish:
        raise BizError(40401, "菜品不存在")
    return ok({"dish": dish_dict(dish)})


@router.post("/dishes")
def create_dish(payload: DishCreateIn, request: Request,
                user: models.AppUser = Depends(require_perm("menu_price", write=True)),
                db: Session = Depends(get_db)):
    dish = menu_service.create_dish(db, user, payload, request)
    return ok({"dish": dish_dict(dish)})


@router.patch("/dishes/{dish_id}")
def update_dish(dish_id: int, payload: DishUpdateIn, request: Request,
                user: models.AppUser = Depends(require_perm("menu_price", write=True)),
                db: Session = Depends(get_db)):
    dish = menu_service.update_dish(db, user, dish_id, payload, request)
    return ok({"dish": dish_dict(dish)})


@router.get("/dishes/{dish_id}/nutrition")
def get_nutrition(dish_id: int,
                  user: models.AppUser = Depends(require_perm("nutrition_label")),
                  db: Session = Depends(get_db)):
    dish = db.get(models.Dish, dish_id)
    if not dish:
        raise BizError(40401, "菜品不存在")
    n = dish.nutrition
    return ok({
        "dish_id": dish.id,
        "dish_name": dish.name,
        "nutrition": nutrition_dict(n),
        "recipe_covered": bool(n and n.recipe_json),
        "allergen_covered": bool(n and (n.allergens or not n.recipe_json)),
        "recipe": (n.recipe_json if n else []) or [],
    })


@router.put("/dishes/{dish_id}/nutrition")
def update_nutrition(dish_id: int, payload: NutritionIn, request: Request,
                     user: models.AppUser = Depends(require_perm("nutrition_label", write=True)),
                     db: Session = Depends(get_db)):
    data = nutrition_service.update_nutrition(
        db, user, dish_id, [r.model_dump() for r in payload.recipe], request
    )
    return ok(data)


@router.get("/materials")
def list_materials(user: models.AppUser = Depends(get_current_user),
                   db: Session = Depends(get_db)):
    if not (security.has_perm(user.role_mask, "nutrition_label")
            or security.has_perm(user.role_mask, "inventory_purchase")):
        raise BizError(40301, "无权限执行该操作", http_status=403)
    suppliers = prep_service.supplier_names(db, user.canteen_id) if user.canteen_id else {}
    rows = db.query(models.Material).order_by(models.Material.id).all()
    return ok({"materials": [{
        "id": m.id, "name": m.name, "unit": m.unit, "category": m.category,
        "supplier": suppliers.get(m.id, ""), "safety_stock": m.safety_stock,
        "allergens": m.allergens or [],
        "per_100g": {"calories": m.calories_100, "protein": m.protein_100,
                     "fat": m.fat_100, "carb": m.carb_100, "sodium": m.sodium_100},
    } for m in rows]})
