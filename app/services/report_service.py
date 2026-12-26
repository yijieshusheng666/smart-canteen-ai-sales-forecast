from __future__ import annotations

from datetime import date, datetime, timedelta

from sqlalchemy import func
from sqlalchemy.orm import Session

from .. import config, models
from ..common import BizError, audit, now, slot_bounds

SALES_STATUSES = ("PAID", "PREPARING", "READY", "COMPLETED", "NO_SHOW")


def _sales_items(db: Session, canteen_id: int, d: date):
    return (
        db.query(models.OrderItem.dish_id, models.Dish.name,
                 func.sum(models.OrderItem.qty), func.sum(models.OrderItem.amount))
        .join(models.OrderMain, models.OrderMain.id == models.OrderItem.order_id)
        .join(models.Dish, models.Dish.id == models.OrderItem.dish_id)
        .filter(
            models.OrderMain.canteen_id == canteen_id,
            models.OrderMain.serve_date == d,
            models.OrderMain.status.in_(SALES_STATUSES),
        )
        .group_by(models.OrderItem.dish_id, models.Dish.name)
        .all()
    )


def _waste_map(db: Session, canteen_id: int, d: date) -> dict[int, dict]:
    rows = (
        db.query(models.MenuItem.dish_id, models.WasteRecord.leftover_qty,
                 models.WasteRecord.leftover_weight)
        .join(models.Menu, models.Menu.id == models.MenuItem.menu_id)
        .join(models.WasteRecord, models.WasteRecord.menu_item_id == models.MenuItem.id)
        .filter(models.Menu.canteen_id == canteen_id, models.Menu.serve_date == d)
        .all()
    )
    out: dict[int, dict] = {}
    for dish_id, qty, weight in rows:
        row = out.setdefault(dish_id, {"leftover_qty": 0, "leftover_weight": 0.0})
        row["leftover_qty"] += int(qty or 0)
        row["leftover_weight"] += float(weight or 0)
    return out


def _forecast_map(db: Session, canteen_id: int, d: date) -> dict[int, dict]:
    tasks = db.query(models.ForecastTask).filter(
        models.ForecastTask.canteen_id == canteen_id,
        models.ForecastTask.serve_date == d,
        models.ForecastTask.status == "SUCCESS",
    ).order_by(models.ForecastTask.id.asc()).all()
    out: dict[int, dict] = {}
    for task in {t.meal_type: t for t in tasks}.values():
        for r in task.results:
            prev = out.get(r.dish_id, {})
            out[r.dish_id] = {
                "pred_qty": prev.get("pred_qty", 0) + r.pred_qty,
                "final_qty": prev.get("final_qty", 0) + (r.adjusted_qty if r.adjusted_qty is not None else r.pred_qty),
                "model_version": task.model_version,
                "fallback": (task.model_version or "").startswith("rule-fallback"),
                "task_id": task.id,
            }
    return out


def _pickup_rows(db: Session, canteen_id: int, d: date):
    return (
        db.query(models.PickupRecord, models.OrderMain)
        .join(models.OrderMain, models.OrderMain.id == models.PickupRecord.order_id)
        .filter(
            models.OrderMain.canteen_id == canteen_id,
            models.OrderMain.serve_date == d,
            models.PickupRecord.verified_at.isnot(None),
        )
        .all()
    )


def _slot_ok(order: models.OrderMain, verified_at: datetime) -> bool:
    if not order.serve_date:
        return False
    start, end = slot_bounds(order.serve_date, order.pickup_slot)
    return start <= verified_at <= end


