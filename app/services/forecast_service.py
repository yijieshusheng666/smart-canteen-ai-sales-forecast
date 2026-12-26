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
from dataclasses import dataclass
from functools import lru_cache
from pathlib import Path
from ..database import singleton, lock_writes
import random
from datetime import date, timedelta
from statistics import mean, pstdev

import joblib
from sqlalchemy import func, Integer
from sqlalchemy.orm import Session

from .. import config, models
from ..common import BizError, audit, now
from . import menu_service

FEATURE_NAMES = [
    "weekday",
    "is_weekend",
    "is_holiday",
    "is_adjusted_workday",
    "is_exam_week",
    "is_school_event",
    "days_to_holiday",
    "temp_high",
    "temp_low",
    "precip_prob",
    "last7_mean",
    "last14_mean",
    "last28_mean",
    "same_weekday_last_week",
    "price",
    "price_vs_category",
    "is_new",
    "is_promo",
]


# ---------------------------------------------------------------------------
# 外部数据（天气、校历）——外部接口未接入时使用确定性模拟/缓存数据
# ---------------------------------------------------------------------------
@lru_cache(maxsize=4)
def _weather_file(path, mtime):
    return json.loads(path.read_text(encoding="utf-8"))


def weather_for(d: date) -> dict:
    if config.WEATHER_FILE:
        path = Path(config.WEATHER_FILE)
        try:
            from math import isfinite

            data = _weather_file(path, path.stat().st_mtime_ns).get(d.isoformat())
            if isinstance(data, dict) and all(
                isfinite(data[k]) for k in ("temp_low", "temp_high", "precip_prob")
            ):
                return {**data, "condition": str(data.get("condition", "实测")), "source": "file"}
        except (OSError, ValueError, AttributeError, TypeError, KeyError):
            pass
    if not config.DEMO_MODE or config.WEATHER_FILE:
        return {
            "condition": "缺测",
            "temp_low": None,
            "temp_high": None,
            "precip_prob": None,
            "source": "missing",
        }
    return mock_weather(d)


def mock_weather(d):
    rng = random.Random(f"weather-{d.isoformat()}")
    base_low = {1: 0, 2: 2, 3: 7, 4: 13, 5: 18, 6: 22, 7: 25, 8: 24, 9: 19, 10: 13, 11: 7, 12: 2}[d.month]
    low = base_low + rng.randint(-3, 3)
    high = low + rng.randint(6, 12)
    cond = rng.choices(["晴", "多云", "阴", "小雨", "中雨"], weights=[35, 30, 15, 15, 5])[0]
    precip = {"晴": 0, "多云": 10, "阴": 25, "小雨": 70, "中雨": 90}[cond]
    return {"source": "mock", "condition": cond, "temp_low": low, "temp_high": high, "precip_prob": precip}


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
@dataclass(frozen=True)
class Sale:
    qty: int
    price: float
    promo: bool


# One time series per meal, stall and dish. Unknown legacy stalls stay unassigned.
Unit = tuple[str, int, int]


def unit_name(unit):
    return "_".join(map(str, unit))


def load_sales(db: Session, canteen_id: int, before: date | None = None) -> dict[Unit, dict[date, Sale]]:
    o, i = models.OrderMain, models.OrderItem
    keys = (o.meal_type, i.stall_id, i.dish_id, o.serve_date)
    q = (
        db.query(*keys, func.sum(i.qty), func.sum(i.amount), func.max(i.is_promo.cast(Integer)))
        .join(i, i.order_id == o.id)
        .filter(
            o.canteen_id == canteen_id,
            i.stall_id.isnot(None),
            o.serve_date.isnot(None),
            o.status.in_(("PAID", "PREPARING", "READY", "COMPLETED")),
        )
    )
    if before:
        q = q.filter(o.serve_date < before)
    sales = {}
    for meal, stall, dish, day, qty, amount, promo in q.group_by(*keys).order_by(o.serve_date):
        if qty:
            sales.setdefault((meal, stall, dish), {})[day] = Sale(qty, float(amount / qty), bool(promo))
    return sales


def _series(history):
    return {day: sale.qty for day, sale in history.items()}


def _window_mean(series, d, days):
    return sum(series.get(d - timedelta(days=i), 0) for i in range(1, days + 1)) / days


