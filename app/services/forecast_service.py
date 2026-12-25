"""销量预测模块。

流程与 SRS 3.2 对齐：特征构建 -> 模型推理 -> 结果修正。
- 特征四类：历史、日历、环境、供给；按日快照写入 feature_daily，保证可复现。
- 模型：梯度提升回归树（scikit-learn HistGradientBoostingRegressor），
  历史不足四周的菜品使用「同品类均值 + 价格弹性」冷启动。
- 输出：点估计 + 80% 置信区间；上限/下限即乐观/保守备餐量。
- 兜底：模型服务不可用时回退「近四周同星期均值」，model_version 以 rule-fallback 标识。
"""
from __future__ import annotations

import json
import math
import random
from datetime import date, datetime, timedelta
from statistics import mean, pstdev

import joblib
from sqlalchemy import func
from sqlalchemy.orm import Session

from .. import config, models
from ..common import BizError, audit, now
from . import menu_service

FEATURE_NAMES = [
    "weekday", "is_weekend", "is_holiday", "is_adjusted_workday", "is_exam_week",
    "is_school_event", "days_to_holiday", "temp_high", "temp_low", "precip_prob",
    "last7_mean", "last14_mean", "last28_mean", "same_weekday_last_week",
    "price", "price_vs_category", "is_new", "is_promo",
]


# ---------------------------------------------------------------------------
# 外部数据（天气、校历）——外部接口未接入时使用确定性模拟/缓存数据
# ---------------------------------------------------------------------------
def weather_for(d: date) -> dict:
    rng = random.Random(f"weather-{d.isoformat()}")
    base_low = {1: 0, 2: 2, 3: 7, 4: 13, 5: 18, 6: 22,
                7: 25, 8: 24, 9: 19, 10: 13, 11: 7, 12: 2}[d.month]
    low = base_low + rng.randint(-3, 3)
    high = low + rng.randint(6, 12)
    cond = rng.choices(["晴", "多云", "阴", "小雨", "中雨"], weights=[35, 30, 15, 15, 5])[0]
    precip = {"晴": 0, "多云": 10, "阴": 25, "小雨": 70, "中雨": 90}[cond]
    return {"condition": cond, "temp_low": low, "temp_high": high, "precip_prob": precip}


def calendar_features(d: date) -> dict:
    iso = d.isoformat()
    is_holiday = iso in config.HOLIDAYS and iso not in config.ADJUSTED_WORKDAYS
    is_adjusted = iso in config.ADJUSTED_WORKDAYS
    days_to = 0
    if not is_holiday:
        candidates: list[int] = []
        for offset in range(1, 15):
            if (d + timedelta(days=offset)).isoformat() in config.HOLIDAYS:
                candidates.append(offset)
            if (d - timedelta(days=offset)).isoformat() in config.HOLIDAYS:
                candidates.append(-offset)
        days_to = min(candidates, key=abs) if candidates else 0
    return {
        "weekday": d.weekday(),
        "is_weekend": 1 if d.weekday() >= 5 else 0,
        "is_holiday": 1 if is_holiday else 0,
        "is_adjusted_workday": 1 if is_adjusted else 0,
        "is_exam_week": 1 if iso in config.EXAM_WEEKS else 0,
        "is_school_event": 1 if iso in config.SCHOOL_EVENTS else 0,
        "days_to_holiday": days_to,
    }


# ---------------------------------------------------------------------------
# 特征构建
# ---------------------------------------------------------------------------
def load_sales(db: Session, canteen_id: int) -> dict[tuple[date, int], int]:
    rows = (
        db.query(models.OrderMain.serve_date, models.OrderItem.dish_id,
                 func.sum(models.OrderItem.qty))
        .join(models.OrderItem, models.OrderItem.order_id == models.OrderMain.id)
        .filter(
            models.OrderMain.canteen_id == canteen_id,
            models.OrderMain.serve_date.isnot(None),
            models.OrderMain.status.in_(("PAID", "PREPARING", "READY", "COMPLETED")),
        )
        .group_by(models.OrderMain.serve_date, models.OrderItem.dish_id)
        .all()
    )
    return {(r[0], r[1]): int(r[2] or 0) for r in rows}


