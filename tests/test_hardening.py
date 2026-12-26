import secrets
import subprocess
import sys
from datetime import date, datetime, timedelta
from decimal import Decimal

import pytest
from sqlalchemy import text
from sqlalchemy.exc import OperationalError

from app import config, models, security
from app.database import SessionLocal, singleton, engine
from app.services import forecast_service as fc, review_service
from app.money import round_money


def test_environment_and_calendar(monkeypatch, tmp_path):
    assert not config.HOLIDAYS & config.ADJUSTED_WORKDAYS
    monkeypatch.setattr(config, "DEMO_MODE", False)
    monkeypatch.setattr(config, "PAYMENT_GATEWAY_URL", "")
    with pytest.raises(RuntimeError):
        config.validate_config()
    for key in ("JWT_SECRET", "PICKUP_CODE_SECRET", "PAYMENT_CALLBACK_SECRET"):
        monkeypatch.setattr(config, key, secrets.token_urlsafe(40))
    config.validate_config()
    monkeypatch.setattr(config, "WEATHER_FILE", str(tmp_path / "weather.json"))
    assert fc.weather_for(date.today())["source"] == "missing"


def test_health_checks_database(client, monkeypatch):
    assert client.get("/api/health").json()["data"]["database"] == "up"

    def fail():
        raise OperationalError("SELECT 1", {}, Exception())

    monkeypatch.setattr(engine, "connect", fail)
    assert client.get("/api/health").status_code == 503


def test_scope_required(client, tokens):
    for url in ("/api/menus", "/api/menus/today", "/api/forecasts", "/api/canteen-rules"):
        assert client.get(url + "?canteen_id=999", headers=tokens["manager01"]).status_code == 403
    with SessionLocal() as db:
        manager = db.query(models.AppUser).filter_by(campus_uid="manager01").one()
        cid = manager.canteen_id
        manager.canteen_id = None
        db.commit()
        try:
            assert client.get("/api/orders?scope=canteen", headers=tokens["manager01"]).status_code == 403
        finally:
            manager.canteen_id = cid
            db.commit()


@pytest.mark.parametrize("reason", ["idle", "logout"])
def test_revoke_both_tokens(client, reason):
    session = client.post("/api/auth/login", json={"campus_uid": "diner07", "password": "123456"}).json()[
        "data"
    ]
    headers = {"Authorization": "Bearer " + session["access_token"]}
    if reason == "idle":
        sid = security.decode_token(session["access_token"], "access")["sid"]
        with SessionLocal() as db:
            db.get(models.LoginSession, sid).last_activity = datetime.now() - timedelta(
                minutes=config.SESSION_IDLE_MINUTES + 1
            )
            db.commit()
    else:
        assert client.post("/api/auth/logout", headers=headers).status_code == 200
    assert client.get("/api/auth/me", headers=headers).status_code == 401
    assert (
        client.post("/api/auth/refresh", json={"refresh_token": session["refresh_token"]}).status_code == 401
    )


def test_payment_and_idempotency(client, tokens, monkeypatch):
    with SessionLocal() as db:
        menu = db.query(models.Menu).filter_by(status="ORDERING").order_by(models.Menu.id).first()
        item = menu.items[0]
        payload = {
            "menu_id": menu.id,
            "pickup_slot": config.MEAL_SLOTS[menu.meal_type][0],
            "items": [{"dish_id": item.dish_id, "stall_id": item.stall_id, "qty": 1}],
        }
    ids = []
    for uid in ("diner01", "diner01", "diner03"):
        headers = {**tokens[uid], "Idempotency-Key": "same-key-two-users"}
        order = client.post("/api/orders", json=payload, headers=headers).json()["data"]["order"]
        ids.append(order["id"])
    assert ids[0] == ids[1] != ids[2]
    monkeypatch.setattr(config, "DEMO_MODE", False)
    monkeypatch.setattr(config, "PAYMENT_GATEWAY_URL", "")
    pay = client.post(
        f"/api/orders/{ids[2]}/pay",
        json={"channel": "WECHAT"},
        headers={**tokens["diner03"], "Idempotency-Key": "pay_prod"},
    ).json()["data"]
    assert pay["status"] == "PENDING" and "mock_callback" not in pay
    cb = dict(
        payment_no=pay["payment_no"],
        callback_id="test01",
        status="SUCCESS",
        amount=pay["amount"],
        channel="WECHAT",
        sign="0" * 64,
    )
    assert client.post("/api/payments/callback", json=cb).json()["code"] == 40003
    cb["amount"] = "0.01"
    cb["sign"] = security.sign_callback(cb["payment_no"], "test01", "SUCCESS", Decimal("0.01"), "WECHAT")
    assert client.post("/api/payments/callback", json=cb).json()["code"] == 40004
    assert client.get(f"/api/orders/{ids[2]}", headers=headers).json()["data"]["order"]["status"] == "UNPAID"