def _feature_dict(d, category, series, price, promo, category_price):
    wx = weather_for(d)
    return {
        **calendar_features(d),
        "temp_high": wx["temp_high"],
        "temp_low": wx["temp_low"],
        "precip_prob": wx["precip_prob"],
        "weather_source": wx["source"],
        "weather_condition": wx["condition"],
        **{f"last{n}_mean": round(_window_mean(series, d, n), 3) for n in (7, 14, 28)},
        "same_weekday_last_week": series.get(d - timedelta(days=7), 0),
        "price": round(price, 4),
        "price_vs_category": round(price / category_price, 4) if category_price else 1,
        "is_new": int(not series or (d - min(series)).days < config.COLD_START_DAYS),
        "is_promo": int(promo),
        "category": category,
    }


def _historical_rows(sales, categories, unit, start, end):
    history = sales[unit]
    series = _series(history)
    category = categories[unit[2]]
    peers = [h for k, h in sales.items() if k[:2] == unit[:2] and categories.get(k[2]) == category]
    for d, sale in sorted(history.items()):
        if start <= d <= end:
            avg = mean(h[d].price for h in peers if d in h)
            yield d, _feature_dict(d, category, series, sale.price, sale.promo, avg)


def _vector(feature):
    return [float(feature[name]) if feature[name] is not None else float("nan") for name in FEATURE_NAMES]


def _upsert_snapshot(db, stat_date, canteen_id, unit, feature):
    meal, stall, dish = unit
    key = dict(stat_date=stat_date, canteen_id=canteen_id, dish_id=dish, meal_type=meal, stall_id=stall)
    row = db.query(models.FeatureDaily).filter_by(**key).first()
    if row is None:
        row = models.FeatureDaily(**key)
        db.add(row)
    row.feature_json = feature
    row.source_version = "daily-v2"


def _registry_path():
    config.MODEL_DIR.mkdir(parents=True, exist_ok=True)
    return config.MODEL_DIR / "registry.json"


def load_registry() -> dict:
    path = _registry_path()
    if not path.exists():
        return {"active": {}, "versions": []}
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError) as exc:
        raise RuntimeError("无法读取模型注册表") from exc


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


def _train_dish(
    series: dict[date, int], feature_rows: list[tuple[date, dict]], version: str, dish_id: str
) -> dict | None:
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
        max_iter=250,
        learning_rate=0.06,
        max_depth=4,
        min_samples_leaf=4,
        l2_regularization=0.1,
        random_state=42,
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
    # Grouped permutation importance, measured on the time-ordered validation set.
    rng = random.Random(42)
    importance = {}
    for label, indexes in (
        ("历史销量", range(10, 14)),
        ("日历周期", range(7)),
        ("天气因子", range(7, 10)),
        ("价格与供给", range(14, 18)),
    ):
        losses = []
        for _ in range(3):
            permuted = rng.sample(X_val, len(X_val))
            changed = [
                [alt[j] if j in indexes else val for j, val in enumerate(row)]
                for row, alt in zip(X_val, permuted)
            ]
            losses.append(mean(abs(a - max(0, float(p))) for a, p in zip(y_val, model.predict(changed))))
        importance[label] = max(0, mean(losses) - mae)
    joblib.dump(model, model_file)
    return {
        "importance": importance,
        "model_file": model_file.relative_to(config.MODEL_DIR).as_posix(),
        "sigma": round(sigma, 3),
        "mae": round(mae, 3),
        "wmape": round(wmape, 4),
        "train_samples": len(X_train),
        "valid_samples": len(X_val),
    }


