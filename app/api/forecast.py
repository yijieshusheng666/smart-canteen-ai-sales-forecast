from __future__ import annotations

from datetime import date, timedelta

from fastapi import APIRouter, Depends, Query, Request
from sqlalchemy.orm import Session

from .. import config, models, security
from ..common import BizError, ok
from ..database import get_db
from ..deps import get_current_user, ensure_canteen_scope, require_perm
from ..schemas import ForecastAdjustIn, ForecastRunIn
from ..services import forecast_service, jobs
from ..services.serializers import forecast_task_dict

router = APIRouter(prefix="/api/forecasts", tags=["销量预测"])


def _scope_stall(user):
    roles = set(security.roles_from_mask(user.role_mask))
    return user.stall_id if "PREP" in roles and not roles & {"CANTEEN_ADMIN", "STOREKEEPER"} else None


def _require_forecast_view(user: models.AppUser):
    if not (security.has_perm(user.role_mask, "forecast", write=True)
            or security.has_perm(user.role_mask, "prep_plan")):
        raise BizError(40301, "无权限查看预测结果", http_status=403)


@router.get("")
def list_tasks(canteen_id: int, serve_date: date | None = None,
               user: models.AppUser = Depends(get_current_user),
               db: Session = Depends(get_db)):
    _require_forecast_view(user)
    ensure_canteen_scope(user, canteen_id)
    q = db.query(models.ForecastTask).filter_by(canteen_id=canteen_id)
    if serve_date:
        q = q.filter_by(serve_date=serve_date)
    tasks = q.order_by(models.ForecastTask.id.desc()).limit(50).all()
    return ok({"tasks": [forecast_task_dict(db, t, with_results=False, stall_id=_scope_stall(user)) for t in tasks]})


@router.get("/accuracy")
def accuracy(canteen_id: int, meal_type: str | None = None,
             start_date: date | None = None, end_date: date | None = None,
             user: models.AppUser = Depends(get_current_user),
             db: Session = Depends(get_db)):
    if not (security.has_perm(user.role_mask, "forecast", write=True)
            or security.has_perm(user.role_mask, "reports")):
        raise BizError(40301, "无权限查看准确率", http_status=403)
    if not set(security.roles_from_mask(user.role_mask)) & {"SYS_ADMIN", "NUTRITIONIST"}:
        ensure_canteen_scope(user, canteen_id)
    end = end_date or date.today()
    start = start_date or (end - timedelta(days=29))
    return ok(forecast_service.accuracy_report(db, canteen_id, start, end, meal_type, _scope_stall(user)))


@router.post("/run")
def run_forecast(payload: ForecastRunIn, request: Request,
                 user: models.AppUser = Depends(get_current_user),
                 db: Session = Depends(get_db)):
    if not security.has_perm(user.role_mask, "forecast", write=True):
        raise BizError(40301, "无权限执行预测", http_status=403)
    ensure_canteen_scope(user, payload.canteen_id)
    if payload.meal_type not in config.MEAL_TYPES:
        raise BizError(40001, "餐次不合法")
    task = forecast_service.run_forecast(
        db, user, payload.canteen_id, payload.serve_date, payload.meal_type,
        payload.force_fallback, request,
    )
    return ok({"task": forecast_task_dict(db, task)})


@router.post("/backtest", status_code=202)
def backtest(canteen_id: int = Query(...), days: int = Query(30, ge=7, le=90),
             user: models.AppUser = Depends(get_current_user),
             db: Session = Depends(get_db)):
    if not security.has_perm(user.role_mask, "forecast", write=True):
        raise BizError(40301, "无权限执行回测", http_status=403)
    ensure_canteen_scope(user, canteen_id)
    return ok(jobs.serialize(jobs.enqueue(db, canteen_id, "BACKTEST", days)))


@router.post("/train", status_code=202)
def train(canteen_id: int, user=Depends(require_perm("forecast", write=True)), db: Session = Depends(get_db)):
    ensure_canteen_scope(user, canteen_id)
    return ok(jobs.serialize(jobs.enqueue(db, canteen_id, "TRAIN")))