def test_prices_units_and_calendar(client):
    day = date.today() - timedelta(days=150)
    assert round_money("1.005") == Decimal("1.01")
    with SessionLocal() as db:
        for idx, (meal, stall, qty, price) in enumerate(
            [
                ("LUNCH", 1, 2, "0.10"),
                ("LUNCH", 1, 1, "0.13"),
                ("LUNCH", 2, 1, "3.33"),
                ("DINNER", 1, 1, "0.90"),
            ]
        ):
            order = models.OrderMain(
                order_no="TEST-UNIT-" + str(idx),
                canteen_id=1,
                user_id=1,
                serve_date=day,
                meal_type=meal,
                pickup_slot=config.MEAL_SLOTS[meal][0],
                status="COMPLETED",
                amount=Decimal(price) * qty,
            )
            order.items = [
                models.OrderItem(
                    dish_id=1,
                    stall_id=stall,
                    qty=qty,
                    unit_price=Decimal(price),
                    amount=Decimal(price) * qty,
                    is_promo=idx == 1,
                )
            ]
            db.add(order)
        db.get(models.Dish, 1).price = Decimal("89.99")
        db.flush()
        assert db.execute(text("SELECT price FROM dish WHERE id=1")).scalar() == 8999
        sales = fc.load_sales(db, 1, day + timedelta(days=1))
        assert sales[("LUNCH", 1, 1)][day] == fc.Sale(3, 0.11, True)
        assert sales[("LUNCH", 2, 1)][day].price == 3.33
        assert sales[("DINNER", 1, 1)][day].price == 0.90
        assert not fc.load_sales(db, 1, day)
        row = next(fc._historical_rows(sales, {1: "主食"}, ("LUNCH", 1, 1), day, day))[1]
        assert row["price"] == 0.11 and row["is_promo"] == 1


def test_policies_and_suppliers(client, tokens):
    assert client.get("/api/suppliers", headers=tokens["diner01"]).status_code == 403
    res = client.post(
        "/api/suppliers", json={"name": "试验供应商", "material_ids": [1]}, headers=tokens["store01"]
    )
    assert res.json()["data"]["material_ids"] == [1]
    headers = tokens["sys01"]
    old = client.get("/api/moderation", headers=headers).json()["data"]
    try:
        client.put("/api/moderation", headers=headers, json={"words": ["Test词"]})
        with SessionLocal() as db:
            assert review_service._filter_text(db, "ＴｅｓＴ-词")[1] == "PENDING_REVIEW"
    finally:
        client.put("/api/moderation", headers=headers, json=old)


def test_scheduler_lock_between_processes(client):
    with SessionLocal() as db:
        assert db.execute(text("PRAGMA journal_mode")).scalar() == "wal"
    with singleton("scheduler") as acquired:
        assert acquired
        subprocess.run(
            [sys.executable, "-c", "from app.scheduler import tick; assert tick(None)=={'skipped':True}"],
            check=True,
            timeout=20,
        )


def test_purchase_quote_and_retry(client, tokens):
    headers = {**tokens["store01"], "Idempotency-Key": "purchase-quote-1"}
    data = client.get("/api/purchase-suggestions", headers=headers).json()["data"]
    row = data["suggestions"][0]
    payload = {"items": [{"id": row["id"], "qty": 1.25, "unit_price": "10.02"}]}
    for _ in range(2):
        result = client.post("/api/purchase-suggestions/submit-list", json=payload, headers=headers)
        assert result.json()["code"] == 0
    with SessionLocal() as db:
        stored = db.get(models.PurchaseSuggestion, row["id"])
        assert stored.basis_json["estimated_amount"] == "12.53"
        assert stored.status == "SUBMITTED"
