from __future__ import annotations

from fastapi import APIRouter, Depends, Request
from sqlalchemy.orm import Session

from .. import models
from ..common import require_idempotency_key, run_idempotent
from ..database import get_db
from ..deps import require_perm
from ..schemas import OfflineSyncIn, PickupVerifyIn
from ..services import pickup_service

router = APIRouter(prefix="/api/pickup", tags=["取餐核销"])


@router.post("/verify")
def verify(payload: PickupVerifyIn, request: Request,
           user: models.AppUser = Depends(require_perm("pickup_verify", write=True)),
           db: Session = Depends(get_db)):
    key = require_idempotency_key(request)

    def action():
        return pickup_service.verify_pickup(db, user, payload, request)

    return run_idempotent(db, key, f"POST /api/pickup/verify:{payload.pickup_code}", action, user)


@router.post("/offline-sync")
def offline_sync(payload: OfflineSyncIn, request: Request,
                 user: models.AppUser = Depends(require_perm("pickup_verify", write=True)),
                 db: Session = Depends(get_db)):
    key = require_idempotency_key(request)

    def action():
        return pickup_service.offline_sync(db, user, payload, request)

    return run_idempotent(db, key, f"POST /api/pickup/offline-sync:{payload.terminal_id}", action, user)
