from __future__ import annotations

from datetime import date

from fastapi import APIRouter, Depends, Query, Request
from sqlalchemy.orm import Session

from .. import models, security
from ..common import BizError, ok, require_idempotency_key, run_idempotent
from ..database import get_db
from ..deps import ensure_canteen_scope, require_perm
from ..schemas import PurchaseList, OutboundIn, PrepPlanIn, PurchaseSubmitIn, WasteIn
from ..services import prep_service
from ..services.serializers import menu_item_dict, prep_plan_dict

router = APIRouter(prefix="/api", tags=["备餐与库存"])


@router.post("/prep-plans")
def generate_prep_plans(payload: PrepPlanIn, request: Request,
                        user: models.AppUser = Depends(require_perm("prep_plan", write=True)),
                        db: Session = Depends(get_db)):
    key = require_idempotency_key(request)

    def action():
        data = prep_service.generate_prep_plans(db, user, payload.menu_id, payload.confirm, request)
        return {
            "menu_id": data["menu_id"],
            "status": data["status"],
            "confirmed": data["confirmed"],
            "plan_count": data["plan_count"],
            "plans": [prep_plan_dict(p) for p in data["plans"]],
            "material_requirements": data["material_requirements"],
            "dishes_without_recipe": data["dishes_without_recipe"],
        }

    return run_idempotent(db, key, f"POST /api/prep-plans:{payload.menu_id}:{payload.confirm}", action, user)


@router.get("/prep-plans")
def list_prep_plans(menu_id: int,
                    user: models.AppUser = Depends(require_perm("prep_plan")),
                    db: Session = Depends(get_db)):
    menu = db.get(models.Menu, menu_id)
    if not menu:
        raise BizError(40401, "菜单不存在")
    ensure_canteen_scope(user, menu.canteen_id)
    stall_id = user.stall_id if "PREP" in security.roles_from_mask(user.role_mask) and user.stall_id else None
    plans = prep_service.list_prep_plans(db, menu_id, stall_id)
    orders = db.query(models.OrderMain).filter_by(menu_id=menu_id)
    if stall_id:
        orders = orders.filter(models.OrderMain.items.any(models.OrderItem.stall_id == stall_id))
    waiting = orders.filter(models.OrderMain.status.in_(("PAID", "PREPARING", "READY"))).count()
    completed = orders.filter_by(status="COMPLETED").count()
    requirements, lacking = prep_service._material_requirements(db, plans, confirmed_only=True)
    return ok({
        "menu_id": menu_id,
        "menu_status": menu.status, "waiting": waiting, "completed": completed,
        "plans": [prep_plan_dict(p) for p in plans],
        "material_requirements": requirements,
        "dishes_without_recipe": lacking,
    })


@router.post("/inventory/outbound")
def outbound(payload: OutboundIn, request: Request,
             user: models.AppUser = Depends(require_perm("inventory_purchase", write=True)),
             db: Session = Depends(get_db)):
    key = require_idempotency_key(request)

    def action():
        return prep_service.outbound_for_menu(db, user, payload.menu_id, request)

    return run_idempotent(db, key, f"POST /api/inventory/outbound:{payload.menu_id}", action, user)


@router.get("/inventory/alerts")
def inventory_alerts(user: models.AppUser = Depends(require_perm("inventory_purchase")),
                     db: Session = Depends(get_db)):
    rows = prep_service.inventory_alerts(db, user.canteen_id)
    return ok({"alerts": rows, "count": len(rows)})


@router.get("/inventory/batches")
def inventory_batches(material_id: int | None = None,
                      user: models.AppUser = Depends(require_perm("inventory_purchase")),
                      db: Session = Depends(get_db)):
    q = db.query(models.InventoryBatch).filter_by(canteen_id=user.canteen_id)
    if material_id:
        q = q.filter_by(material_id=material_id)
    rows = q.order_by(models.InventoryBatch.inbound_at.asc()).limit(500).all()
    return ok({"batches": [{
        "id": b.id, "material_id": b.material_id,
        "material_name": b.material.name if b.material else "",
        "batch_no": b.batch_no, "qty": round(b.qty or 0, 3), "unit": b.unit,
        "inbound_at": b.inbound_at.isoformat(timespec="seconds") if b.inbound_at else None,
        "expire_at": b.expire_at.isoformat(timespec="seconds") if b.expire_at else None,
    } for b in rows]})


