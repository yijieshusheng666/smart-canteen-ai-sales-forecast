"""数据实体。

表名与关键字段严格对应 SRS 表 6-1；表 6-1 明确「下表列出核心表及其关键字段，
完整字段定义、索引与约束在数据库设计文档中给出」，因此为实现文档功能所必需的
非关键字段（如订单备注、菜单外键、支付流水等）在此补充，并在 README 中列明。
"""
from __future__ import annotations

from datetime import datetime

from sqlalchemy import (
    JSON, Boolean, Column, Date, DateTime, Float, ForeignKey, Integer, String, Text,
    UniqueConstraint,
)
from sqlalchemy.orm import relationship

from .database import Base
from .money import Money


class Canteen(Base):
    __tablename__ = "canteen"
    id = Column(Integer, primary_key=True)
    name = Column(String(64), nullable=False)
    campus_id = Column(String(32), nullable=False)
    open_hours = Column(JSON, default=dict)
    status = Column(String(16), default="ACTIVE")
    rules = Column(JSON, default=dict)
    stalls = relationship("Stall", back_populates="canteen")


class Stall(Base):
    __tablename__ = "stall"
    id = Column(Integer, primary_key=True)
    canteen_id = Column(Integer, ForeignKey("canteen.id"), nullable=False)
    name = Column(String(64), nullable=False)
    capacity_per_hour = Column(Integer, default=120)
    status = Column(String(16), default="ACTIVE")
    canteen = relationship("Canteen", back_populates="stalls")


class Dish(Base):
    __tablename__ = "dish"
    id = Column(Integer, primary_key=True)
    name = Column(String(64), nullable=False)
    category = Column(String(32), nullable=False)
    price = Column(Money, nullable=False)
    image_url = Column(String(256), default="")
    taste_tags = Column(JSON, default=list)
    status = Column(String(16), default="ACTIVE")  # ACTIVE / INACTIVE
    nutrition = relationship("DishNutrition", back_populates="dish", uselist=False)


class DishNutrition(Base):
    __tablename__ = "dish_nutrition"
    id = Column(Integer, primary_key=True)
    dish_id = Column(Integer, ForeignKey("dish.id"), unique=True, nullable=False)
    recipe_json = Column(JSON, default=list)  # [{material_id, qty_per_serving}]
    calories = Column(Float, default=0)
    protein = Column(Float, default=0)
    fat = Column(Float, default=0)
    carb = Column(Float, default=0)
    sodium = Column(Float, default=0)
    allergens = Column(JSON, default=list)
    updated_at = Column(DateTime, default=datetime.now, onupdate=datetime.now)
    dish = relationship("Dish", back_populates="nutrition")


class Menu(Base):
    __tablename__ = "menu"
    __table_args__ = (UniqueConstraint("canteen_id", "serve_date", "meal_type", name="uq_menu"),)
    id = Column(Integer, primary_key=True)
    canteen_id = Column(Integer, ForeignKey("canteen.id"), nullable=False)
    serve_date = Column(Date, nullable=False)
    meal_type = Column(String(16), nullable=False)
    publish_at = Column(DateTime, nullable=False)
    cutoff_at = Column(DateTime, nullable=False)
    status = Column(String(24), default="MENU_PUBLISHED")
    items = relationship("MenuItem", back_populates="menu")


class MenuItem(Base):
    __tablename__ = "menu_item"
    __table_args__ = (UniqueConstraint("menu_id", "stall_id", "dish_id", name="uq_menu_item"),)
    id = Column(Integer, primary_key=True)
    menu_id = Column(Integer, ForeignKey("menu.id"), nullable=False)
    stall_id = Column(Integer, ForeignKey("stall.id"), nullable=False)
    dish_id = Column(Integer, ForeignKey("dish.id"), nullable=False)
    promo_price = Column(Money, nullable=True)
    prepared_qty = Column(Integer, default=0)
    planned_qty = Column(Integer, default=0)
    sold_qty = Column(Integer, default=0)
    reserved_qty = Column(Integer, default=0)
    status = Column(String(16), default="SELLING")
    menu = relationship("Menu", back_populates="items")
    dish = relationship("Dish")
    stall = relationship("Stall")