def train_models(db: Session, canteen_id: int) -> str:
    end = date.today() - timedelta(days=1)
    start = end - timedelta(days=config.FORECAST_HISTORY_DAYS - 1)
    sales = load_sales(db, canteen_id, end + timedelta(days=1))
    categories = dict(db.query(models.Dish.id, models.Dish.category).filter_by(status="ACTIVE").all())
    db.commit()
    version = "gbr-" + now().strftime("%Y%m%d%H%M%S%f")
    entry = {
        "version": version,
        "canteen_id": canteen_id,
        "schema": 2,
        "created_at": now().isoformat(timespec="seconds"),
        "dishes": {},
    }
    for unit, history in sales.items():
        if unit[2] not in categories or len(history) < config.COLD_START_DAYS:
            continue
        rows = list(_historical_rows(sales, categories, unit, start, end))
        key = unit_name(unit)
        meta = _train_dish(_series(history), rows, version, key)
        if not meta:
            continue
        entry["dishes"][key] = meta
        lock_writes(db)
        for day, feature in rows:
            _upsert_snapshot(db, day, canteen_id, unit, feature)
        db.commit()
    if not entry["dishes"]:
        raise BizError(42230, "历史数据不足，无法训练模型")
    entry["avg_wmape"] = round(mean(m["wmape"] for m in entry["dishes"].values()), 4)
    with singleton("registry", wait=True) as acquired:
        if not acquired:
            raise RuntimeError("模型注册表繁忙")
        registry = load_registry()
        registry["versions"].append(entry)
        registry["active"][str(canteen_id)] = version
        save_registry(registry)
    return version


def model_entry(version: str) -> dict | None:
    registry = load_registry()
    return next((v for v in registry.get("versions", []) if v["version"] == version), None)


def list_models() -> dict:
    return load_registry()


def activate_model(version: str) -> dict:
    with singleton("registry", wait=True) as acquired:
        if not acquired:
            raise BizError(40909, "模型注册表繁忙")
        return _activate(version)


def _activate(version):
    registry = load_registry()
    entry = next((v for v in registry.get("versions", []) if v["version"] == version), None)
    if not entry:
        raise BizError(40401, "模型版本不存在")
    if entry.get("schema") != 2 or not all(
        (config.MODEL_DIR / m["model_file"]).is_file() for m in entry["dishes"].values()
    ):
        raise BizError(42230, "旧版模型或文件缺失，请重新训练")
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


def predict_for_menu(db, canteen_id, menu, force_fallback=False):
    if not menu.items:
        raise BizError(42220, "菜单没有可预测菜品")
    target = menu.serve_date
    sales = load_sales(db, canteen_id, min(target, date.today()))
    try:
        registry = load_registry() if not force_fallback else {}
    except RuntimeError:
        registry = {}
        force_fallback = True
    active = registry.get("active", {}).get(str(canteen_id))
    entry = next(
        (e for e in registry.get("versions", []) if e["version"] == active and e.get("schema") == 2), None
    )
    if not entry and not force_fallback:
        from .jobs import enqueue

        enqueue(db, canteen_id, "TRAIN")
    results, snapshots = [], []
    fallback = not entry
    for item in menu.items:
        unit = (menu.meal_type, item.stall_id, item.dish_id)
        series = _series(sales.get(unit, {}))
        peers = [
            i for i in menu.items if i.stall_id == item.stall_id and i.dish.category == item.dish.category
        ]
        category_price = mean(float(i.promo_price or i.dish.price) for i in peers)
        histories = [sales.get((menu.meal_type, i.stall_id, i.dish_id)) for i in peers]
        averages = [mean(r.qty for r in list(h.values())[-28:]) for h in histories if h]
        cat_mean = mean(averages) if averages else config.FORECAST_DEFAULT_QTY
        price = float(item.promo_price or item.dish.price)
        feature = _feature_dict(
            target, item.dish.category, series, price, bool(item.promo_price), category_price
        )
        snapshots.append((unit, feature))
        meta = entry and entry["dishes"].get(unit_name(unit))
        pred = None
        if meta:
            try:
                model = joblib.load(config.MODEL_DIR / meta["model_file"])
                pred = float(model.predict([_vector(feature)])[0])
                sigma = meta["sigma"]
            except Exception:
                pred = None
        if pred is None:
            if force_fallback or len(series) >= config.COLD_START_DAYS:
                pred = _rule_prediction(series, target, cat_mean)
                fallback = True
            else:
                pred = cat_mean * (price / category_price) ** config.FORECAST_PRICE_ELASTICITY
            sigma = max(1.0, pstdev(list(series.values())[-28:]) if len(series) >= 2 else 3.0)
        pred = max(0.0, pred)
        spread = config.FORECAST_CI_Z * sigma * (2 - min(1, len(series) / config.COLD_START_DAYS))
        results.append(
            {
                "dish_id": item.dish_id,
                "stall_id": item.stall_id,
                "pred_qty": round(pred),
                "lower_bound": max(0, round(pred - spread)),
                "upper_bound": round(pred + spread),
            }
        )
    lock_writes(db)
    for unit, feature in snapshots:
        _upsert_snapshot(db, target, canteen_id, unit, feature)
    version = active if entry else "rule-fallback-" + now().strftime("%Y%m%d%H%M%S")
    if entry and fallback:
        version = "rule-fallback-mixed-" + active
    return version, results, fallback


