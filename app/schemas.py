from __future__ import annotations

from decimal import Decimal
from typing import Annotated
from datetime import date, datetime

from pydantic import BaseModel, Field, field_validator


Price = Annotated[Decimal, Field(gt=0, max_digits=12, decimal_places=2)]


class LoginIn(BaseModel):
    campus_uid: str = Field(min_length=1, max_length=32)
    password: str = Field(min_length=1, max_length=64)


class BindPhoneIn(BaseModel):
    phone: str = Field(min_length=6, max_length=20)


class RefreshIn(BaseModel):
    refresh_token: str


class MenuItemIn(BaseModel):
    stall_id: int
    dish_id: int
    promo_price: Price | None = None
    planned_qty: int = Field(ge=0)


class MenuPublishIn(BaseModel):
    canteen_id: int
    serve_date: date
    meal_type: str
    publish_at: datetime | None = None
    cutoff_at: datetime | None = None
    items: list[MenuItemIn]
    change_reason: str | None = None


class DishCreateIn(BaseModel):
    name: str = Field(min_length=1, max_length=64)
    category: str = Field(min_length=1, max_length=32)
    price: Price
    image_url: str | None = ""
    taste_tags: list[str] = []
    status: str = "ACTIVE"


class DishUpdateIn(BaseModel):
    name: str | None = None
    category: str | None = None
    price: Price | None = None
    image_url: str | None = None
    taste_tags: list[str] | None = None
    status: str | None = None


class MenuItemStatusIn(BaseModel):
    status: str


class OrderItemIn(BaseModel):
    stall_id: int | None = None
    dish_id: int
    qty: int = Field(gt=0)


class OrderCreateIn(BaseModel):
    menu_id: int
    pickup_slot: str
    items: list[OrderItemIn]
    note: str | None = ""


class PayIn(BaseModel):
    channel: str


class CallbackIn(BaseModel):
    payment_no: str
    callback_id: str = Field(pattern=r"^[a-zA-Z0-9_.:-]{1,64}$")
    status: str
    amount: Price
    channel: str
    sign: str = Field(pattern=r"^[a-fA-F0-9]{64}$")


class RefundItemIn(BaseModel):
    dish_id: int
    qty: int = Field(gt=0)


class CancelIn(BaseModel):
    items: list[RefundItemIn] | None = None


class PickupVerifyIn(BaseModel):
    pickup_code: str = Field(min_length=1, max_length=16)
    channel: str = "MANUAL"
    force: bool = False


class OfflineRecordIn(BaseModel):
    pickup_code: str
    verified_at: datetime


class OfflineSyncIn(BaseModel):
    terminal_id: str = Field(min_length=1, max_length=64)
    records: list[OfflineRecordIn]


class ForecastRunIn(BaseModel):
    canteen_id: int
    serve_date: date
    meal_type: str
    force_fallback: bool = False


class ForecastAdjustIn(BaseModel):
    stall_id: int | None = None
    dish_id: int
    adjusted_qty: int = Field(ge=0)
    reason: str


class PrepPlanIn(BaseModel):
    menu_id: int
    confirm: bool = False


class OutboundIn(BaseModel):
    menu_id: int


class PurchaseSubmitIn(BaseModel):
    qty: float = Field(ge=0)


class WasteIn(BaseModel):
    menu_item_id: int
    leftover_qty: int = Field(ge=0)
    leftover_weight: float = Field(ge=0)


class ReviewIn(BaseModel):
    order_id: int
    dish_id: int
    score: dict[str, float]
    content: str | None = ""


class ReviewReplyIn(BaseModel):
    content: str
    decision: str | None = Field(default=None, pattern="^(APPROVED|HIDDEN)$")


class RecipeItemIn(BaseModel):
    material_id: int
    qty_per_serving: float = Field(gt=0)


class NutritionIn(BaseModel):
    recipe: list[RecipeItemIn]


class RoleUpdateIn(BaseModel):
    canteen_id: int | None = None
    stall_id: int | None = None
    roles: list[str]

    @field_validator("roles")
    @classmethod
    def _no_empty(cls, v):
        if not v:
            raise ValueError("至少保留一个角色")
        return v


class ReconcileRunIn(BaseModel):
    canteen_id: int
    serve_date: date


class DifferenceConfirmIn(BaseModel):
    canteen_id: int
    serve_date: date
    order_no: str
    note: str | None = ""


class DailyCloseIn(BaseModel):
    canteen_id: int
    date: date


class CanteenRules(BaseModel):
    auto_settle: bool = True
    unpaid_minutes: int = Field(default=15, ge=1, le=1440)
    cutoff_minutes: int = Field(ge=0, le=1440)
    max_qty: int = Field(ge=1, le=100)
    no_show_limit: int = Field(ge=1, le=100)
    block_days: int = Field(ge=1, le=365)


class SupplierIn(BaseModel):
    name: str = Field(min_length=1, max_length=64)
    contact: str = Field(default="", max_length=100)
    active: bool = True
    material_ids: list[int] = Field(default_factory=list, max_length=1000)


class ModerationIn(BaseModel):
    words: list[Annotated[str, Field(min_length=1, max_length=64)]] = Field(max_length=2000)


class PurchaseLine(BaseModel):
    id: int
    unit_price: Price | None = None
    qty: float = Field(ge=0.001, le=1000000)


class PurchaseList(BaseModel):
    items: list[PurchaseLine] = Field(min_length=1, max_length=500)