def _series(sales: dict[tuple[date, int], int], dish_id: int) -> dict[date, int]:
    return {d: q for (d, did), q in sales.items() if did == dish_id}


def _window_mean(series: dict[date, int], d: date, days: int) -> float:
    total = sum(series.get(d - timedelta(days=i), 0) for i in range(1, days + 1))
    return total / days


def _feature_dict(d: date, dish: models.Dish, series: dict[date, int],
                  cat_series: dict[date, int], cat_dish_count: int,
                  category_avg_price: float) -> dict:
    cal = calendar_features(d)
    wx = weather_for(d)
    first = min(series) if series else None
    is_new = 1 if (first is None or (d - first).days < config.COLD_START_DAYS) else 0
    price_vs_cat = (dish.price / category_avg_price) if category_avg_price else 1.0
    feature = {
        **cal,
        "temp_high": wx["temp_high"],
        "temp_low": wx["temp_low"],
        "precip_prob": wx["precip_prob"],
        "weather_condition": wx["condition"],
        "last7_mean": round(_window_mean(series, d, 7), 3),
        "last14_mean": round(_window_mean(series, d, 14), 3),
        "last28_mean": round(_window_mean(series, d, 28), 3),
        "same_weekday_last_week": series.get(d - timedelta(days=7), 0),
        "price": round(dish.price, 2),
        "price_vs_category": round(price_vs_cat, 4),
        "is_new": is_new,
        "is_promo": 0,
        "category": dish.category,
    }
    return feature


def _vector(feature: dict) -> list[float]:
    return [float(feature.get(name, 0) or 0) for name in FEATURE_NAMES]


def _upsert_snapshot(db: Session, stat_date: date, canteen_id: int, dish_id: int, feature: dict,
                     source_version: str = "daily-v1") -> None:
    row = db.query(models.FeatureDaily).filter_by(
        stat_date=stat_date, canteen_id=canteen_id, dish_id=dish_id
    ).first()
    if row:
        row.feature_json = feature
        row.source_version = source_version
    else:
        db.add(models.FeatureDaily(
            stat_date=stat_date, canteen_id=canteen_id, dish_id=dish_id,
            feature_json=feature, source_version=source_version,
        ))


def _category_ctx(db: Session, canteen_id: int, sales: dict[tuple[date, int], int]):
    dishes = db.query(models.Dish).filter(models.Dish.status == "ACTIVE").all()
    by_cat: dict[str, list[models.Dish]] = {}
    for d in dishes:
        by_cat.setdefault(d.category, []).append(d)
    cat_series: dict[str, dict[date, int]] = {}
    for cat, members in by_cat.items():
        ids = {m.id for m in members}
        s: dict[date, int] = {}
        for (day, did), qty in sales.items():
            if did in ids:
                s[day] = s.get(day, 0) + qty
        cat_series[cat] = s
    avg_price = {cat: mean([m.price for m in members]) for cat, members in by_cat.items()}
    return by_cat, cat_series, avg_price


# ---------------------------------------------------------------------------
# 模型训练与版本管理
# ---------------------------------------------------------------------------
def _registry_path():
    config.MODEL_DIR.mkdir(parents=True, exist_ok=True)
    return config.MODEL_DIR / "registry.json"


def load_registry() -> dict:
    path = _registry_path()
    if not path.exists():
        return {"active": {}, "versions": []}
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except Exception:
        return {"active": {}, "versions": []}


def save_registry(registry: dict) -> None:
    path = _registry_path()
    tmp = path.with_suffix(".tmp")
    tmp.write_text(json.dumps(registry, ensure_ascii=False, indent=2), encoding="utf-8")
    tmp.replace(path)