class AppUser(Base):
    __tablename__ = "app_user"
    id = Column(Integer, primary_key=True)
    campus_uid = Column(String(32), unique=True, nullable=False)
    phone = Column(String(20), unique=True, nullable=True)
    nickname = Column(String(32), default="")
    password_hash = Column(String(256), nullable=False)
    role_mask = Column(Integer, default=0)
    credit_score = Column(Integer, default=100)
    canteen_id = Column(Integer, ForeignKey("canteen.id"), nullable=True)  # 数据范围
    stall_id = Column(Integer, ForeignKey("stall.id"), nullable=True)      # 数据范围
    status = Column(String(16), default="ACTIVE")
    created_at = Column(DateTime, default=datetime.now)


class OrderMain(Base):
    __tablename__ = "order_main"
    id = Column(Integer, primary_key=True)
    order_no = Column(String(32), unique=True, nullable=False)
    user_id = Column(Integer, ForeignKey("app_user.id"), nullable=False)
    canteen_id = Column(Integer, ForeignKey("canteen.id"), nullable=False)
    menu_id = Column(Integer, ForeignKey("menu.id"), nullable=True)
    serve_date = Column(Date, nullable=True)
    meal_type = Column(String(16), nullable=False)
    pickup_slot = Column(String(32), nullable=False)
    note = Column(String(128), default="")
    amount = Column(Money, default=0)
    expires_at = Column(DateTime)
    pay_channel = Column(String(16), nullable=True)
    status = Column(String(16), default="UNPAID")
    created_at = Column(DateTime, default=datetime.now)
    paid_at = Column(DateTime, nullable=True)
    updated_at = Column(DateTime, default=datetime.now, onupdate=datetime.now)
    user = relationship("AppUser")
    items = relationship("OrderItem", back_populates="order", cascade="all, delete-orphan")


class OrderItem(Base):
    __tablename__ = "order_item"
    id = Column(Integer, primary_key=True)
    order_id = Column(Integer, ForeignKey("order_main.id"), nullable=False)
    dish_id = Column(Integer, ForeignKey("dish.id"), nullable=False)
    qty = Column(Integer, nullable=False)
    stall_id = Column(Integer, ForeignKey("stall.id"))
    is_promo = Column(Boolean, default=False)
    unit_price = Column(Money, nullable=False)
    amount = Column(Money, nullable=False)
    order = relationship("OrderMain", back_populates="items")
    dish = relationship("Dish")


class PickupRecord(Base):
    __tablename__ = "pickup_record"
    id = Column(Integer, primary_key=True)
    order_id = Column(Integer, ForeignKey("order_main.id"), unique=True, nullable=False)
    pickup_code = Column(String(16), unique=True, nullable=False)
    verified_by = Column(Integer, ForeignKey("app_user.id"), nullable=True)
    verified_at = Column(DateTime, nullable=True)
    channel = Column(String(16), nullable=True)  # SCAN / MANUAL / OFFLINE


class ForecastTask(Base):
    __tablename__ = "forecast_task"
    id = Column(Integer, primary_key=True)
    canteen_id = Column(Integer, ForeignKey("canteen.id"), nullable=False)
    serve_date = Column(Date, nullable=False)
    meal_type = Column(String(16), nullable=False)
    model_version = Column(String(64), default="")
    status = Column(String(16), default="RUNNING")  # RUNNING / SUCCESS / FAILED
    started_at = Column(DateTime, default=datetime.now)
    finished_at = Column(DateTime, nullable=True)
    results = relationship("ForecastResult", back_populates="task")


class ForecastResult(Base):
    __tablename__ = "forecast_result"
    __table_args__ = (UniqueConstraint("task_id", "stall_id", "dish_id", name="uq_forecast_result"),)
    id = Column(Integer, primary_key=True)
    task_id = Column(Integer, ForeignKey("forecast_task.id"), nullable=False)
    dish_id = Column(Integer, ForeignKey("dish.id"), nullable=False)
    stall_id = Column(Integer, ForeignKey("stall.id"))
    pred_qty = Column(Integer, default=0)
    lower_bound = Column(Integer, default=0)
    upper_bound = Column(Integer, default=0)
    adjusted_qty = Column(Integer, nullable=True)
    adjust_reason = Column(String(32), nullable=True)
    task = relationship("ForecastTask", back_populates="results")
    dish = relationship("Dish")