@router.get("/purchase-suggestions")
def purchase_suggestions(canteen_id: int | None = None,
                         user: models.AppUser = Depends(require_perm("inventory_purchase")),
                         db: Session = Depends(get_db)):
    cid = canteen_id or user.canteen_id
    if not cid:
        raise BizError(40001, "缺少食堂参数")
    ensure_canteen_scope(user, cid)
    suggestions = prep_service.build_purchase_suggestions(db, cid)
    stock_map = prep_service.material_stock_map(db, cid)
    rows = []
    for s in suggestions:
        material = s.material
        rows.append({
            "id": s.id,
            "material_id": s.material_id,
            "material_name": material.name if material else "",
            "unit": material.unit if material else "",
            "category": material.category if material else "",
            "supplier": (s.basis_json or {}).get("supplier", ""),
            "suggest_qty": round(s.suggest_qty or 0, 3),
            "current_stock": round(stock_map.get(s.material_id, 0), 3),
            "basis": s.basis_json or {},
            "status": s.status,
        })
    return ok({"canteen_id": cid, "suggestions": rows,
               "note": "建议数量综合当前库存、在途采购与未来三日预测需求；系统不直接向供应商下单。"})


@router.post("/purchase-suggestions/{suggestion_id}/submit")
def submit_purchase(suggestion_id: int, payload: PurchaseSubmitIn, request: Request,
                    user: models.AppUser = Depends(require_perm("inventory_purchase", write=True)),
                    db: Session = Depends(get_db)):
    row = prep_service.submit_purchase_suggestion(db, user, suggestion_id, payload.qty, request)
    db.commit()
    return ok({"id": row.id, "status": row.status, "qty": row.suggest_qty})


@router.post("/purchase-suggestions/submit-list")
def purchase_list(payload: PurchaseList, request: Request,
                  user=Depends(require_perm("inventory_purchase", write=True)), db: Session = Depends(get_db)):
    def submit():
        for line in payload.items:
            prep_service.submit_purchase_suggestion(db, user, line.id, line.qty, request, line.unit_price)
        return {"count": len(payload.items)}
    return run_idempotent(db, require_idempotency_key(request), "purchase-list", submit, user)


@router.post("/waste-records")
def create_waste(payload: WasteIn, request: Request,
                 user: models.AppUser = Depends(require_perm("waste", write=True)),
                 db: Session = Depends(get_db)):
    data = prep_service.record_waste(
        db, user, payload.menu_item_id, payload.leftover_qty, payload.leftover_weight, request
    )
    return ok(data)


@router.get("/waste-records")
def list_waste(serve_date: date | None = None, canteen_id: int | None = None,
               user: models.AppUser = Depends(require_perm("waste", write=True)),
               db: Session = Depends(get_db)):
    q = db.query(models.WasteRecord).join(
        models.MenuItem, models.MenuItem.id == models.WasteRecord.menu_item_id
    ).join(models.Menu, models.Menu.id == models.MenuItem.menu_id)
    if serve_date:
        q = q.filter(models.Menu.serve_date == serve_date)
    ensure_canteen_scope(user, canteen_id or user.canteen_id)
    q = q.filter(models.Menu.canteen_id == user.canteen_id)
    if user.stall_id:
        q = q.filter(models.MenuItem.stall_id == user.stall_id)
    rows = q.order_by(models.WasteRecord.id.desc()).limit(500).all()
    return ok({"records": [{
        "id": w.id,
        "menu_item_id": w.menu_item_id,
        "dish_id": w.menu_item.dish_id,
        "dish_name": w.menu_item.dish.name if w.menu_item and w.menu_item.dish else "",
        "stall_name": w.menu_item.stall.name if w.menu_item and w.menu_item.stall else "",
        "leftover_qty": w.leftover_qty,
        "leftover_weight": w.leftover_weight,
        "recorded_by": w.recorded_by,
        "created_at": w.created_at.isoformat(timespec="seconds") if w.created_at else None,
    } for w in rows]})


@router.post("/menu-items/{item_id}/prepare")
def prepare(item_id: int, request: Request, qty: int = Query(ge=0),
            user=Depends(require_perm("waste", write=True)), db: Session = Depends(get_db)):
    from ..common import audit
    from ..deps import ensure_stall_scope
    from ..database import lock_writes
    lock_writes(db)
    item = db.get(models.MenuItem, item_id)
    if not item:
        raise BizError(40401, "菜单项不存在")
    ensure_canteen_scope(user, item.menu.canteen_id)
    if "CANTEEN_ADMIN" not in security.roles_from_mask(user.role_mask):
        ensure_stall_scope(user, item.stall_id)
    if item.menu.status not in ("PREPARING", "SERVING"):
        raise BizError(42222, "请先确认备餐计划")
    item.prepared_qty = qty
    audit(db, user, "PREP_PROGRESS", "menu_item", item_id, {"qty": qty}, request)
    db.commit()
    return ok(menu_item_dict(item))
