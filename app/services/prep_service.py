from __future__ import annotations

from datetime import date, timedelta

from sqlalchemy import func
from sqlalchemy.orm import Session

from .. import config, models
from ..common import BizError, audit, now
from ..database import lock_writes
from decimal import Decimal
from ..money import round_money
from ..deps import ensure_canteen_scope


def _latest_forecast(db: Session, menu: models.Menu) -> models.ForecastTask | None:
    return (
        db.query(models.ForecastTask)
        .filter_by(canteen_id=menu.canteen_id, serve_date=menu.serve_date, meal_type=menu.meal_type)
        .filter(models.ForecastTask.status == "SUCCESS")
        .order_by(models.ForecastTask.id.desc())
        .first()
    )


def _recipe(db: Session, dish_id: int) -> list[dict]:
    nutrition = db.query(models.DishNutrition).filter_by(dish_id=dish_id).first()
    return (nutrition.recipe_json or []) if nutrition else []


def _material_requirements(db: Session, plans: list[models.PrepPlan], confirmed_only: bool) -> list[dict]:
    cid = db.get(models.Menu, plans[0].menu_id).canteen_id if plans else None
    agg: dict[int, float] = {}
    lacking: list[str] = []
    for plan in plans:
        qty = plan.confirmed_qty if (confirmed_only and plan.confirmed_qty is not None) else plan.plan_qty
        if not qty:
            continue
        recipe = _recipe(db, plan.dish_id)
        if not recipe:
            lacking.append(plan.dish.name if plan.dish else str(plan.dish_id))
            continue
        for r in recipe:
            mid = int(r.get("material_id", 0))
            per = float(r.get("qty_per_serving", 0) or 0)
            if mid:
                agg[mid] = agg.get(mid, 0.0) + per * qty
    rows = []
    for mid, qty in sorted(agg.items()):
        material = db.get(models.Material, mid)
        if not material:
            continue
        stock = db.query(func.coalesce(func.sum(models.InventoryBatch.qty), 0)).filter(
            models.InventoryBatch.canteen_id == cid, models.InventoryBatch.material_id == mid
        ).scalar() or 0
        rows.append({
            "material_id": mid,
            "name": material.name,
            "unit": material.unit,
            "required_qty": round(qty, 3),
            "stock": round(float(stock), 3),
            "shortage": round(max(0.0, qty - float(stock)), 3),
        })
    return rows, sorted(set(lacking))


def generate_prep_plans(db: Session, user: models.AppUser, menu_id: int, confirm: bool, request) -> dict:
    menu = db.get(models.Menu, menu_id)
    if not menu:
        raise BizError(40401, "菜单不存在")
    ensure_canteen_scope(user, menu.canteen_id)
    if menu.status in ("SETTLED","REVIEWED"):
        raise BizError(42223,"菜单已结算，不可修改备餐计划")
    if menu.status == "MENU_PUBLISHED":
        raise BizError(42222, "菜单尚未开放预订，无法生成备餐计划")
    if confirm and menu.status == "SERVING":
        raise BizError(42223, "菜单已开餐，不可重复确认备餐计划")

    task = _latest_forecast(db, menu)
    if not task:
        raise BizError(42224, "尚未生成预测结果，无法生成备餐计划")
    result_map = {(r.stall_id, r.dish_id): r for r in task.results}

    plans: list[models.PrepPlan] = []
    existing = {p.id: p for p in db.query(models.PrepPlan).filter_by(menu_id=menu.id).all()}
    existing_by_key = {(p.stall_id, p.dish_id): p for p in existing.values()}
    for item in menu.items:
        result = result_map.get((item.stall_id, item.dish_id))
        if not result:
            continue
        final_qty = result.adjusted_qty if result.adjusted_qty is not None else result.pred_qty
        plan = existing_by_key.get((item.stall_id, item.dish_id))
        if not plan:
            plan = models.PrepPlan(menu_id=menu.id, stall_id=item.stall_id, dish_id=item.dish_id)
            db.add(plan)
            existing_by_key[(item.stall_id, item.dish_id)] = plan
        plan.plan_qty = int(final_qty)
        if confirm:
            plan.confirmed_qty = int(final_qty)
            plan.confirmed_by = user.id
            plan.confirmed_at = now()
        plans.append(plan)
    db.flush()

    if confirm:
        if menu.status in ("CUTOFF", "FORECASTING", "ORDERING"):
            menu.status = "PREPARING"
        db.query(models.OrderMain).filter(
            models.OrderMain.menu_id == menu.id,
            models.OrderMain.status == "PAID",
        ).update({models.OrderMain.status: "PREPARING", models.OrderMain.updated_at: now()},
                 synchronize_session=False)
        audit(db, user, "PREP_CONFIRM", "menu", menu.id,
              {"plans": len(plans), "forecast_task": task.id}, request)
    else:
        audit(db, user, "PREP_DRAFT", "menu", menu.id, {"plans": len(plans)}, request)

    db.flush()
    requirements, lacking = _material_requirements(db, plans, confirmed_only=confirm)
    return {
        "menu_id": menu.id,
        "status": menu.status,
        "confirmed": confirm,
        "plan_count": len(plans),
        "plans": plans,
        "material_requirements": requirements,
        "dishes_without_recipe": lacking,
    }


