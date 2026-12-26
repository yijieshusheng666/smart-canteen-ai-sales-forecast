from __future__ import annotations

import unicodedata
from sqlalchemy import func
from ..deps import ensure_canteen_scope
from sqlalchemy.orm import Session

from .. import config, models
from ..common import BizError, audit, paginate
from ..services.serializers import review_dict

SCORE_DIMS = ("口味", "分量", "温度", "性价比")


def normalize(text):
    return "".join(c for c in unicodedata.normalize("NFKC", text).casefold() if c.isalnum())


def words(db):
    policy = db.get(models.ModerationPolicy, 1)
    return policy.words if policy else list(config.SENSITIVE_WORDS)


def _filter_text(db, text: str) -> tuple[str, str]:
    content = normalize(text)
    if any(normalize(w) in content for w in words(db)):
        return text, "PENDING_REVIEW"
    return text, "APPROVED"


def _stall_for_review(db: Session, review: models.Review) -> str:
    order = db.get(models.OrderMain, review.order_id)
    if not order or not order.menu_id:
        return ""
    stalls = {i.stall_id for i in order.items if i.dish_id == review.dish_id}
    return "、".join(s.name for s in db.query(models.Stall).filter(models.Stall.id.in_(stalls)))


def create_review(db: Session, user: models.AppUser, order_id: int, dish_id: int,
                  score: dict, content: str, request) -> dict:
    order = db.get(models.OrderMain, order_id)
    if not order:
        raise BizError(40401, "订单不存在")
    if order.user_id != user.id:
        audit(db, user, "ACCESS_DENIED", "order", order_id, {"action": "review"}, request)
        db.commit()
        raise BizError(40304, "无权评价他人订单", http_status=403)
    if order.status != "COMPLETED":
        raise BizError(42227, "取餐完成后才可评价")
    if not any(i.dish_id == dish_id for i in order.items):
        raise BizError(40001, "该订单不包含此菜品")
    if db.query(models.Review).filter_by(order_id=order_id, dish_id=dish_id).first():
        raise BizError(40907, "该菜品已评价", http_status=409)
    if set(score.keys()) != set(SCORE_DIMS):
        raise BizError(40001, f"评分维度必须包含：{'、'.join(SCORE_DIMS)}")
    for dim in SCORE_DIMS:
        try:
            v = float(score[dim])
        except Exception:
            raise BizError(40001, "评分必须为数字")
        if not (1 <= v <= 5):
            raise BizError(40001, "评分取值范围为 1-5")
        score[dim] = round(v, 1)
    if len(content or "") > 500:
        raise BizError(40001, "评价内容不能超过 500 字")
    text, status = _filter_text(db, content or "")
    review = models.Review(order_id=order_id, dish_id=dish_id, score_json=score,
                           content=text, status=status)
    db.add(review)
    db.flush()
    audit(db, user, "REVIEW_CREATE", "review", review.id,
          {"order_id": order_id, "dish_id": dish_id, "status": status}, request)
    db.commit()
    db.refresh(review)
    data = review_dict(review)
    data["stall_name"] = _stall_for_review(db, review)
    return data


def list_reviews(db: Session, user: models.AppUser, page: int, size: int,
                 status: str | None = None, dish_id: int | None = None) -> dict:
    from .. import security
    is_admin = security.has_perm(user.role_mask, "review", write=True)
    q = db.query(models.Review)
    if is_admin:
        q = q.join(models.OrderMain, models.OrderMain.id == models.Review.order_id).filter(
            models.OrderMain.canteen_id == user.canteen_id)
    pending = q.filter(models.Review.status == "PENDING_REVIEW").count() if is_admin else 0
    approved = q.filter(models.Review.status == "APPROVED")
    if not is_admin:
        q = q.filter(models.Review.status == "APPROVED")
    elif status:
        q = q.filter(models.Review.status == status)
    if dish_id:
        q = q.filter(models.Review.dish_id == dish_id)

    def ser(r):
        data = review_dict(r)
        if is_admin:
            data["account"] = db.get(models.OrderMain, r.order_id).user.campus_uid
        if not is_admin and r.reply_status != "APPROVED":
            data["reply"] = ""
        data["stall_name"] = _stall_for_review(db, r)
        return data

    result = paginate(q.order_by(models.Review.created_at.desc(), models.Review.id.desc()), page, size, ser)

    # 按菜品汇总（FR-08-02）
    group = (
        approved.with_entities(models.Review.dish_id, models.Dish.name, func.count(models.Review.id))
        .join(models.Dish, models.Dish.id == models.Review.dish_id)
        .filter(models.Review.status == "APPROVED")
        .group_by(models.Review.dish_id, models.Dish.name)
        .all()
    )
    summary = []
    for did, name, count in group:
        total = 0.0
        rows = approved.filter(models.Review.dish_id == did).all()
        for r in rows:
            vals = list((r.score_json or {}).values())
            if vals:
                total += sum(vals) / len(vals)
        avg = round(total / count, 2) if count else 0
        summary.append({"dish_id": did, "dish_name": name, "count": count,
                        "avg_score": avg, "low": avg < config.REVIEW_LOW_SCORE})
    result["pending"] = pending
    result["summary"] = sorted(summary, key=lambda x: x["avg_score"])
    result["low_score_alerts"] = [s for s in result["summary"] if s["low"]]
    result["low_score_threshold"] = config.REVIEW_LOW_SCORE
    return result


def reply_review(db: Session, user: models.AppUser, review_id: int, content: str, request, decision=None) -> dict:
    review = db.get(models.Review, review_id)
    if not review:
        raise BizError(40401, "评价不存在")
    order = db.get(models.OrderMain, review.order_id)
    ensure_canteen_scope(user, order.canteen_id)
    if decision:
        review.status = decision
    if not decision and not (content or "").strip():
        raise BizError(40001, "回复内容不能为空")
    if len(content) > 500:
        raise BizError(40001, "回复内容不能超过 500 字")
    if content.strip():
        review.reply, review.reply_status = _filter_text(db, content)
    status = review.reply_status
    review.replied_by = user.id
    from ..common import now
    review.replied_at = now()
    audit(db, user, "REVIEW_REPLY", "review", review.id,
          {"reply_status": status, "decision": decision}, request)
    db.commit()
    db.refresh(review)
    data = review_dict(review)
    data["stall_name"] = _stall_for_review(db, review)
    return data