def run_forecast(
    db: Session,
    user: models.AppUser,
    canteen_id: int,
    serve_date: date,
    meal_type: str,
    force_fallback: bool,
    request,
) -> models.ForecastTask:
    menu = menu_service.get_or_create_menu(db, canteen_id, serve_date, meal_type)
    if not menu:
        raise BizError(40401, "该日期餐次尚未编排菜单")
    task = models.ForecastTask(
        canteen_id=canteen_id,
        serve_date=serve_date,
        meal_type=meal_type,
        status="RUNNING",
        started_at=now(),
    )
    db.add(task)
    db.commit()
    try:
        version, results, is_fallback = predict_for_menu(db, canteen_id, menu, force_fallback)
    except Exception:
        db.rollback()
        task = db.get(models.ForecastTask, task.id)
        task.status = "FAILED"
        task.finished_at = now()
        db.commit()
        raise

    for r in results:
        db.add(
            models.ForecastResult(
                task_id=task.id,
                stall_id=r["stall_id"],
                dish_id=r["dish_id"],
                pred_qty=r["pred_qty"],
                lower_bound=r["lower_bound"],
                upper_bound=r["upper_bound"],
            )
        )
    task.model_version = version
    task.status = "SUCCESS"
    task.finished_at = now()
    if menu.status == "CUTOFF":
        menu.status = "FORECASTING"
    audit(
        db,
        user,
        "FORECAST_RUN",
        "forecast_task",
        task.id,
        {
            "version": version,
            "fallback": is_fallback,
            "results": len(results),
        },
        request,
    )
    db.commit()
    db.refresh(task)
    return task


def adjust_forecast(
    db: Session,
    user: models.AppUser,
    task_id: int,
    dish_id: int,
    adjusted_qty: int,
    reason: str,
    request,
    stall_id=None,
) -> models.ForecastResult:
    if reason not in config.ADJUST_REASONS:
        raise BizError(40001, "调整原因不在固定选项中")
    if adjusted_qty < 0:
        raise BizError(40001, "调整值不能为负数")
    task = db.get(models.ForecastTask, task_id)
    if not task:
        raise BizError(40401, "预测任务不存在")
    from ..deps import ensure_canteen_scope

    ensure_canteen_scope(user, task.canteen_id)
    if task.status != "SUCCESS":
        raise BizError(42221, "预测任务未成功，无法调整")
    matches = db.query(models.ForecastResult).filter_by(task_id=task_id, dish_id=dish_id)
    if stall_id is not None:
        matches = matches.filter_by(stall_id=stall_id)
    if matches.count() > 1:
        raise BizError(40001, "请指定档口")
    result = matches.first()
    if not result:
        raise BizError(40401, "预测结果不存在")
    before = result.adjusted_qty if result.adjusted_qty is not None else result.pred_qty
    result.adjusted_qty = adjusted_qty
    result.adjust_reason = reason
    audit(
        db,
        user,
        "FORECAST_ADJUST",
        "forecast_result",
        result.id,
        {
            "dish_id": dish_id,
            "before": before,
            "after": adjusted_qty,
            "original_pred": result.pred_qty,
            "reason": reason,
        },
        request,
    )
    db.commit()
    db.refresh(result)
    return result


