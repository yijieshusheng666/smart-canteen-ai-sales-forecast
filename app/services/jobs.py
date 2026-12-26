"""Durable training/backtest queue. A stopped worker can resume the running job."""

import logging
from threadpoolctl import threadpool_limits

from .. import models
from ..common import BizError, now
from ..database import SessionLocal, singleton, lock_writes
from . import forecast_service


def serialize(job):
    return {
        "id": job.id,
        "kind": job.kind,
        "status": job.status,
        "result": job.result,
        "canteen_id": job.canteen_id,
        "created_at": job.created_at,
        "finished_at": job.finished_at,
    }


def enqueue(db, cid, kind, days=None):
    lock_writes(db)
    job = (
        db.query(models.ModelJob)
        .filter_by(canteen_id=cid, kind=kind, days=days)
        .filter(models.ModelJob.status.in_(("RUNNING", "QUEUED")))
        .first()
    )
    if not job:
        job = models.ModelJob(canteen_id=cid, kind=kind, days=days)
        db.add(job)
    db.commit()
    return job


def process_next():
    with singleton("model-worker") as acquired, SessionLocal() as db:
        if not acquired:
            return False
        job = (
            db.query(models.ModelJob)
            .filter(models.ModelJob.status.in_(("RUNNING", "QUEUED")))
            .order_by(models.ModelJob.id)
            .first()
        )
        if not job:
            return False
        job.status = "RUNNING"
        db.commit()
        try:
            # Import before applying the OpenMP limit.
            from sklearn.ensemble import HistGradientBoostingRegressor  # noqa: F401

            with threadpool_limits(limits=1):
                if job.kind == "TRAIN":
                    result = {"version": forecast_service.train_models(db, job.canteen_id)}
                else:
                    result = forecast_service.backtest(db, job.canteen_id, job.days)
            job.result = result
            job.status = "SUCCESS"
        except Exception as exc:
            db.rollback()
            logging.exception("model job %s failed", job.id)
            job.status = "FAILED"
            job.result = {
                "error": exc.message if isinstance(exc, BizError) else "模型任务失败，请查看工作进程日志"
            }
        job.finished_at = now()
        db.commit()
        return True