def _wmape(actual: list[float], pred: list[float]) -> float:
    total = sum(a for a in actual if a > 0)
    if total <= 0:
        return 0.0
    return sum(abs(a - p) for a, p in zip(actual, pred)) / total


def _train_dish(series: dict[date, int], feature_rows: list[tuple[date, dict]],
                version: str, dish_id: int) -> dict | None:
    from sklearn.ensemble import HistGradientBoostingRegressor

    if len(series) < config.COLD_START_DAYS:
        return None
    if len(feature_rows) < config.FORECAST_MIN_TRAIN_DAYS:
        return None
    feature_rows = sorted(feature_rows, key=lambda x: x[0])
    X = [_vector(f) for _, f in feature_rows]
    y = [float(series.get(d, 0)) for d, _ in feature_rows]
    if sum(y) <= 0:
        return None
    split = max(int(len(X) * 0.8), len(X) - max(5, int(len(X) * 0.2)))
    split = min(split, len(X) - 5)
    if split < 10:
        return None
    X_train, X_val = X[:split], X[split:]
    y_train, y_val = y[:split], y[split:]
    model = HistGradientBoostingRegressor(
        max_iter=250, learning_rate=0.06, max_depth=4, min_samples_leaf=4,
        l2_regularization=0.1, random_state=42,
    )
    model.fit(X_train, y_train)
    val_pred = [max(0.0, float(v)) for v in model.predict(X_val)]
    residuals = [a - p for a, p in zip(y_val, val_pred)]
    sigma = max(1.0, pstdev(residuals) if len(residuals) > 1 else 2.0)
    mae = mean([abs(r) for r in residuals]) if residuals else 0.0
    wmape = _wmape(y_val, val_pred)
    out_dir = config.MODEL_DIR / version
    out_dir.mkdir(parents=True, exist_ok=True)
    model_file = out_dir / f"dish_{dish_id}.joblib"
    joblib.dump(model, model_file)
    return {
        "model_file": str(model_file.relative_to(config.MODEL_DIR)),
        "sigma": round(sigma, 3),
        "mae": round(mae, 3),
        "wmape": round(wmape, 4),
        "train_samples": len(X_train),
        "valid_samples": len(X_val),
    }


def train_models(db: Session, canteen_id: int, required_dish_ids: set[int] | None = None) -> str:
    sales = load_sales(db, canteen_id)
    by_cat, cat_series, avg_price = _category_ctx(db, canteen_id, sales)
    dishes = db.query(models.Dish).filter(models.Dish.status == "ACTIVE").all()
    end = date.today() - timedelta(days=1)
    start = end - timedelta(days=config.FORECAST_HISTORY_DAYS - 1)
    version = "gbr-" + now().strftime("%Y%m%d%H%M%S%f")[:-3]
    registry = load_registry()
    entry = {
        "version": version,
        "canteen_id": canteen_id,
        "created_at": now().isoformat(timespec="seconds"),
        "dishes": {},
        "avg_wmape": None,
    }

    dish_metrics: list[float] = []
    for dish in dishes:
        series = _series(sales, dish.id)
        if len(series) < config.COLD_START_DAYS:
            continue
        if required_dish_ids and dish.id not in required_dish_ids and len(series) < config.COLD_START_DAYS:
            continue
        rows: list[tuple[date, dict]] = []
        category_avg = avg_price.get(dish.category, 0)
        cat = cat_series.get(dish.category, {})
        cat_count = max(1, len(by_cat.get(dish.category, [])))
        first = min(series)
        cursor = max(start, first)
        while cursor <= end:
            feature = _feature_dict(cursor, dish, series, cat, cat_count, category_avg)
            _upsert_snapshot(db, cursor, canteen_id, dish.id, feature)
            rows.append((cursor, feature))
            cursor += timedelta(days=1)
        meta = _train_dish(series, rows, version, dish.id)
        if meta:
            entry["dishes"][str(dish.id)] = meta
            dish_metrics.append(meta["wmape"])
    db.commit()

    if not entry["dishes"]:
        raise BizError(50002, "历史数据不足，无法训练模型", http_status=500)

    entry["avg_wmape"] = round(mean(dish_metrics), 4) if dish_metrics else None
    registry.setdefault("versions", []).append(entry)
    registry.setdefault("active", {})[str(canteen_id)] = version
    save_registry(registry)
    return version