@router.get("/jobs")
def list_jobs(user=Depends(require_perm("forecast")), db: Session = Depends(get_db)):
    rows = db.query(models.ModelJob).filter_by(canteen_id=user.canteen_id).order_by(models.ModelJob.id.desc())
    return ok({"jobs": [jobs.serialize(j) for j in rows.limit(20)]})


@router.get("/jobs/{job_id}")
def get_job(job_id: int, user=Depends(require_perm("forecast")), db: Session = Depends(get_db)):
    job = db.get(models.ModelJob, job_id)
    if not job:
        raise BizError(40401, "任务不存在")
    ensure_canteen_scope(user, job.canteen_id)
    return ok(jobs.serialize(job))


@router.get("/{task_id}")
def get_forecast(task_id: int,
                 user: models.AppUser = Depends(get_current_user),
                 db: Session = Depends(get_db)):
    _require_forecast_view(user)
    task = db.get(models.ForecastTask, task_id)
    if not task:
        raise BizError(40401, "预测任务不存在")
    ensure_canteen_scope(user, task.canteen_id)
    return ok({"task": forecast_task_dict(db, task, stall_id=_scope_stall(user))})


@router.post("/{task_id}/adjust")
def adjust_forecast(task_id: int, payload: ForecastAdjustIn, request: Request,
                    user: models.AppUser = Depends(get_current_user),
                    db: Session = Depends(get_db)):
    if not security.has_perm(user.role_mask, "forecast", write=True):
        raise BizError(40301, "无权限调整预测值", http_status=403)
    result = forecast_service.adjust_forecast(
        db, user, task_id, payload.dish_id, payload.adjusted_qty, payload.reason, request, payload.stall_id
    )
    return ok({"result": {
        "id": result.id,
        "dish_id": result.dish_id,
        "pred_qty": result.pred_qty,
        "adjusted_qty": result.adjusted_qty,
        "adjust_reason": result.adjust_reason,
    }})


@router.get("/analysis/overview")
def overview(serve_date: date, meal_type: str, user=Depends(require_perm("forecast")),
             db: Session = Depends(get_db)):
    cid = user.canteen_id
    end = min(date.today(), serve_date) - timedelta(days=1)
    sales = forecast_service.load_sales(db, cid, end + timedelta(days=1))
    history = {k: h for k, h in sales.items() if k[0] == meal_type}
    # Compare the four-week weekday baseline with actual sales, using prior days only.
    trend = []
    for offset in range(13, -1, -1):
        day = end - timedelta(days=offset)
        actual = sum(h[day].qty for h in history.values() if day in h)
        samples = [sum(h[d].qty for h in history.values() if d in h)
                   for d in (day - timedelta(days=7 * i) for i in range(1, 5))]
        if actual or any(samples):
            trend.append({"date": day, "actual": actual, "pred": sum(samples) / 4,
                          "lower": min(samples), "upper": max(samples)})
    menu = db.query(models.Menu).filter_by(canteen_id=cid, serve_date=serve_date, meal_type=meal_type).first()
    units = {}
    for item in menu.items if menu else []:
        unit = (meal_type, item.stall_id, item.dish_id)
        h = history.get(unit, {})
        units[f"{item.stall_id}-{item.dish_id}"] = {
            "days": len(h), "cold": len(h) < config.COLD_START_DAYS,
            "mean": round(sum(v.qty for v in list(h.values())[-28:]) / min(len(h), 28), 1) if h else None}
    try:
        registry = forecast_service.list_models()
    except RuntimeError:
        registry = {}
    version = registry.get("active", {}).get(str(cid))
    entry = next((m for m in registry.get("versions", []) if m["version"] == version), None)
    if entry and entry.get("schema") != 2:
        entry = None
    weights = {}
    if entry:
        for key, model in entry["dishes"].items():
            if key.startswith(meal_type + "_"):
                for name, score in model.get("importance", {}).items():
                    weights[name] = weights.get(name, 0) + score
    total = sum(weights.values())
    weights = {name: round(score / total, 4) for name, score in weights.items()} if total else {}
    return ok({"importance": weights, "trend": trend, "units": units, "weather": forecast_service.weather_for(serve_date),
               "calendar": forecast_service.calendar_features(serve_date),
               "version": entry["version"] if entry else None,
               "wmape": entry["avg_wmape"] if entry else None})