def daily_report(db: Session, canteen_id: int, d: date) -> dict:
    sales = _sales_items(db, canteen_id, d)
    waste = _waste_map(db, canteen_id, d)
    forecasts = _forecast_map(db, canteen_id, d)
    pickups = _pickup_rows(db, canteen_id, d)

    dish_rows = []
    seen_dish_ids: set[int] = set()
    total_sales_qty = total_amount = total_leftover = total_weight = 0
    forecast_pairs = []
    for dish_id, dish_name, qty, amount in sales:
        seen_dish_ids.add(dish_id)
        qty = int(qty or 0)
        amount = amount or 0
        w = waste.get(dish_id, {"leftover_qty": 0, "leftover_weight": 0.0})
        leftover = int(w["leftover_qty"])
        base = qty + leftover
        fc = forecasts.get(dish_id)
        deviation = None
        if fc:
            deviation = round(abs(qty - fc["final_qty"]) / qty, 4) if qty else None
            forecast_pairs.append((qty, fc["final_qty"]))
        total_sales_qty += qty
        total_amount += amount
        total_leftover += leftover
        total_weight += float(w["leftover_weight"])
        dish_rows.append({
            "dish_id": dish_id,
            "name": dish_name,
            "sold_qty": qty,
            "amount": round(amount, 2),
            "leftover_qty": leftover,
            "leftover_weight": round(float(w["leftover_weight"]), 3),
            "waste_rate": round(leftover / base, 4) if base else 0,
            "pred_qty": fc["final_qty"] if fc else None,
            "pred_raw": fc["pred_qty"] if fc else None,
            "deviation": deviation,
            "fallback": fc["fallback"] if fc else None,
        })
    # 只有剩餐、无销量的菜品也要进入明细，避免剩餐率被低估
    for dish_id, w in waste.items():
        if dish_id in seen_dish_ids:
            continue
        dish = db.get(models.Dish, dish_id)
        leftover = int(w["leftover_qty"])
        base = leftover
        total_leftover += leftover
        total_weight += float(w["leftover_weight"])
        fc = forecasts.get(dish_id)
        dish_rows.append({
            "dish_id": dish_id,
            "name": dish.name if dish else str(dish_id),
            "sold_qty": 0,
            "amount": 0.0,
            "leftover_qty": leftover,
            "leftover_weight": round(float(w["leftover_weight"]), 3),
            "waste_rate": 1.0 if base else 0,
            "pred_qty": fc["final_qty"] if fc else None,
            "pred_raw": fc["pred_qty"] if fc else None,
            "deviation": None,
            "fallback": fc["fallback"] if fc else None,
        })
    dish_rows.sort(key=lambda r: r["sold_qty"], reverse=True)

    # 餐次
    meal_rows = (
        db.query(models.OrderMain.meal_type, func.count(models.OrderMain.id), func.sum(models.OrderMain.amount))
        .filter(
            models.OrderMain.canteen_id == canteen_id,
            models.OrderMain.serve_date == d,
            models.OrderMain.status.in_(SALES_STATUSES),
        )
        .group_by(models.OrderMain.meal_type)
        .all()
    )
    meals = [{
        "meal_type": m, "meal_label": config.MEAL_LABELS.get(m, m),
        "orders": int(c or 0), "amount": round(a or 0, 2),
    } for m, c, a in meal_rows]

    # 档口出餐效率与准时取餐率
    stall_map: dict[int, dict] = {}
    if pickups:
        order_ids = [o.id for _, o in pickups]
        rows = (
            db.query(models.OrderItem.order_id, models.OrderItem.stall_id, models.Stall.name,
                     func.sum(models.OrderItem.qty))
            .join(models.Stall, models.Stall.id == models.OrderItem.stall_id)
            .filter(models.OrderItem.order_id.in_(order_ids))
            .group_by(models.OrderItem.order_id, models.OrderItem.stall_id, models.Stall.name)
            .all()
        )
        pickup_by_order = {o.id: rec for rec, o in pickups}
        stall_order_map: dict[tuple[int, int], int] = {}
        stall_names: dict[int, str] = {}
        for order_id, stall_id, stall_name, qty in rows:
            stall_names[stall_id] = stall_name
            stall_order_map[(order_id, stall_id)] = stall_order_map.get((order_id, stall_id), 0) + int(qty or 0)
        for (order_id, stall_id), qty in stall_order_map.items():
            rec = pickup_by_order.get(order_id)
            order = next((o for _, o in pickups if o.id == order_id), None)
            if not rec or not order:
                continue
            row = stall_map.setdefault(stall_id, {
                "stall_id": stall_id, "name": stall_names.get(stall_id, ""),
                "pickup_orders": 0, "pickup_qty": 0, "on_time": 0, "wait_minutes": [],
            })
            row["pickup_orders"] += 1
            row["pickup_qty"] += qty
            if _slot_ok(order, rec.verified_at):
                row["on_time"] += 1
            start, _ = slot_bounds(order.serve_date, order.pickup_slot)
            row["wait_minutes"].append(max(0.0, (rec.verified_at - start).total_seconds() / 60))
    stalls = []
    for row in stall_map.values():
        waits = row.pop("wait_minutes")
        row["on_time_rate"] = round(row["on_time"] / row["pickup_orders"], 4) if row["pickup_orders"] else 0
        row["avg_wait_minutes"] = round(sum(waits) / len(waits), 1) if waits else 0
        stalls.append(row)

    # 时段客流
    slot_rows = (
        db.query(models.OrderMain.pickup_slot, func.count(models.OrderMain.id), func.sum(models.OrderMain.amount))
        .filter(
            models.OrderMain.canteen_id == canteen_id,
            models.OrderMain.serve_date == d,
            models.OrderMain.status.in_(SALES_STATUSES),
        )
        .group_by(models.OrderMain.pickup_slot)
        .all()
    )
    slots = [{
        "slot": s, "orders": int(c or 0), "amount": round(a or 0, 2),
    } for s, c, a in slot_rows]

    # 用户复购与流失
    active_user_ids = {o.user_id for _, o in pickups}
    active_user_ids |= {r[0] for r in db.query(models.OrderMain.user_id).filter(
        models.OrderMain.canteen_id == canteen_id,
        models.OrderMain.serve_date == d,
        models.OrderMain.status.in_(SALES_STATUSES),
    ).all()}
    repeat_users = 0
    new_users = 0
    for uid in active_user_ids:
        prior = db.query(models.OrderMain.id).filter(
            models.OrderMain.user_id == uid,
            models.OrderMain.serve_date < d,
            models.OrderMain.status.in_(SALES_STATUSES),
        ).first()
        if prior:
            repeat_users += 1
        else:
            new_users += 1
    prior_week_users = {r[0] for r in db.query(models.OrderMain.user_id).filter(
        models.OrderMain.serve_date >= d - timedelta(days=7),
        models.OrderMain.serve_date < d,
        models.OrderMain.status.in_(SALES_STATUSES),
        models.OrderMain.canteen_id == canteen_id,
    ).all()}
    churn = len(prior_week_users - active_user_ids)

    # 近七日趋势
    trend = []
    for offset in range(6, -1, -1):
        day = d - timedelta(days=offset)
        row = db.query(func.coalesce(func.sum(models.OrderMain.amount), 0),
                       func.count(models.OrderMain.id)).filter(
            models.OrderMain.canteen_id == canteen_id,
            models.OrderMain.serve_date == day,
            models.OrderMain.status.in_(SALES_STATUSES),
        ).first()
        qty_row = db.query(func.coalesce(func.sum(models.OrderItem.qty), 0)).join(
            models.OrderMain, models.OrderMain.id == models.OrderItem.order_id
        ).filter(
            models.OrderMain.canteen_id == canteen_id,
            models.OrderMain.serve_date == day,
            models.OrderMain.status.in_(SALES_STATUSES),
        ).scalar()
        trend.append({
            "date": day.isoformat(),
            "amount": round(row[0] or 0, 2),
            "orders": int(row[1] or 0),
            "qty": int(qty_row or 0),
        })

    forecast_wmape = None
    if forecast_pairs:
        denom = sum(a for a, _ in forecast_pairs)
        forecast_wmape = round(sum(abs(a - p) for a, p in forecast_pairs) / denom, 4) if denom else None
    data_complete = d < date.today() or now().hour >= 20
    if not data_complete:
        # 当日营业尚未结束，销量不完整，预测偏差暂不作为结论指标
        forecast_wmape = None

    on_time_count = sum(1 for rec, o in pickups if _slot_ok(o, rec.verified_at))
    waste_alerts = [r for r in dish_rows if r["waste_rate"] > config.WASTE_ALERT_RATIO and r["leftover_qty"] > 0]

    oi, o, mi, w = models.OrderItem, models.OrderMain, models.MenuItem, models.WasteRecord
    revenue = db.query(oi.stall_id, models.Stall.name, func.sum(oi.amount), func.sum(oi.qty),
        func.count(o.id.distinct())).select_from(oi).join(o,o.id==oi.order_id).join(
        models.Stall,models.Stall.id==oi.stall_id).filter(o.canteen_id==canteen_id, o.serve_date==d,
        o.status.in_(SALES_STATUSES)).group_by(oi.stall_id,models.Stall.name).order_by(oi.stall_id)
    leftovers = dict(db.query(mi.stall_id,func.sum(w.leftover_qty)).select_from(mi).join(
        w,w.menu_item_id==mi.id).join(models.Menu,models.Menu.id==mi.menu_id).filter(
        models.Menu.canteen_id==canteen_id,models.Menu.serve_date==d).group_by(mi.stall_id).all())
    by_stall = []
    for sid, name, amount, qty, count in revenue:
        remains = leftovers.get(sid)
        by_stall.append({"name":name, "amount":amount, "qty":qty,
            "pickup_rate":stall_map.get(sid,{}).get("pickup_orders",0)/count if count else None,
            "waste_rate":remains/(remains+qty) if remains is not None and qty else None})
    return {
        "stall_sales": by_stall,
        "date": d.isoformat(),
        "canteen_id": canteen_id,
        "summary": {
            "sales_qty": total_sales_qty,
            "sales_amount": round(total_amount, 2),
            "leftover_qty": total_leftover,
            "leftover_weight": round(total_weight, 3),
            "waste_rate": round(total_leftover / (total_sales_qty + total_leftover), 4)
            if (total_sales_qty + total_leftover) else 0,
            "forecast_wmape": forecast_wmape,
            "data_complete": data_complete,
            "pickup_count": len(pickups),
            "on_time_pickup_rate": round(on_time_count / len(pickups), 4) if pickups else None,
            "orders": sum(m["orders"] for m in meals),
        },
        "daily_trend": trend,
        "meals": meals,
        "dish_ranking": dish_rows,
        "stalls": stalls,
        "slots": slots,
        "users": {
            "active_users": len(active_user_ids),
            "repeat_users": repeat_users,
            "new_users": new_users,
            "churn_users_7d": churn,
        },
        "waste_alerts": waste_alerts,
    }