def ensure_models(db: Session, canteen_id: int, required_dish_ids: set[int] | None = None) -> str:
    registry = load_registry()
    active = registry.get("active", {}).get(str(canteen_id))
    if active:
        entry = next((v for v in registry.get("versions", []) if v["version"] == active), None)
        if entry:
            available = {int(k) for k in entry.get("dishes", {})}
            required = set(required_dish_ids or set())
            if required:
                sales = load_sales(db, canteen_id)
                mature = {d for d in required if len(_series(sales, d)) >= config.COLD_START_DAYS}
            else:
                mature = set()
            if available and mature <= available:
                return active
    return train_models(db, canteen_id, required_dish_ids)


def model_entry(version: str) -> dict | None:
    registry = load_registry()
    return next((v for v in registry.get("versions", []) if v["version"] == version), None)


def list_models() -> dict:
    return load_registry()


def activate_model(version: str) -> dict:
    registry = load_registry()
    entry = next((v for v in registry.get("versions", []) if v["version"] == version), None)
    if not entry:
        raise BizError(40401, "模型版本不存在")
    registry.setdefault("active", {})[str(entry["canteen_id"])] = version
    save_registry(registry)
    return registry


# ---------------------------------------------------------------------------
# 推理
# ---------------------------------------------------------------------------
def _rule_prediction(series: dict[date, int], target: date, category_mean: float) -> float:
    """兜底规则：近四周同星期均值；无数据则品类均值；再无则默认值。"""
    same_weekday = [series.get(target - timedelta(days=7 * i), 0) for i in range(1, 5)]
    if any(v > 0 for v in same_weekday):
        return float(mean(same_weekday))
    if series:
        return float(mean(list(series.values())[-28:]))
    return float(category_mean or config.FORECAST_DEFAULT_QTY)


def _category_mean(series_by_dish: dict[int, dict[date, int]], dish_ids: list[int],
                   target: date, days: int = 28) -> float:
    totals, count = 0, 0
    for did in dish_ids:
        s = series_by_dish.get(did, {})
        total = sum(s.get(target - timedelta(days=i), 0) for i in range(1, days + 1))
        totals += total
        count += 1
    return totals / max(1, count) / days


