from __future__ import annotations

import logging
import threading
import time
from datetime import date, datetime

from . import config, models
from .common import now
from .database import SessionLocal, singleton
from .services import forecast_service, menu_service, order_service, reconcile_service

logger = logging.getLogger("smart_canteen.scheduler")


def tick(db) -> dict:
    with singleton("scheduler") as acquired:
        if not acquired:
            return {"skipped": True}
        return _tick(db)


def _tick(db):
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
            ).filter(models.ForecastTask.status == "SUCCESS", models.ForecastTask.started_at >= menu.cutoff_at).first()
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
            if not (db.get(models.Canteen, cid).rules or {}).get("auto_settle", True):
                continue
            try:
                result = reconcile_service.run_reconciliation(db, None, cid, today, None)
                stats["settled"] += result.get("menus_settled", 0)
            except Exception as exc:
                db.rollback()
                logger.warning("auto reconcile failed: %s", exc)
    from datetime import timedelta
    db.query(models.LoginSession).filter(
        models.LoginSession.last_activity <= now() - timedelta(minutes=config.SESSION_IDLE_MINUTES)
    ).delete()
    db.commit()
    return stats


class BackgroundScheduler:
    def __init__(self, interval: int = 15):
        self.interval = interval
        self._stop = threading.Event()
        self._thread: threading.Thread | None = None

    @property
    def running(self):
        return bool(self._thread and self._thread.is_alive())

    def start(self):
        if self._thread and self._thread.is_alive():
            return
        self._stop.clear()
        self._thread = threading.Thread(target=self._run, name="smart-canteen-scheduler", daemon=True)
        self._thread.start()
        self._models = threading.Thread(target=self._process_jobs, name="model-worker", daemon=True)
        self._models.start()
        logger.info("scheduler started, interval=%ss", self.interval)

    def stop(self):
        self._stop.set()
        if self._thread:
            self._thread.join(timeout=3)
        logger.info("scheduler stopped")

    def _process_jobs(self):
        from .services.jobs import process_next
        while not self._stop.wait(2):
            try:
                process_next()
            except Exception:
                logger.exception("model queue failed")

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


if __name__ == "__main__":
    from .database import init_db
    config.validate_config()
    with singleton("startup", wait=True) as acquired:
        if not acquired:
            raise RuntimeError("数据库初始化超时")
        init_db()
    scheduler.start()
    try:
        while scheduler.running:
            time.sleep(2)
    finally:
        scheduler.stop()