def export_daily_csv(db: Session, user: models.AppUser, canteen_id: int, d: date, request) -> tuple[str, str]:
    report = daily_report(db, canteen_id, d)
    rows = report["dish_ranking"]
    if len(rows) > config.REPORT_EXPORT_LIMIT:
        raise BizError(42226, f"单次导出上限 {config.REPORT_EXPORT_LIMIT} 条")
    lines = ["日期,食堂,菜品,销量,销售额,剩余份数,剩餐重量kg,剩餐率,预测建议,预测偏差"]
    for r in rows:
        lines.append(",".join([
            report["date"], str(canteen_id), r["name"], str(r["sold_qty"]),
            f"{r['amount']:.2f}", str(r["leftover_qty"]), f"{r['leftover_weight']:.3f}",
            f"{r['waste_rate']:.4f}", str(r["pred_qty"] if r["pred_qty"] is not None else ""),
            f"{r['deviation']:.4f}" if r["deviation"] is not None else "",
        ]))
    audit(db, user, "EXPORT_REPORT", "report", f"{d.isoformat()}:{canteen_id}",
          {"rows": len(rows), "confirmed": True}, request)
    db.commit()
    csv_text = "﻿" + "\n".join(lines)
    filename = f"daily_report_{canteen_id}_{d.isoformat()}.csv"
    return csv_text, filename