# ---------------------------------------------------------------------------
# 准确率评估与回测（FR-06-04 / AC-18）
# ---------------------------------------------------------------------------
def accuracy_report(
    db: Session, canteen_id: int, start_date: date, end_date: date, meal_type=None, stall_id=None
) -> dict:
    sales = load_sales(db, canteen_id)
    tasks = (
        db.query(models.ForecastTask)
        .filter(
            models.ForecastTask.canteen_id == canteen_id,
            models.ForecastTask.serve_date >= start_date,
            models.ForecastTask.serve_date <= end_date,
            models.ForecastTask.status == "SUCCESS",
        )
        .order_by(models.ForecastTask.id)
        .all()
    )
    tasks = list({(t.serve_date, t.meal_type): t for t in tasks}.values())
    daily: dict[date, dict] = {}
    adjusted_pairs: list[tuple[float, float]] = []
    for task in tasks:
        if meal_type and meal_type != task.meal_type:
            continue
        for r in task.results:
            if stall_id and r.stall_id != stall_id:
                continue
            sale = sales.get((task.meal_type, r.stall_id, r.dish_id), {}).get(task.serve_date)
            actual = sale.qty if sale else 0
            pred = r.adjusted_qty if r.adjusted_qty is not None else r.pred_qty
            row = daily.setdefault(
                task.serve_date, {"actual": 0.0, "pred": 0.0, "abs": 0.0, "count": 0, "lower": 0, "upper": 0}
            )
            row["actual"] += actual
            row["pred"] += pred
            row["lower"] += r.lower_bound
            row["upper"] += r.upper_bound
            row["abs"] += abs(actual - pred)
            row["count"] += 1
            if r.adjusted_qty is not None:
                adjusted_pairs.append((actual, r.adjusted_qty))
    days = []
    for d in sorted(daily):
        row = daily[d]
        days.append(
            {
                "date": d.isoformat(),
                "lower": row["lower"],
                "upper": row["upper"],
                "actual": row["actual"],
                "pred": row["pred"],
                "wmape": round(row["abs"] / row["actual"], 4) if row["actual"] else 0,
                "units": row["count"],
            }
        )
    total_actual = sum(r["actual"] for r in daily.values())
    total_abs = sum(r["abs"] for r in daily.values())
    weeks: dict[str, dict] = {}
    for d, r in daily.items():
        key = f"{d.isocalendar().year}-W{d.isocalendar().week:02d}"
        w = weeks.setdefault(key, {"actual": 0.0, "abs": 0.0})
        w["actual"] += r["actual"]
        w["abs"] += r["abs"]
    weekly = [
        {"week": k, "wmape": round(v["abs"] / v["actual"], 4) if v["actual"] else 0}
        for k, v in sorted(weeks.items())
    ]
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
    end = date.today() - timedelta(days=1)
    start = end - timedelta(days=days - 1)
    train_start = start - timedelta(days=config.FORECAST_HISTORY_DAYS)
    categories = dict(db.query(models.Dish.id, models.Dish.category).all())
    daily = {start + timedelta(days=n): {"actual": 0, "pred": 0, "abs": 0, "units": 0} for n in range(days)}
    count = 0
    for unit, history in sales.items():
        rows = list(_historical_rows(sales, categories, unit, train_start, end))
        train = [(day, f) for day, f in rows if day < start]
        test = [(day, f) for day, f in rows if day >= start]
        if len(train) < config.FORECAST_MIN_TRAIN_DAYS or not test:
            continue
        model = HistGradientBoostingRegressor(
            max_iter=200,
            learning_rate=0.06,
            max_depth=4,
            min_samples_leaf=4,
            l2_regularization=0.1,
            random_state=42,
        )
        model.fit([_vector(f) for _, f in train], [history[d].qty for d, _ in train])
        count += 1
        for (day, _), value in zip(test, model.predict([_vector(f) for _, f in test])):
            pred = max(0, float(value))
            row = daily[day]
            actual = history[day].qty
            row["actual"] += actual
            row["pred"] += pred
            row["abs"] += abs(actual - pred)
            row["units"] += 1
    total = sum(r["actual"] for r in daily.values())
    wmape = round(sum(r["abs"] for r in daily.values()) / total, 4) if total else None
    return {
        "canteen_id": canteen_id,
        "days": days,
        "dish_models": count,
        "start_date": start.isoformat(),
        "end_date": end.isoformat(),
        "wmape": wmape,
        "meets_target": wmape <= 0.2 if total else None,
        "daily": [
            dict(date=d.isoformat(), **r, wmape=round(r["abs"] / r["actual"], 4) if r["actual"] else None)
            for d, r in daily.items()
        ],
        "note": "按餐次、档口、菜品回测，仅统计有历史成交的日期。",
    }
