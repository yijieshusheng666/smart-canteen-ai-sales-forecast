from __future__ import annotations

from fastapi import APIRouter, Depends, Query, Request
from sqlalchemy.orm import Session

from .. import models
from ..common import ok
from ..database import get_db
from ..deps import get_current_user, require_perm
from ..schemas import ReviewIn, ReviewReplyIn
from ..services import review_service

router = APIRouter(prefix="/api/reviews", tags=["评价"])


@router.post("")
def create_review(payload: ReviewIn, request: Request,
                  user: models.AppUser = Depends(get_current_user),
                  db: Session = Depends(get_db)):
    data = review_service.create_review(
        db, user, payload.order_id, payload.dish_id, payload.score, payload.content or "", request
    )
    return ok({"review": data})


@router.get("")
def list_reviews(page: int = Query(1, ge=1), size: int = Query(20, ge=1, le=100),
                 status: str | None = None, dish_id: int | None = None,
                 user: models.AppUser = Depends(get_current_user),
                 db: Session = Depends(get_db)):
    return ok(review_service.list_reviews(db, user, page, size, status, dish_id))


@router.post("/{review_id}/reply")
def reply(review_id: int, payload: ReviewReplyIn, request: Request,
          user: models.AppUser = Depends(require_perm("review", write=True)),
          db: Session = Depends(get_db)):
    data = review_service.reply_review(db, user, review_id, payload.content, request, payload.decision)
    return ok({"review": data})
