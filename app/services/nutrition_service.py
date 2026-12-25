from __future__ import annotations

from sqlalchemy.orm import Session

from .. import models
from ..common import BizError, audit
from ..services.serializers import nutrition_dict


def recompute_nutrition(db: Session, dish_id: int, recipe: list[dict]) -> models.DishNutrition:
    """按配方与食物成分表自动计算每份营养，过敏原由原料属性推导。"""
    normalized = []
    seen = set()
    for item in recipe:
        try:
            mid = int(item.get("material_id"))
            qty = float(item.get("qty_per_serving", 0))
        except Exception:
            raise BizError(40001, "配方项格式错误")
        if mid in seen:
            raise BizError(40001, "同一原料不可重复添加")
        if qty <= 0:
            raise BizError(40001, "原料用量必须大于零")
        material = db.get(models.Material, mid)
        if not material:
            raise BizError(40401, f"原料 {mid} 不存在")
        seen.add(mid)
        normalized.append({"material_id": mid, "qty_per_serving": round(qty, 3)})

    calories = protein = fat = carb = sodium = 0.0
    allergens: set[str] = set()
    for item in normalized:
        m = db.get(models.Material, item["material_id"])
        grams = float(item["qty_per_serving"]) * 1000.0  # 以 kg/L 计，按 1:1 折算重量
        factor = grams / 100.0
        calories += (m.calories_100 or 0) * factor
        protein += (m.protein_100 or 0) * factor
        fat += (m.fat_100 or 0) * factor
        carb += (m.carb_100 or 0) * factor
        sodium += (m.sodium_100 or 0) * factor
        for a in (m.allergens or []):
            allergens.add(a)

    row = db.query(models.DishNutrition).filter_by(dish_id=dish_id).first()
    if not row:
        row = models.DishNutrition(dish_id=dish_id)
        db.add(row)
        db.flush()
    row.recipe_json = normalized
    row.calories = round(calories, 1)
    row.protein = round(protein, 1)
    row.fat = round(fat, 1)
    row.carb = round(carb, 1)
    row.sodium = round(sodium, 1)
    row.allergens = sorted(allergens)
    return row


def update_nutrition(db: Session, user: models.AppUser, dish_id: int, recipe: list[dict], request) -> dict:
    dish = db.get(models.Dish, dish_id)
    if not dish:
        raise BizError(40401, "菜品不存在")
    before = nutrition_dict(dish.nutrition)
    row = recompute_nutrition(db, dish_id, recipe)
    audit(db, user, "NUTRITION_UPDATE", "dish", dish_id,
          {"before": before, "after": {"recipe": row.recipe_json, "allergens": row.allergens,
                                       "calories": row.calories}}, request)
    db.commit()
    db.refresh(row)
    return {
        "dish_id": dish_id,
        "nutrition": nutrition_dict(row),
        "allergen_covered": bool(row.allergens) or not row.recipe_json,
        "recipe_covered": bool(row.recipe_json),
    }