def list_prep_plans(db: Session, menu_id: int, stall_id: int | None = None) -> list[models.PrepPlan]:
    q = db.query(models.PrepPlan).filter_by(menu_id=menu_id)
    if stall_id:
        q = q.filter(models.PrepPlan.stall_id == stall_id)
    return q.order_by(models.PrepPlan.stall_id, models.PrepPlan.dish_id).all()


# ---------------------------------------------------------------------------
# 库存
# ---------------------------------------------------------------------------
def material_stock_map(db: Session, canteen_id: int) -> dict[int, float]:
    rows = db.query(models.InventoryBatch.material_id,
                    func.coalesce(func.sum(models.InventoryBatch.qty), 0)).filter_by(canteen_id=canteen_id).group_by(
        models.InventoryBatch.material_id).all()
    return {int(r[0]): float(r[1] or 0) for r in rows}


def supplier_names(db, canteen_id):
    names = {}
    for s in db.query(models.Supplier).filter_by(canteen_id=canteen_id, active=True):
        for material in s.materials:
            names.setdefault(material.id, []).append(s.name)
    return {key: "、".join(values) for key, values in names.items()}


def inventory_alerts(db: Session, canteen_id: int) -> list[dict]:
    stock_map = material_stock_map(db, canteen_id)
    suppliers = supplier_names(db, canteen_id)
    materials = db.query(models.Material).all()
    rows = []
    for m in materials:
        stock = stock_map.get(m.id, 0)
        if stock < (m.safety_stock or 0):
            rows.append({
                "material_id": m.id,
                "name": m.name,
                "unit": m.unit,
                "stock": round(stock, 3),
                "safety_stock": round(m.safety_stock or 0, 3),
                "gap": round((m.safety_stock or 0) - stock, 3),
                "category": m.category,
                "supplier": suppliers.get(m.id, ""),
                "message": f"{m.name} 库存低于安全库存，请及时补货",
            })
    return rows


def outbound_for_menu(db: Session, user: models.AppUser, menu_id: int, request) -> dict:
    menu = db.get(models.Menu, menu_id)
    if not menu:
        raise BizError(40401, "菜单不存在")
    ensure_canteen_scope(user, menu.canteen_id)
    plans = db.query(models.PrepPlan).filter(
        models.PrepPlan.menu_id == menu.id,
        models.PrepPlan.confirmed_qty.isnot(None),
    ).all()
    if not plans:
        raise BizError(42225, "备餐计划尚未确认，无法领料出库")
    already = db.query(models.AuditLog).filter_by(
        action="INVENTORY_OUTBOUND", target_type="menu", target_id=str(menu.id)
    ).first()
    if already:
        raise BizError(40906, "该备餐单已领料出库，请勿重复操作", http_status=409)

    requirements, lacking = _material_requirements(db, plans, confirmed_only=True)
    details, shortages = [], []
    for req in requirements:
        need = req["required_qty"]
        batches = db.query(models.InventoryBatch).filter(
            models.InventoryBatch.canteen_id == menu.canteen_id,
            models.InventoryBatch.material_id == req["material_id"],
            models.InventoryBatch.qty > 0,
        ).order_by(models.InventoryBatch.inbound_at.asc(), models.InventoryBatch.id.asc()).all()
        deducted = 0.0
        for batch in batches:
            if need <= 0:
                break
            take = min(batch.qty, need)
            batch.qty = round(batch.qty - take, 6)
            need = round(need - take, 6)
            deducted += take
        if need > 0:
            shortages.append({"material_id": req["material_id"], "name": req["name"],
                              "unit": req["unit"], "shortage": round(need, 3)})
        details.append({
            "material_id": req["material_id"], "name": req["name"], "unit": req["unit"],
            "required_qty": req["required_qty"], "deducted": round(deducted, 3),
        })

    audit(db, user, "INVENTORY_OUTBOUND", "menu", menu.id, {
        "requirements": len(requirements), "shortages": shortages, "dishes_without_recipe": lacking,
    }, request)
    db.flush()
    alerts = inventory_alerts(db, menu.canteen_id)
    return {
        "menu_id": menu.id,
        "deducted": details,
        "shortages": shortages,
        "alerts": alerts,
        "dishes_without_recipe": lacking,
    }


