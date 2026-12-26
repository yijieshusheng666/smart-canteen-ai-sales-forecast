from fastapi import APIRouter, Depends, Request
from sqlalchemy.orm import Session

from .. import models
from ..common import BizError, audit, ok, rules_for
from ..database import get_db, lock_writes
from ..deps import require_perm, get_current_user
from ..security import roles_from_mask
from ..schemas import CanteenRules, ModerationIn, SupplierIn
from ..services import review_service

router = APIRouter(prefix="/api", tags=["运营设置"])


def _canteen(canteen_id: int | None = None, user=Depends(get_current_user), db: Session = Depends(get_db)):
    roles = roles_from_mask(user.role_mask)
    cid = canteen_id or user.canteen_id
    if "SYS_ADMIN" not in roles and ("CANTEEN_ADMIN" not in roles or user.canteen_id != cid):
        raise BizError(40302, "超出本食堂数据范围", http_status=403)
    canteen = db.get(models.Canteen, cid) if cid else None
    if not canteen:
        raise BizError(40401, "食堂不存在")
    return canteen


manager = Depends(_canteen)
system = Depends(require_perm("system_config", write=True))
buyer = Depends(require_perm("inventory_purchase", write=True))


@router.get("/canteen-rules")
def get_rules(canteen=manager):
    return ok(rules_for(canteen))


@router.put("/canteen-rules")
def save_rules(
    payload: CanteenRules,
    request: Request,
    canteen=manager,
    user=Depends(get_current_user),
    db: Session = Depends(get_db),
):
    before = rules_for(canteen)
    canteen.rules = payload.model_dump()
    audit(
        db, user, "RULES_CHANGE", "canteen", canteen.id, {"before": before, "after": canteen.rules}, request
    )
    db.commit()
    return ok(canteen.rules)


@router.get("/moderation")
def moderation(user=system, db: Session = Depends(get_db)):
    return ok({"words": review_service.words(db)})


@router.put("/moderation")
def update_moderation(payload: ModerationIn, request: Request, user=system, db: Session = Depends(get_db)):
    words = list(dict.fromkeys(w.strip() for w in payload.words))
    if not all(review_service.normalize(w) for w in words):
        raise BizError(40001, "词条必须包含文字或数字")
    db.merge(models.ModerationPolicy(id=1, words=words))
    audit(db, user, "MODERATION_CHANGE", "moderation_policy", 1, {"count": len(words)}, request)
    db.commit()
    return ok({"words": words})


def supplier_dict(row):
    return {
        "id": row.id,
        "name": row.name,
        "contact": row.contact,
        "active": row.active,
        "material_ids": [m.id for m in row.materials],
    }


@router.get("/suppliers")
def list_suppliers(user=buyer, db: Session = Depends(get_db)):
    rows = db.query(models.Supplier).filter_by(canteen_id=user.canteen_id).order_by(models.Supplier.id)
    return ok({"suppliers": [supplier_dict(s) for s in rows]})


@router.post("/suppliers")
@router.put("/suppliers/{supplier_id}")
def save_supplier(
    payload: SupplierIn,
    request: Request,
    supplier_id: int | None = None,
    user=buyer,
    db: Session = Depends(get_db),
):
    lock_writes(db)
    q = db.query(models.Supplier).filter_by(canteen_id=user.canteen_id)
    row = (
        q.filter_by(id=supplier_id).first()
        if supplier_id is not None
        else models.Supplier(canteen_id=user.canteen_id)
    )
    if not row:
        raise BizError(40401, "供应商不存在")
    name = payload.name.strip()
    if not name or q.filter(models.Supplier.name == name, models.Supplier.id != row.id).first():
        raise BizError(40001, "供应商名称为空或已存在")
    materials = db.query(models.Material).filter(models.Material.id.in_(payload.material_ids)).all()
    if len(materials) != len(set(payload.material_ids)):
        raise BizError(40001, "原料不存在")
    row.name, row.contact, row.active = name, payload.contact.strip(), payload.active
    row.materials = materials
    db.add(row)
    db.flush()
    audit(db, user, "SUPPLIER_SAVE", "supplier", row.id, {"active": row.active}, request)
    db.commit()
    return ok(supplier_dict(row))