class FeatureDaily(Base):
    __tablename__ = "feature_daily"
    __table_args__ = (UniqueConstraint("stat_date", "canteen_id", "meal_type", "stall_id", "dish_id", name="uq_feature_daily"),)
    id = Column(Integer, primary_key=True)
    stat_date = Column(Date, nullable=False)
    canteen_id = Column(Integer, ForeignKey("canteen.id"), nullable=False)
    dish_id = Column(Integer, ForeignKey("dish.id"), nullable=False)
    meal_type = Column(String(16))
    stall_id = Column(Integer, ForeignKey("stall.id"))
    feature_json = Column(JSON, default=dict)
    source_version = Column(String(32), default="daily-v1")


class PrepPlan(Base):
    __tablename__ = "prep_plan"
    __table_args__ = (UniqueConstraint("menu_id", "stall_id", "dish_id", name="uq_prep_plan"),)
    id = Column(Integer, primary_key=True)
    menu_id = Column(Integer, ForeignKey("menu.id"), nullable=False)
    stall_id = Column(Integer, ForeignKey("stall.id"), nullable=False)
    dish_id = Column(Integer, ForeignKey("dish.id"), nullable=False)
    plan_qty = Column(Integer, default=0)
    confirmed_qty = Column(Integer, nullable=True)
    confirmed_by = Column(Integer, ForeignKey("app_user.id"), nullable=True)
    confirmed_at = Column(DateTime, nullable=True)
    dish = relationship("Dish")
    stall = relationship("Stall")


class Material(Base):
    """原料主数据。

    SRS 表 6-1 的 inventory_batch / purchase_suggestion 通过 material_id 引用原料，
    并依赖配方展开与食物成分表计算营养，故补建原料主表（见 README 说明）。
    """
    __tablename__ = "material"
    id = Column(Integer, primary_key=True)
    name = Column(String(64), unique=True, nullable=False)
    unit = Column(String(16), default="kg")
    category = Column(String(32), default="其他")
    supplier = Column(String(64), default="")
    safety_stock = Column(Float, default=0)
    allergens = Column(JSON, default=list)
    # 每 100g 营养成分（公开食物成分表口径）
    calories_100 = Column(Float, default=0)
    protein_100 = Column(Float, default=0)
    fat_100 = Column(Float, default=0)
    carb_100 = Column(Float, default=0)
    sodium_100 = Column(Float, default=0)


class InventoryBatch(Base):
    __tablename__ = "inventory_batch"
    id = Column(Integer, primary_key=True)
    material_id = Column(Integer, ForeignKey("material.id"), nullable=False)
    canteen_id = Column(Integer, ForeignKey("canteen.id"))
    batch_no = Column(String(32), nullable=False)
    qty = Column(Float, default=0)
    unit = Column(String(16), default="kg")
    inbound_at = Column(DateTime, default=datetime.now)
    expire_at = Column(DateTime, nullable=True)
    material = relationship("Material")


class PurchaseSuggestion(Base):
    __tablename__ = "purchase_suggestion"
    id = Column(Integer, primary_key=True)
    material_id = Column(Integer, ForeignKey("material.id"), nullable=False)
    canteen_id = Column(Integer, ForeignKey("canteen.id"))
    suggest_qty = Column(Float, default=0)
    basis_json = Column(JSON, default=dict)
    status = Column(String(16), default="PENDING")  # PENDING / SUBMITTED
    created_at = Column(DateTime, default=datetime.now)
    material = relationship("Material")


class WasteRecord(Base):
    __tablename__ = "waste_record"
    id = Column(Integer, primary_key=True)
    menu_item_id = Column(Integer, ForeignKey("menu_item.id"), unique=True, nullable=False)
    leftover_qty = Column(Integer, default=0)
    leftover_weight = Column(Float, default=0)
    recorded_by = Column(Integer, ForeignKey("app_user.id"), nullable=True)
    created_at = Column(DateTime, default=datetime.now)
    menu_item = relationship("MenuItem")