def _future_forecast_demand(db: Session, canteen_id: int, days: int = 3) -> tuple[dict[int, float], list[str]]:
    """未来 N 日预测需求（按菜单配方展开到原料）。"""
    start = date.today()
    end = start + timedelta(days=days-1)
    tasks = db.query(models.ForecastTask).filter(
        models.ForecastTask.canteen_id == canteen_id,
        models.ForecastTask.serve_date >= start,
        models.ForecastTask.serve_date <= end,
        models.ForecastTask.status == "SUCCESS",
    ).order_by(models.ForecastTask.serve_date.asc(), models.ForecastTask.id.asc()).all()
    latest_by_day: dict[tuple[date, str], models.ForecastTask] = {}
    for t in tasks:
        latest_by_day[(t.serve_date, t.meal_type)] = t
    demand: dict[int, float] = {}
    used_days: list[str] = []
    for (serve_date, meal_type), task in latest_by_day.items():
        used_days.append(f"{serve_date.isoformat()} {meal_type}")
        for r in task.results:
            qty = r.adjusted_qty if r.adjusted_qty is not None else r.pred_qty
            for rec in _recipe(db, r.dish_id):
                mid = int(rec.get("material_id", 0))
                if mid:
                    demand[mid] = demand.get(mid, 0.0) + float(rec.get("qty_per_serving", 0) or 0) * qty
    return demand, used_days


def build_purchase_suggestions(db: Session, canteen_id: int) -> list[models.PurchaseSuggestion]:
    lock_writes(db)
    stock_map = material_stock_map(db, canteen_id)
    suppliers = supplier_names(db, canteen_id)
    demand, used_days = _future_forecast_demand(db, canteen_id, config.PURCHASE_FORECAST_DAYS)
    materials = db.query(models.Material).all()
    in_transit_rows = db.query(
        models.PurchaseSuggestion.material_id,
        func.coalesce(func.sum(models.PurchaseSuggestion.suggest_qty), 0),
    ).filter(models.PurchaseSuggestion.canteen_id == canteen_id, models.PurchaseSuggestion.status == "SUBMITTED").group_by(
        models.PurchaseSuggestion.material_id).all()
    in_transit = {int(r[0]): float(r[1] or 0) for r in in_transit_rows}

    existing = {s.material_id: s for s in db.query(models.PurchaseSuggestion).filter_by(canteen_id=canteen_id, status="PENDING").all()}
    prices = {}
    last = db.query(models.PurchaseSuggestion.material_id, func.max(models.PurchaseSuggestion.id)).filter_by(
        canteen_id=canteen_id, status="SUBMITTED").group_by(models.PurchaseSuggestion.material_id)
    for submitted in db.query(models.PurchaseSuggestion).filter(
            models.PurchaseSuggestion.id.in_([idx for _,idx in last])):
        prices[submitted.material_id] = (submitted.basis_json or {}).get("unit_price")
    suggestions: list[models.PurchaseSuggestion] = []
    for m in materials:
        stock = stock_map.get(m.id, 0)
        need = demand.get(m.id, 0.0)
        transit = in_transit.get(m.id, 0.0)
        suggest = max(0.0, need + (m.safety_stock or 0) - stock - transit)
        basis = {
            "current_stock": round(stock, 3),
            "forecast_demand": round(need, 3),
            "in_transit": round(transit, 3),
            "safety_stock": round(m.safety_stock or 0, 3),
            "forecast_days": used_days,
            "supplier": suppliers.get(m.id, ""),
            "unit_price":prices.get(m.id),
            "category": m.category,
        }
        row = existing.get(m.id)
        if not row:
            row = models.PurchaseSuggestion(canteen_id=canteen_id, material_id=m.id, suggest_qty=round(suggest, 3), basis_json=basis)
            db.add(row)
        else:
            row.suggest_qty = round(suggest, 3)
            row.basis_json = basis
        suggestions.append(row)
    db.commit()
    return suggestions