def predict_for_menu(db: Session, canteen_id: int, menu: models.Menu,
                     force_fallback: bool = False) -> tuple[str, list[dict], bool]:
    sales = load_sales(db, canteen_id)
    by_cat, cat_series, avg_price = _category_ctx(db, canteen_id, sales)
    dish_ids = sorted({i.dish_id for i in menu.items})
    if not dish_ids:
        raise BizError(42220, "菜单没有可预测菜品")

    target = menu.serve_date
    fallback = force_fallback
    version = ""
    entry = None
    if not fallback:
        try:
            version = ensure_models(db, canteen_id, set(dish_ids))
            entry = model_entry(version)
        except Exception:
            fallback = True
    if fallback:
        version = "rule-fallback-" + now().strftime("%Y%m%d%H%M%S%f")[:-3]
        entry = None

    results: list[dict] = []
    used_fallback_dish = False
    for dish_id in dish_ids:
        dish = db.get(models.Dish, dish_id)
        if not dish:
            continue
        series = _series(sales, dish_id)
        cat = by_cat.get(dish.category, [])
        cat_ids = [d.id for d in cat]
        cat_mean = _category_mean({did: _series(sales, did) for did in cat_ids}, cat_ids, target)
        cat_count = max(1, len(cat))
        feature = _feature_dict(target, dish, series, cat_series.get(dish.category, {}),
                                cat_count, avg_price.get(dish.category, 0))
        _upsert_snapshot(db, target, canteen_id, dish_id, feature)

        pred, sigma = None, None
        if entry and str(dish_id) in entry.get("dishes", {}):
            meta = entry["dishes"][str(dish_id)]
            try:
                model_path = config.MODEL_DIR / meta["model_file"]
                model = joblib.load(model_path)
                pred = float(model.predict([_vector(feature)])[0])
                sigma = float(meta.get("sigma", 2.0))
            except Exception:
                pred = None
        if pred is None:
            if fallback:
                # 模型不可用：统一使用「近四周同星期均值」规则（AC-09）
                pred = _rule_prediction(series, target, cat_mean)
                used_fallback_dish = True
            elif len(series) >= config.COLD_START_DAYS:
                # 历史充足但模型文件缺失，按兜底规则处理该菜品
                pred = _rule_prediction(series, target, cat_mean)
                used_fallback_dish = True
            else:
                # 冷启动：同品类均值 + 价格弹性修正
                peers_avg = avg_price.get(dish.category, 0)
                elasticity = config.FORECAST_PRICE_ELASTICITY
                factor = (dish.price / peers_avg) ** elasticity if peers_avg else 1.0
                pred = cat_mean * factor if cat_mean else config.FORECAST_DEFAULT_QTY
            sigma = max(1.0, pstdev(list(series.values())[-28:]) if len(series) >= 2 else 3.0)

        pred = max(0.0, pred)
        completeness = min(1.0, len(series) / config.COLD_START_DAYS)
        sigma_adj = (sigma or 2.0) * (1.0 + (1.0 - completeness))
        lower = max(0, int(round(pred - config.FORECAST_CI_Z * sigma_adj)))
        upper = max(lower, int(round(pred + config.FORECAST_CI_Z * sigma_adj)))
        results.append({
            "dish_id": dish_id,
            "pred_qty": int(round(pred)),
            "lower_bound": lower,
            "upper_bound": upper,
            "cold_start": len(series) < config.COLD_START_DAYS,
        })
    db.commit()
    return version, results, fallback or used_fallback_dish


# ---------------------------------------------------------------------------
# 预测任务
# ---------------------------------------------------------------------------
def run_forecast(db: Session, user: models.AppUser, canteen_id: int, serve_date: date,
                 meal_type: str, force_fallback: bool, request) -> models.ForecastTask:
    menu = menu_service.get_or_create_menu(db, canteen_id, serve_date, meal_type)
    if not menu:
        raise BizError(40401, "该日期餐次尚未编排菜单")
    task = models.ForecastTask(
        canteen_id=canteen_id, serve_date=serve_date, meal_type=meal_type,
        status="RUNNING", started_at=now(),
    )
    db.add(task)
    db.commit()
    try:
        version, results, is_fallback = predict_for_menu(db, canteen_id, menu, force_fallback)
    except BizError:
        db.rollback()
        task = db.get(models.ForecastTask, task.id)
        task.status = "FAILED"
        task.finished_at = now()
        db.commit()
        raise
    except Exception as exc:  # 模型服务异常 -> 规则兜底（AC-09）
        version, results, is_fallback = predict_for_menu(db, canteen_id, menu, True)

    for r in results:
        db.add(models.ForecastResult(
            task_id=task.id, dish_id=r["dish_id"], pred_qty=r["pred_qty"],
            lower_bound=r["lower_bound"], upper_bound=r["upper_bound"],
        ))
    task.model_version = version
    task.status = "SUCCESS"
    task.finished_at = now()
    if menu.status == "CUTOFF":
        menu.status = "FORECASTING"
    audit(db, user, "FORECAST_RUN", "forecast_task", task.id, {
        "version": version, "fallback": is_fallback, "results": len(results),
    }, request)
    db.commit()
    db.refresh(task)
    return task