class Review(Base):
    __tablename__ = "review"
    __table_args__ = (UniqueConstraint("order_id", "dish_id", name="uq_review"),)
    id = Column(Integer, primary_key=True)
    order_id = Column(Integer, ForeignKey("order_main.id"), nullable=False)
    dish_id = Column(Integer, ForeignKey("dish.id"), nullable=False)
    score_json = Column(JSON, default=dict)  # 口味/分量/温度/性价比
    content = Column(Text, default="")
    status = Column(String(16), default="APPROVED")  # APPROVED / PENDING_REVIEW
    reply = Column(Text, default="")
    reply_status = Column(String(16), nullable=True)  # APPROVED / PENDING_REVIEW
    replied_by = Column(Integer, ForeignKey("app_user.id"), nullable=True)
    replied_at = Column(DateTime, nullable=True)
    created_at = Column(DateTime, default=datetime.now)
    dish = relationship("Dish")


class AuditLog(Base):
    __tablename__ = "audit_log"
    id = Column(Integer, primary_key=True)
    user_id = Column(Integer, ForeignKey("app_user.id"), nullable=True)
    action = Column(String(48), nullable=False)
    target_type = Column(String(32), default="")
    target_id = Column(String(64), default="")
    detail = Column(JSON, default=dict)  # 前后值等
    ip = Column(String(64), default="")
    created_at = Column(DateTime, default=datetime.now)


# ---------------------------------------------------------------------------
# 支撑表（由接口原则/对账要求推导，非业务核心表）
# ---------------------------------------------------------------------------
class PaymentTransaction(Base):
    """支付渠道流水（对账依据，AC-14）。"""
    __tablename__ = "payment_transaction"
    id = Column(Integer, primary_key=True)
    payment_no = Column(String(40), unique=True, nullable=False)
    order_id = Column(Integer, ForeignKey("order_main.id"), nullable=False)
    order_no = Column(String(32), nullable=False)
    channel = Column(String(16), nullable=False)
    amount = Column(Money, nullable=False)
    status = Column(String(16), default="PENDING")  # PENDING / SUCCESS / FAILED / REFUNDED
    refunded_amount = Column(Money, default=0)
    callback_id = Column(String(64), unique=True, nullable=True)
    created_at = Column(DateTime, default=datetime.now)
    paid_at = Column(DateTime, nullable=True)


class IdempotencyRecord(Base):
    """写接口幂等键记录（SRS 6.2 要求写接口必须携带幂等键）。"""
    __tablename__ = "idempotency_record"
    id = Column(Integer, primary_key=True)
    key = Column(String(128), unique=True, nullable=False)
    endpoint = Column(String(128), nullable=False)
    response_json = Column(JSON, default=dict)
    created_at = Column(DateTime, default=datetime.now)


class LoginSession(Base):
    __tablename__ = "login_session"
    id = Column(String(48), primary_key=True)
    user_id = Column(Integer, ForeignKey("app_user.id"), nullable=False)
    last_activity = Column(DateTime, nullable=False, index=True)


class ModelJob(Base):
    __tablename__ = "model_job"
    id = Column(Integer, primary_key=True)
    canteen_id = Column(Integer, ForeignKey("canteen.id"), nullable=False)
    kind = Column(String(16), nullable=False)
    days = Column(Integer)
    status = Column(String(16), default="QUEUED", index=True)
    result = Column(JSON)
    created_at = Column(DateTime, default=datetime.now)
    finished_at = Column(DateTime)


class Supplier(Base):
    __tablename__ = "supplier"
    __table_args__ = (UniqueConstraint("canteen_id", "name", name="uq_supplier"),)
    id = Column(Integer, primary_key=True)
    canteen_id = Column(Integer, ForeignKey("canteen.id"), nullable=False)
    name = Column(String(64), nullable=False)
    contact = Column(String(100), default="")
    active = Column(Boolean, default=True)
    materials = relationship("Material", secondary="supplier_material")


class SupplierMaterial(Base):
    __tablename__ = "supplier_material"
    supplier_id = Column(Integer, ForeignKey("supplier.id"), primary_key=True)
    material_id = Column(Integer, ForeignKey("material.id"), primary_key=True)


class ModerationPolicy(Base):
    __tablename__ = "moderation_policy"
    id = Column(Integer, primary_key=True)
    words = Column(JSON, nullable=False)