def submit_purchase_suggestion(db: Session, user: models.AppUser, suggestion_id: int, qty: float, request, unit_price=None) -> models.PurchaseSuggestion:
    lock_writes(db)
    row = db.get(models.PurchaseSuggestion, suggestion_id)
    if not row:
        raise BizError(40401, "采购建议不存在")
    ensure_canteen_scope(user, row.canteen_id)
    if qty < 0:
        raise BizError(40001, "采购数量不能为负数")
    if row.status != "PENDING":
        raise BizError(40906, "该申请已提交", http_status=409)
    before = row.suggest_qty
    row.suggest_qty = round(qty, 3)
    row.basis_json = {**(row.basis_json or {}), "unit_price":str(unit_price) if unit_price else None,
        "estimated_amount":str(round_money(Decimal(str(row.suggest_qty))*unit_price)) if unit_price else None}
    row.status = "SUBMITTED"
    audit(db, user, "PURCHASE_SUBMIT", "purchase_suggestion", row.id,
          {"before": before, "after": row.suggest_qty, "material_id": row.material_id}, request)
    db.flush()
    return row


# ---------------------------------------------------------------------------
# 剩餐
# ---------------------------------------------------------------------------
def record_waste(db: Session, user: models.AppUser, menu_item_id: int, leftover_qty: int,
                 leftover_weight: float, request) -> dict:
    item = db.get(models.MenuItem, menu_item_id)
    if not item:
        raise BizError(40401, "菜单明细不存在")
    ensure_canteen_scope(user, item.menu.canteen_id)
    if user.stall_id and user.stall_id != item.stall_id:
        raise BizError(40303, "超出本档口数据范围", http_status=403)
    if leftover_qty < 0 or leftover_weight < 0:
        raise BizError(40001, "剩余份数与重量不能为负数")
    if leftover_qty > (item.planned_qty or 0):
        raise BizError(40001, "剩余份数不能大于计划份数")
    row = db.query(models.WasteRecord).filter_by(menu_item_id=menu_item_id).first()
    before = None
    if row:
        before = {"leftover_qty": row.leftover_qty, "leftover_weight": row.leftover_weight}
        row.leftover_qty = leftover_qty
        row.leftover_weight = leftover_weight
        row.recorded_by = user.id
    else:
        row = models.WasteRecord(
            menu_item_id=menu_item_id, leftover_qty=leftover_qty,
            leftover_weight=leftover_weight, recorded_by=user.id,
        )
        db.add(row)
    audit(db, user, "WASTE_RECORD", "menu_item", menu_item_id, {
        "before": before, "after": {"leftover_qty": leftover_qty, "leftover_weight": leftover_weight},
    }, request)

    # 单菜品剩餐率连续三日超过 30% 提醒（SRS 表 4-2）
    recent_dates = []
    alerts = []
    for offset in range(3):
        d = (item.menu.serve_date if item.menu else date.today()) - timedelta(days=offset)
        recent_dates.append(d)
    ratios = []
    for d in recent_dates:
        rows = db.query(models.WasteRecord).join(
            models.MenuItem, models.MenuItem.id == models.WasteRecord.menu_item_id
        ).join(models.Menu, models.Menu.id == models.MenuItem.menu_id).filter(
            models.Menu.serve_date == d,
            models.MenuItem.dish_id == item.dish_id,
        ).all()
        for r in rows:
            mi = db.get(models.MenuItem, r.menu_item_id)
            base = (mi.sold_qty or 0) + (r.leftover_qty or 0)
            ratios.append((r.leftover_qty or 0) / base if base else 0)
    if len(ratios) >= 3 and all(x > config.WASTE_ALERT_RATIO for x in ratios[:3]):
        alerts.append({
            "dish_id": item.dish_id,
            "message": f"菜品「{item.dish.name}」连续三日剩餐率超过 30%，建议调整排期或下架",
        })
    db.commit()
    return {"waste_record_id": row.id, "alerts": alerts}
