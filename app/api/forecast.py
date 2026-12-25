from __future__ import annotations

from datetime import date, timedelta

from fastapi import APIRouter, Depends, Query, Request
from sqlalchemy.orm import Session

from .. import config, models, security
from ..common import BizError, ok
from ..database import get_db
from ..deps import get_current_user
from ..schemas import ForecastAdjustIn, ForecastRunIn
from ..services import forecast_service
from ..services.serializers import forecast_task_dict

router = APIRouter(prefix="/api/forecasts", tags=["销量预测"])


def _require_forecast_view(user: models.AppUser):
    if not (security.has_perm(user.role_mask, "forecast", write=True)
            or security.has_perm(user.role_mask, "prep_plan")):
        raise BizError(40301, "无权限查看预测结果", http_status=403)


@router.get("")
def list_tasks(canteen_id: int, serve_date: date | None = None,
               user: models.AppUser = Depends(get_current_user),
               db: Session = Depends(get_db)):
    _require_forecast_view(user)
    q = db.query(models.ForecastTask).filter_by(canteen_id=canteen_id)
    if serve_date:
        q = q.filter_by(serve_date=serve_date)
    tasks = q.order_by(models.ForecastTask.id.desc()).limit(50).all()
    return ok({"tasks": [forecast_task_dict(db, t, with_results=False) for t in tasks]})


@router.get("/accuracy")
def accuracy(canteen_id: int,
             start_date: date | None = None, end_date: date | None = None,
             user: models.AppUser = Depends(get_current_user),
             db: Session = Depends(get_db)):
    if not (security.has_perm(user.role_mask, "forecast", write=True)
            or security.has_perm(user.role_mask, "reports")):
        raise BizError(40301, "无权限查看准确率", http_status=403)
    end = end_date or date.today()
    start = start_date or (end - timedelta(days=29))
    return ok(forecast_service.accuracy_report(db, canteen_id, start, end))


@router.post("/run")
def run_forecast(payload: ForecastRunIn, request: Request,
                 user: models.AppUser = Depends(get_current_user),
                 db: Session = Depends(get_db)):
    if not security.has_perm(user.role_mask, "forecast", write=True):
        raise BizError(40301, "无权限执行预测", http_status=403)
    if payload.meal_type not in config.MEAL_TYPES:
        raise BizError(40001, "餐次不合法")
    task = forecast_service.run_forecast(
        db, user, payload.canteen_id, payload.serve_date, payload.meal_type,
        payload.force_fallback, request,
    )
    return ok({"task": forecast_task_dict(db, task)})


@router.post("/backtest")
def backtest(canteen_id: int = Query(...), days: int = Query(30, ge=7, le=90),
             user: models.AppUser = Depends(get_current_user),
             db: Session = Depends(get_db)):
    if not security.has_perm(user.role_mask, "forecast", write=True):
        raise BizError(40301, "无权限执行回测", http_status=403)
    return ok(forecast_service.backtest(db, canteen_id, days))


@router.get("/{task_id}")
def get_forecast(task_id: int,
                 user: models.AppUser = Depends(get_current_user),
                 db: Session = Depends(get_db)):
    _require_forecast_view(user)
    task = db.get(models.ForecastTask, task_id)
    if not task:
        raise BizError(40401, "预测任务不存在")
    return ok({"task": forecast_task_dict(db, task)})


@router.post("/{task_id}/adjust")
def adjust_forecast(task_id: int, payload: ForecastAdjustIn, request: Request,
                    user: models.AppUser = Depends(get_current_user),
                    db: Session = Depends(get_db)):
    if not security.has_perm(user.role_mask, "forecast", write=True):
        raise BizError(40301, "无权限调整预测值", http_status=403)
    result = forecast_service.adjust_forecast(
        db, user, task_id, payload.dish_id, payload.adjusted_qty, payload.reason, request
    )
    return ok({"result": {
        "id": result.id,
        "dish_id": result.dish_id,
        "pred_qty": result.pred_qty,
        "adjusted_qty": result.adjusted_qty,
        "adjust_reason": result.adjust_reason,
    }})
