from __future__ import annotations

import logging
import threading
import time
from datetime import date, datetime

from . import config, models
from .common import now
from .database import SessionLocal
from .services import forecast_service, menu_service, order_service, reconcile_service

logger = logging.getLogger("smart_canteen.scheduler")


def tick(db) -> dict:
    stats = {
        "closed_orders": order_service.close_expired_orders(db),
        "menus_advanced": 0,
        "forecast_started": 0,
        "no_show": 0,
        "settled": 0,
    }
    today = date.today()
    menus = db.query(models.Menu).filter(models.Menu.serve_date >= today).all()
    for menu in menus:
        if menu_service.advance_menu_status(db, menu):
            stats["menus_advanced"] += 1
        if menu.status == "CUTOFF":
            existing = db.query(models.ForecastTask).filter_by(
                canteen_id=menu.canteen_id, serve_date=menu.serve_date, meal_type=menu.meal_type
            ).first()
            if not existing:
                try:
                    forecast_service.run_forecast(
                        db, None, menu.canteen_id, menu.serve_date, menu.meal_type, False, None
                    )
                    stats["forecast_started"] += 1
                except Exception as exc:  # 预测失败不阻塞其他定时任务
                    db.rollback()
                    logger.warning("auto forecast failed: %s", exc)
    db.commit()

    stats["no_show"] = order_service.mark_no_shows(db)

    # 当日营业结束自动对账（SRS 4.2 结算对账）
    try:
        settle_at = datetime.strptime(config.AUTO_SETTLE_TIME, "%H:%M").time()
    except ValueError:
        settle_at = datetime.strptime("22:00", "%H:%M").time()
    if now().time() >= settle_at:
        menus = db.query(models.Menu).filter(
            models.Menu.serve_date == today,
            models.Menu.status.in_(("PREPARING", "SERVING", "FORECASTING", "CUTOFF")),
        ).all()
        canteens = {m.canteen_id for m in menus}
        for cid in canteens:
            try:
                result = reconcile_service.run_reconciliation(db, None, cid, today, None)
                stats["settled"] += result.get("menus_settled", 0)
            except Exception as exc:
                db.rollback()
                logger.warning("auto reconcile failed: %s", exc)
    return stats


class BackgroundScheduler:
    def __init__(self, interval: int = 15):
        self.interval = interval
        self._stop = threading.Event()
        self._thread: threading.Thread | None = None

    def start(self):
        if self._thread and self._thread.is_alive():
            return
        self._thread = threading.Thread(target=self._run, name="smart-canteen-scheduler", daemon=True)
        self._thread.start()
        logger.info("scheduler started, interval=%ss", self.interval)

    def stop(self):
        self._stop.set()
        if self._thread:
            self._thread.join(timeout=3)
        logger.info("scheduler stopped")

    def _run(self):
        while not self._stop.wait(self.interval):
            db = SessionLocal()
            try:
                tick(db)
            except Exception as exc:
                db.rollback()
                logger.exception("scheduler tick failed: %s", exc)
            finally:
                db.close()


scheduler = BackgroundScheduler(config.SCHEDULER_INTERVAL_SECONDS)