def adjust_forecast(db: Session, user: models.AppUser, task_id: int, dish_id: int,
                    adjusted_qty: int, reason: str, request) -> models.ForecastResult:
    if reason not in config.ADJUST_REASONS:
        raise BizError(40001, "调整原因不在固定选项中")
    if adjusted_qty < 0:
        raise BizError(40001, "调整值不能为负数")
    task = db.get(models.ForecastTask, task_id)
    if not task:
        raise BizError(40401, "预测任务不存在")
    if task.status != "SUCCESS":
        raise BizError(42221, "预测任务未成功，无法调整")
    result = db.query(models.ForecastResult).filter_by(task_id=task_id, dish_id=dish_id).first()
    if not result:
        raise BizError(40401, "预测结果不存在")
    before = result.adjusted_qty if result.adjusted_qty is not None else result.pred_qty
    result.adjusted_qty = adjusted_qty
    result.adjust_reason = reason
    audit(db, user, "FORECAST_ADJUST", "forecast_result", result.id, {
        "dish_id": dish_id, "before": before, "after": adjusted_qty,
        "original_pred": result.pred_qty, "reason": reason,
    }, request)
    db.commit()
    db.refresh(result)
    return result


# ---------------------------------------------------------------------------
# 准确率评估与回测（FR-06-04 / AC-18）
# ---------------------------------------------------------------------------
def accuracy_report(db: Session, canteen_id: int, start_date: date, end_date: date) -> dict:
    sales = load_sales(db, canteen_id)
    tasks = db.query(models.ForecastTask).filter(
        models.ForecastTask.canteen_id == canteen_id,
        models.ForecastTask.serve_date >= start_date,
        models.ForecastTask.serve_date <= end_date,
        models.ForecastTask.status == "SUCCESS",
    ).all()
    daily: dict[date, dict] = {}
    adjusted_pairs: list[tuple[float, float]] = []
    for task in tasks:
        for r in task.results:
            actual = sales.get((task.serve_date, r.dish_id), 0)
            pred = r.adjusted_qty if r.adjusted_qty is not None else r.pred_qty
            row = daily.setdefault(task.serve_date, {"actual": 0.0, "pred": 0.0, "abs": 0.0, "count": 0})
            row["actual"] += actual
            row["pred"] += pred
            row["abs"] += abs(actual - pred)
            row["count"] += 1
            if r.adjusted_qty is not None:
                adjusted_pairs.append((actual, r.adjusted_qty))
    days = []
    for d in sorted(daily):
        row = daily[d]
        days.append({
            "date": d.isoformat(),
            "actual": row["actual"],
            "pred": row["pred"],
            "wmape": round(row["abs"] / row["actual"], 4) if row["actual"] else 0,
            "units": row["count"],
        })
    total_actual = sum(r["actual"] for r in daily.values())
    total_abs = sum(r["abs"] for r in daily.values())
    weeks: dict[str, dict] = {}
    for d, r in daily.items():
        key = f"{d.isocalendar().year}-W{d.isocalendar().week:02d}"
        w = weeks.setdefault(key, {"actual": 0.0, "abs": 0.0})
        w["actual"] += r["actual"]
        w["abs"] += r["abs"]
    weekly = [{"week": k, "wmape": round(v["abs"] / v["actual"], 4) if v["actual"] else 0}
              for k, v in sorted(weeks.items())]
    adj_wmape = None
    if adjusted_pairs:
        denom = sum(a for a, _ in adjusted_pairs)
        if denom:
            adj_wmape = round(sum(abs(a - p) for a, p in adjusted_pairs) / denom, 4)
    return {
        "canteen_id": canteen_id,
        "start_date": start_date.isoformat(),
        "end_date": end_date.isoformat(),
        "task_count": len(tasks),
        "wmape": round(total_abs / total_actual, 4) if total_actual else None,
        "target": 0.20,
        "meets_target": (total_abs / total_actual <= 0.20) if total_actual else None,
        "manual_adjust_wmape": adj_wmape,
        "manual_adjust_samples": len(adjusted_pairs),
        "daily": days,
        "weekly": weekly,
        "note": "无预测任务的日期不参与统计；缺失单元按零处理。",
    }


