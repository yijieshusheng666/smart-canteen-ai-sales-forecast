from __future__ import annotations

from datetime import date, datetime

from pydantic import BaseModel, Field, field_validator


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
    price: float = Field(gt=0)
    image_url: str | None = ""
    taste_tags: list[str] = []
    status: str = "ACTIVE"


class DishUpdateIn(BaseModel):
    name: str | None = None
    category: str | None = None
    price: float | None = Field(default=None, gt=0)
    image_url: str | None = None
    taste_tags: list[str] | None = None
    status: str | None = None


class MenuItemStatusIn(BaseModel):
    status: str


class OrderItemIn(BaseModel):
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
    callback_id: str
    status: str
    amount: float
    channel: str
    sign: str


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


class RecipeItemIn(BaseModel):
    material_id: int
    qty_per_serving: float = Field(gt=0)


class NutritionIn(BaseModel):
    recipe: list[RecipeItemIn]


class RoleUpdateIn(BaseModel):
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
