from __future__ import annotations

from sqlalchemy import func
from sqlalchemy.orm import Session

from .. import config, models
from ..common import BizError, audit, paginate
from ..services.serializers import review_dict

SCORE_DIMS = ("口味", "分量", "温度", "性价比")


def _filter_text(text: str) -> tuple[str, str]:
    if any(w in (text or "") for w in config.SENSITIVE_WORDS):
        return text, "PENDING_REVIEW"
    return text, "APPROVED"


def _stall_for_review(db: Session, review: models.Review) -> str:
    order = db.get(models.OrderMain, review.order_id)
    if not order or not order.menu_id:
        return ""
    item = db.query(models.MenuItem).filter_by(menu_id=order.menu_id, dish_id=review.dish_id).first()
    return item.stall.name if item and item.stall else ""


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
    text, status = _filter_text(content or "")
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
    if not is_admin:
        q = q.filter(models.Review.status == "APPROVED")
    elif status:
        q = q.filter(models.Review.status == status)
    if dish_id:
        q = q.filter(models.Review.dish_id == dish_id)

    def ser(r):
        data = review_dict(r)
        data["stall_name"] = _stall_for_review(db, r)
        return data

    result = paginate(q.order_by(models.Review.id.desc()), page, size, ser)

    # 按菜品汇总（FR-08-02）
    group = (
        db.query(models.Review.dish_id, models.Dish.name, func.count(models.Review.id))
        .join(models.Dish, models.Dish.id == models.Review.dish_id)
        .filter(models.Review.status == "APPROVED")
        .group_by(models.Review.dish_id, models.Dish.name)
        .all()
    )
    summary = []
    for did, name, count in group:
        total = 0.0
        rows = db.query(models.Review).filter_by(dish_id=did, status="APPROVED").all()
        for r in rows:
            vals = list((r.score_json or {}).values())
            if vals:
                total += sum(vals) / len(vals)
        avg = round(total / count, 2) if count else 0
        summary.append({"dish_id": did, "dish_name": name, "count": count,
                        "avg_score": avg, "low": avg < config.REVIEW_LOW_SCORE})
    result["summary"] = sorted(summary, key=lambda x: x["avg_score"])
    result["low_score_alerts"] = [s for s in result["summary"] if s["low"]]
    result["low_score_threshold"] = config.REVIEW_LOW_SCORE
    return result


def reply_review(db: Session, user: models.AppUser, review_id: int, content: str, request) -> dict:
    review = db.get(models.Review, review_id)
    if not review:
        raise BizError(40401, "评价不存在")
    order = db.get(models.OrderMain, review.order_id)
    if user.canteen_id and order and user.canteen_id != order.canteen_id:
        raise BizError(40302, "超出本食堂数据范围", http_status=403)
    if not (content or "").strip():
        raise BizError(40001, "回复内容不能为空")
    if len(content) > 500:
        raise BizError(40001, "回复内容不能超过 500 字")
    text, status = _filter_text(content)
    review.reply = text
    review.reply_status = status
    review.replied_by = user.id
    from ..common import now
    review.replied_at = now()
    audit(db, user, "REVIEW_REPLY", "review", review.id,
          {"reply_status": status}, request)
    db.commit()
    db.refresh(review)
    data = review_dict(review)
    data["stall_name"] = _stall_for_review(db, review)
    return data