def backtest(db: Session, canteen_id: int, days: int = 30) -> dict:
    """用最近 N 天数据回测：模型仅使用窗口开始前的数据训练，逐日推理。"""
    from sklearn.ensemble import HistGradientBoostingRegressor

    sales = load_sales(db, canteen_id)
    by_cat, cat_series, avg_price = _category_ctx(db, canteen_id, sales)
    end = date.today() - timedelta(days=1)
    start = end - timedelta(days=days - 1)
    train_end = start - timedelta(days=1)
    train_start = train_end - timedelta(days=config.FORECAST_HISTORY_DAYS - 1)
    dishes = [d for d in db.query(models.Dish).filter(models.Dish.status == "ACTIVE").all()]
    models_by_dish: dict[int, tuple] = {}
    for dish in dishes:
        series = _series(sales, dish.id)
        if len([d for d in series if d <= train_end]) < config.COLD_START_DAYS:
            continue
        rows, ys = [], []
        cursor = max(train_start, min(series))
        while cursor <= train_end:
            f = _feature_dict(cursor, dish, series, cat_series.get(dish.category, {}),
                              max(1, len(by_cat.get(dish.category, []))),
                              avg_price.get(dish.category, 0))
            rows.append(_vector(f))
            ys.append(float(series.get(cursor, 0)))
            cursor += timedelta(days=1)
        if len(rows) < config.FORECAST_MIN_TRAIN_DAYS or sum(ys) <= 0:
            continue
        model = HistGradientBoostingRegressor(
            max_iter=200, learning_rate=0.06, max_depth=4, min_samples_leaf=4,
            l2_regularization=0.1, random_state=42,
        )
        model.fit(rows, ys)
        models_by_dish[dish.id] = (model, series)

    daily_rows: list[dict] = []
    for offset in range(days):
        d = start + timedelta(days=offset)
        actual_total, abs_total, pred_total, units = 0.0, 0.0, 0.0, 0
        for dish_id, (model, series) in models_by_dish.items():
            actual = float(sales.get((d, dish_id), 0))
            if actual <= 0:
                continue
            dish = db.get(models.Dish, dish_id)
            f = _feature_dict(d, dish, series, cat_series.get(dish.category, {}),
                              max(1, len(by_cat.get(dish.category, []))),
                              avg_price.get(dish.category, 0))
            pred = max(0.0, float(model.predict([_vector(f)])[0]))
            actual_total += actual
            pred_total += pred
            abs_total += abs(actual - pred)
            units += 1
        daily_rows.append({
            "date": d.isoformat(),
            "actual": actual_total,
            "pred": round(pred_total, 2),
            "wmape": round(abs_total / actual_total, 4) if actual_total else None,
            "units": units,
        })
    total_actual = sum(r["actual"] for r in daily_rows)
    total_abs = sum(abs(r["actual"] - r["pred"]) for r in daily_rows)
    wmape = round(total_abs / total_actual, 4) if total_actual else None
    return {
        "canteen_id": canteen_id,
        "days": days,
        "start_date": start.isoformat(),
        "end_date": end.isoformat(),
        "wmape": wmape,
        "meets_target": (wmape <= 0.20) if wmape is not None else None,
        "dish_models": len(models_by_dish),
        "daily": daily_rows,
        "note": "回测仅使用窗口开始前的历史训练，验证集晚于训练集；无历史菜品不参与。",
    }
