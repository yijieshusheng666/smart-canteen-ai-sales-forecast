"""按 SRS 第十章验收标准编写的接口级验收测试。

覆盖 AC-01 ~ AC-15 的主要条目、AC-17/18 的预测耗时与精度、AC-22 支付幂等。
运行：pytest -q
"""
from __future__ import annotations

import csv
import io
import threading
from concurrent.futures import ThreadPoolExecutor
from datetime import date, datetime, time, timedelta

import pytest
from fastapi.testclient import TestClient

from app import config, models, security
from app.database import SessionLocal
from app.main import app
from app.services import pickup_service

PWD = "123456"


@pytest.fixture(scope="session")
def client():
    with TestClient(app) as c:
        yield c


@pytest.fixture(scope="session")
def tokens(client):
    result = {}
    for uid in ("diner01", "diner02", "diner03", "prep01", "manager01", "store01", "sys01", "nutri01"):
        r = client.post("/api/auth/login", json={"campus_uid": uid, "password": PWD})
        assert r.json()["code"] == 0, r.text
        result[uid] = {"Authorization": f"Bearer {r.json()['data']['access_token']}"}
    return result


@pytest.fixture(scope="session")
def seeded(client, tokens):
    resp = client.get("/api/canteens", headers=tokens["diner01"]).json()
    assert resp["code"] == 0
    canteen = resp["data"]["canteens"][0]
    dishes = client.get("/api/dishes", headers=tokens["diner01"]).json()["data"]["dishes"]
    stalls = client.get("/api/stalls", params={"canteen_id": canteen["id"]}, headers=tokens["manager01"]).json()["data"]["stalls"]
    return {"canteen": canteen, "dishes": dishes, "stalls": stalls}


def publish_menu(client, manager_h, canteen_id, day_offset, meal, dish_qty_pairs):
    serve_date = date.today() + timedelta(days=day_offset)
    payload = {
        "canteen_id": canteen_id,
        "serve_date": serve_date.isoformat(),
        "meal_type": meal,
        "publish_at": (datetime.now() - timedelta(minutes=5)).isoformat(timespec="seconds"),
        "cutoff_at": (datetime.now() + timedelta(hours=2)).isoformat(timespec="seconds"),
        "items": [{"stall_id": stall_id, "dish_id": dish_id, "planned_qty": qty}
                  for stall_id, dish_id, qty in dish_qty_pairs],
    }
    r = client.post("/api/menus", json=payload, headers=manager_h)
    assert r.json()["code"] == 0, r.text
    return serve_date, r.json()["data"]["menu"]


def menu_view(client, diner_h, canteen_id, serve_date, meal):
    r = client.get("/api/menus/today", params={
        "canteen_id": canteen_id, "serve_date": serve_date.isoformat(), "meal_type": meal,
    }, headers=diner_h)
    assert r.json()["code"] == 0, r.text
    return r.json()["data"]["menus"][0]


def create_paid_order(client, diner_h, menu_id, slot, items, key, channel="CAMPUS_CARD"):
    r = client.post("/api/orders", json={"menu_id": menu_id, "pickup_slot": slot, "items": items},
                    headers={**diner_h, "Idempotency-Key": key})
    assert r.json()["code"] == 0, r.text
    order = r.json()["data"]["order"]
    assert order["pickup_code"] is None
    p = client.post(f"/api/orders/{order['id']}/pay", json={"channel": channel},
                    headers={**diner_h, "Idempotency-Key": key + "-pay"})
    assert p.json()["code"] == 0, p.text
    cb = p.json()["data"]["mock_callback"]
    c = client.post("/api/payments/callback", json=cb)
    assert c.json()["code"] == 0, c.text
    return order


def patch_pickup_now(monkeypatch, serve_date, meal, slot):
    start = datetime.combine(serve_date, time.fromisoformat(slot.split("-")[0])) + timedelta(minutes=5)
    monkeypatch.setattr(pickup_service, "now", lambda: start)


# ---------------------------------------------------------------------------
# AC-01 统一登录
# ---------------------------------------------------------------------------
def test_ac01_login_and_bind_phone(client, tokens):
    login = client.post("/api/auth/login", json={"campus_uid": "diner02", "password": PWD}).json()
    assert login["code"] == 0 and login["data"]["must_bind_phone"] is True
    h = {"Authorization": f"Bearer {login['data']['access_token']}"}

    first = client.post("/api/auth/bind-phone", json={"phone": "13800000099"}, headers=h).json()
    assert first["code"] == 0
    assert first["data"]["user"]["phone_masked"] == "138****0099"

    second = client.post("/api/auth/bind-phone", json={"phone": "13800000099"}, headers=h).json()
    assert second["code"] == 40005

    bad = client.post("/api/auth/login", json={"campus_uid": "diner01", "password": "wrong"}).json()
    assert bad["code"] == 40104


# ---------------------------------------------------------------------------
# AC-02 菜单展示
# ---------------------------------------------------------------------------
def test_ac02_menu_display(client, tokens, seeded):
    r = client.get("/api/menus/today", params={"canteen_id": seeded["canteen"]["id"]},
                   headers=tokens["diner01"]).json()
    assert r["code"] == 0
    assert r["data"]["menus"], "演示菜单缺失"
    menu = r["data"]["menus"][0]
    items = [i for s in menu["stalls"] for i in s["items"]]
    assert items, "菜单无菜品"
    dish_map = {d["id"]: d for d in seeded["dishes"]}
    for item in items:
        assert item["price"] == dish_map[item["dish_id"]]["price"]
        assert item["nutrition"] is not None
    slot = menu["slots"][0]
    assert slot["capacity"] > 0
    assert slot["remaining"] == slot["capacity"] - slot["reserved"]


# ---------------------------------------------------------------------------
# AC-03 下单预占（并发不出现负库存）
# ---------------------------------------------------------------------------
def test_ac03_no_oversell_concurrency(client, tokens, seeded):
    canteen_id = seeded["canteen"]["id"]
    dish = seeded["dishes"][0]
    stall_id = seeded["stalls"][0]["id"]
    serve_date, menu = publish_menu(client, tokens["manager01"], canteen_id, 15, "DINNER",
                                    [(stall_id, dish["id"], 1)])
    view = menu_view(client, tokens["diner01"], canteen_id, serve_date, "DINNER")
    slot = view["active_slot"]

    barrier = threading.Barrier(2)

    def attempt(idx):
        h = tokens["diner01"] if idx == 0 else tokens["diner02"]
        barrier.wait()
        r = client.post("/api/orders", json={
            "menu_id": menu["id"], "pickup_slot": slot,
            "items": [{"dish_id": dish["id"], "qty": 1}],
        }, headers={**h, "Idempotency-Key": f"ac03-{idx}"})
        return r.json()

    with ThreadPoolExecutor(max_workers=2) as pool:
        results = list(pool.map(attempt, [0, 1]))
    codes = sorted(r["code"] for r in results)
    assert codes == [0, 42201], results

    view = menu_view(client, tokens["diner01"], canteen_id, serve_date, "DINNER")
    item = [i for s in view["stalls"] for i in s["items"]][0]
    assert item["remaining"] == 0
    assert item["reserved_qty"] + item["sold_qty"] <= item["planned_qty"]


# ---------------------------------------------------------------------------
# AC-04/06 支付、取餐码、重复核销；AC-15 越权；评价
# ---------------------------------------------------------------------------
def test_ac04_pickup_code_and_duplicate_verify(client, tokens, seeded, monkeypatch):
    canteen_id = seeded["canteen"]["id"]
    d1, d2 = seeded["dishes"][0], seeded["dishes"][1]
    stall_id = seeded["stalls"][0]["id"]
    serve_date, menu = publish_menu(client, tokens["manager01"], canteen_id, 10, "LUNCH",
                                    [(stall_id, d1["id"], 5), (stall_id, d2["id"], 5)])
    view = menu_view(client, tokens["diner01"], canteen_id, serve_date, "LUNCH")
    slot = view["active_slot"]

    order = create_paid_order(client, tokens["diner01"], menu["id"], slot,
                              [{"dish_id": d1["id"], "qty": 1}, {"dish_id": d2["id"], "qty": 1}],
                              "ac04-order")
    detail = client.get(f"/api/orders/{order['id']}", headers=tokens["diner01"]).json()["data"]["order"]
    assert detail["status"] == "PAID"
    assert detail["pickup_code"] and len(detail["pickup_code"]) == 8
    assert detail["pickup_qr"].startswith("data:image/png;base64,")
    code = detail["pickup_code"]

    # AC-15 越权访问
    denied = client.get(f"/api/orders/{order['id']}", headers=tokens["diner02"])
    assert denied.status_code == 403
    assert denied.json()["code"] == 40304

    patch_pickup_now(monkeypatch, serve_date, "LUNCH", slot)
    first = client.post("/api/pickup/verify", json={"pickup_code": code, "channel": "SCAN"},
                        headers={**tokens["prep01"], "Idempotency-Key": "ac04-v1"})
    assert first.json()["code"] == 0, first.text
    assert first.json()["data"]["status"] == "COMPLETED"

    second = client.post("/api/pickup/verify", json={"pickup_code": code, "channel": "SCAN"},
                         headers={**tokens["prep01"], "Idempotency-Key": "ac04-v2"})
    assert second.status_code == 409
    assert second.json()["code"] == 40901
    assert second.json()["data"]["first_verified_at"]

    # 评价
    review = client.post("/api/reviews", json={
        "order_id": order["id"], "dish_id": d1["id"],
        "score": {"口味": 5, "分量": 4, "温度": 4, "性价比": 5}, "content": "分量足，温度合适",
    }, headers=tokens["diner01"])
    assert review.json()["code"] == 0, review.text
    assert review.json()["data"]["review"]["status"] == "APPROVED"

    # 评价敏感词进入待审核
    review2 = client.post("/api/reviews", json={
        "order_id": order["id"], "dish_id": d2["id"],
        "score": {"口味": 1, "分量": 1, "温度": 1, "性价比": 1}, "content": "垃圾食品",
    }, headers=tokens["diner01"])
    assert review2.json()["code"] == 0
    assert review2.json()["data"]["review"]["status"] == "PENDING_REVIEW"


# ---------------------------------------------------------------------------
# AC-05 退订退款
# ---------------------------------------------------------------------------
def test_ac05_refund(client, tokens, seeded):
    canteen_id = seeded["canteen"]["id"]
    d1, d2 = seeded["dishes"][0], seeded["dishes"][1]
    stall_id = seeded["stalls"][0]["id"]
    serve_date, menu = publish_menu(client, tokens["manager01"], canteen_id, 13, "DINNER",
                                    [(stall_id, d1["id"], 5), (stall_id, d2["id"], 5)])
    view = menu_view(client, tokens["diner01"], canteen_id, serve_date, "DINNER")
    slot = view["active_slot"]

    order = create_paid_order(client, tokens["diner01"], menu["id"], slot,
                              [{"dish_id": d1["id"], "qty": 1}, {"dish_id": d2["id"], "qty": 1}],
                              "ac05-order")
    # 部分退
    r = client.post(f"/api/orders/{order['id']}/cancel",
                    json={"items": [{"dish_id": d1["id"], "qty": 1}]},
                    headers={**tokens["diner01"], "Idempotency-Key": "ac05-part"})
    body = r.json()
    assert body["code"] == 0, body
    assert body["data"]["refund_amount"] == d1["price"]
    assert body["data"]["status"] == "PAID"

    # 剩余部分整单退
    r2 = client.post(f"/api/orders/{order['id']}/cancel", json={},
                     headers={**tokens["diner01"], "Idempotency-Key": "ac05-full"})
    body2 = r2.json()
    assert body2["code"] == 0, body2
    assert body2["data"]["status"] == "REFUNDED"
    assert body2["data"]["refund_amount"] == d2["price"]

    detail = client.get(f"/api/orders/{order['id']}", headers=tokens["diner01"]).json()["data"]["order"]
    assert detail["status"] == "REFUNDED"
    assert detail["amount"] == 0


# ---------------------------------------------------------------------------
# AC-07 离线核销
# ---------------------------------------------------------------------------
def test_ac07_offline_sync(client, tokens, seeded, monkeypatch):
    canteen_id = seeded["canteen"]["id"]
    stalls = seeded["stalls"]
    dish = seeded["dishes"][0]
    serve_date, menu = publish_menu(client, tokens["manager01"], canteen_id, 16, "LUNCH",
                                    [(stalls[0]["id"], dish["id"], 10)])
    view = menu_view(client, tokens["diner01"], canteen_id, serve_date, "LUNCH")
    slot = view["active_slot"]
    start = datetime.combine(serve_date, time.fromisoformat(slot.split("-")[0]))

    orders = []
    for i in range(3):
        order = create_paid_order(client, tokens["diner01"], menu["id"], slot,
                                  [{"dish_id": dish["id"], "qty": 1}], f"ac07-{i}")
        detail = client.get(f"/api/orders/{order['id']}", headers=tokens["diner01"]).json()["data"]["order"]
        orders.append(detail)

    records = [{"pickup_code": o["pickup_code"], "verified_at": (start + timedelta(minutes=5 + i)).isoformat()}
               for i, o in enumerate(orders)]
    records.append({"pickup_code": orders[0]["pickup_code"],
                    "verified_at": (start + timedelta(minutes=12)).isoformat()})
    r = client.post("/api/pickup/offline-sync", json={"terminal_id": "T-01", "records": records},
                    headers={**tokens["prep01"], "Idempotency-Key": "ac07-sync"})
    body = r.json()
    assert body["code"] == 0, body
    assert body["data"]["synced"] == 3
    assert body["data"]["duplicated"] >= 1

    for o in orders:
        d = client.get(f"/api/orders/{o['id']}", headers=tokens["diner01"]).json()["data"]["order"]
        assert d["status"] == "COMPLETED"


# ---------------------------------------------------------------------------
# AC-08/09/10/11/12/13 预测、兜底、人工调整、备餐领料、库存预警、剩餐
# ---------------------------------------------------------------------------
def test_ac08_to_ac13_forecast_prep_inventory(client, tokens, seeded):
    canteen_id = seeded["canteen"]["id"]
    d1, d2 = seeded["dishes"][0], seeded["dishes"][1]
    d3 = seeded["dishes"][2]
    stalls = seeded["stalls"]
    serve_date, menu = publish_menu(client, tokens["manager01"], canteen_id, 14, "LUNCH", [
        (stalls[0]["id"], d1["id"], 10), (stalls[0]["id"], d2["id"], 10), (stalls[1]["id"], d3["id"], 10),
    ])

    started = datetime.now()
    r = client.post("/api/forecasts/run", json={
        "canteen_id": canteen_id, "serve_date": serve_date.isoformat(), "meal_type": "LUNCH",
    }, headers=tokens["manager01"])
    body = r.json()
    assert body["code"] == 0, body
    task = body["data"]["task"]
    elapsed = (datetime.now() - started).total_seconds()
    assert elapsed < 600, "AC-17 预测任务应在十分钟内完成"
    assert task["status"] == "SUCCESS"
    assert task["result_count"] == 3
    assert task["missing_dish_ids"] == []
    for item in task["results"]:
        assert item["lower_bound"] <= item["pred_qty"] <= item["upper_bound"]

    # AC-10 人工调整，原值保留
    target = task["results"][0]
    adj = client.post(f"/api/forecasts/{task['id']}/adjust", json={
        "dish_id": target["dish_id"], "adjusted_qty": target["pred_qty"] + 5, "reason": "临时活动",
    }, headers=tokens["manager01"])
    assert adj.json()["code"] == 0, adj.text
    adjusted = adj.json()["data"]["result"]
    assert adjusted["pred_qty"] == target["pred_qty"]
    assert adjusted["adjusted_qty"] == target["pred_qty"] + 5
    assert adjusted["adjust_reason"] == "临时活动"

    # AC-09 预测兜底
    fb = client.post("/api/forecasts/run", json={
        "canteen_id": canteen_id, "serve_date": serve_date.isoformat(),
        "meal_type": "LUNCH", "force_fallback": True,
    }, headers=tokens["manager01"])
    fb_task = fb.json()["data"]["task"]
    assert fb_task["fallback"] is True
    assert fb_task["model_version"].startswith("rule-fallback")
    assert all(r["upper_bound"] >= r["lower_bound"] for r in fb_task["results"])

    # AC-11 备餐计划与领料
    prep = client.post("/api/prep-plans", json={"menu_id": menu["id"], "confirm": True},
                       headers={**tokens["manager01"], "Idempotency-Key": "ac11-prep"})
    prep_body = prep.json()
    assert prep_body["code"] == 0, prep_body
    assert prep_body["data"]["plan_count"] == 3
    assert prep_body["data"]["material_requirements"], "应展开原料需求"

    before = client.get("/api/inventory/batches", headers=tokens["store01"]).json()["data"]["batches"]
    stock_before = sum(b["qty"] for b in before if b["material_id"] == 1)
    out = client.post("/api/inventory/outbound", json={"menu_id": menu["id"]},
                      headers={**tokens["store01"], "Idempotency-Key": "ac11-out"})
    assert out.json()["code"] == 0, out.text
    after = client.get("/api/inventory/batches", headers=tokens["store01"]).json()["data"]["batches"]
    stock_after = sum(b["qty"] for b in after if b["material_id"] == 1)
    assert stock_after < stock_before, "领料应按批次扣减库存"

    # 重复出库被拒绝
    out2 = client.post("/api/inventory/outbound", json={"menu_id": menu["id"]},
                       headers={**tokens["store01"], "Idempotency-Key": "ac11-out2"})
    assert out2.json()["code"] == 40906

    # AC-12 库存预警
    alerts = client.get("/api/inventory/alerts", headers=tokens["store01"]).json()["data"]
    assert alerts["count"] >= 1
    assert any(a["name"] == "酸奶" for a in alerts["alerts"])

    # 开餐 + 剩餐
    serve = client.post(f"/api/menus/{menu['id']}/serve", headers=tokens["prep01"])
    assert serve.json()["code"] == 0, serve.text
    view = menu_view(client, tokens["diner01"], canteen_id, serve_date, "LUNCH")
    menu_item_id = view["stalls"][0]["items"][0]["id"]
    waste = client.post("/api/waste-records", json={
        "menu_item_id": menu_item_id, "leftover_qty": 3, "leftover_weight": 0.9,
    }, headers=tokens["prep01"])
    assert waste.json()["code"] == 0, waste.text
    report = client.get("/api/reports/daily", params={
        "canteen_id": canteen_id, "date": serve_date.isoformat(),
    }, headers=tokens["manager01"]).json()["data"]
    assert report["summary"]["leftover_qty"] >= 3
    assert report["summary"]["waste_rate"] > 0

    csv_resp = client.get("/api/reports/daily/export", params={
        "canteen_id": canteen_id, "date": serve_date.isoformat(), "confirm": "true",
    }, headers=tokens["manager01"])
    assert csv_resp.status_code == 200
    assert "剩餐率" in csv_resp.text


# ---------------------------------------------------------------------------
# AC-14 对账差异
# ---------------------------------------------------------------------------
def test_ac14_reconciliation(client, tokens, seeded):
    canteen_id = seeded["canteen"]["id"]
    # 使用 AC-04 的已完成订单在同一日期构造金额不一致的渠道流水
    orders = client.get("/api/orders", params={"page": 1, "size": 50},
                        headers=tokens["diner01"]).json()["data"]["list"]
    target = next(o for o in orders if o["status"] == "COMPLETED" and o["serve_date"])
    serve_date = date.fromisoformat(target["serve_date"])

    db = SessionLocal()
    try:
        db.add(models.PaymentTransaction(
            payment_no="PAY-MISMATCH-001", order_id=target["id"], order_no=target["order_no"],
            channel="CAMPUS_CARD", amount=target["amount"] + 1, status="SUCCESS",
            paid_at=datetime.now(),
        ))
        db.commit()
    finally:
        db.close()

    run = client.post("/api/reconciliation/run", json={
        "canteen_id": canteen_id, "serve_date": serve_date.isoformat(),
    }, headers=tokens["manager01"]).json()
    assert run["code"] == 0
    assert run["data"]["differences_count"] >= 1
    assert any(d["type"] == "AMOUNT" for d in run["data"]["differences"])

    diffs = client.get("/api/reconciliation/differences", params={
        "canteen_id": canteen_id, "date": serve_date.isoformat(),
    }, headers=tokens["manager01"]).json()["data"]
    assert any(d["order_no"] == target["order_no"] and not d["confirmed"] for d in diffs["pending"])

    confirm = client.post("/api/reconciliation/confirm", json={
        "canteen_id": canteen_id, "serve_date": serve_date.isoformat(),
        "order_no": target["order_no"], "note": "已核对渠道流水",
    }, headers=tokens["manager01"]).json()
    assert confirm["code"] == 0
    diffs2 = client.get("/api/reconciliation/differences", params={
        "canteen_id": canteen_id, "date": serve_date.isoformat(),
    }, headers=tokens["manager01"]).json()["data"]
    assert all(d["order_no"] != target["order_no"] for d in diffs2["pending"])


# ---------------------------------------------------------------------------
# AC-15 审计、AC-22 支付幂等
# ---------------------------------------------------------------------------
def test_ac15_audit_and_ac22_payment_idempotency(client, tokens, seeded):
    logs = client.get("/api/audit-logs", params={"page": 1, "size": 100},
                      headers=tokens["sys01"]).json()["data"]
    assert any(l["action"] == "ACCESS_DENIED" for l in logs["list"])

    canteen_id = seeded["canteen"]["id"]
    d1 = seeded["dishes"][0]
    stalls = seeded["stalls"]
    serve_date, menu = publish_menu(client, tokens["manager01"], canteen_id, 17, "DINNER",
                                    [(stalls[0]["id"], d1["id"], 5)])
    view = menu_view(client, tokens["diner01"], canteen_id, serve_date, "DINNER")
    slot = view["active_slot"]
    order = create_paid_order(client, tokens["diner01"], menu["id"], slot,
                              [{"dish_id": d1["id"], "qty": 1}], "ac22-order")

    db = SessionLocal()
    try:
        order_row = db.get(models.OrderMain, order["id"])
        paid_at = order_row.paid_at
        count_before = db.query(models.PaymentTransaction).filter_by(order_id=order["id"]).count()
    finally:
        db.close()

    # 重新发起的支付回调体无法拿到原 callback_id，构造相同支付流水回调重复投递
    db = SessionLocal()
    try:
        payment = db.query(models.PaymentTransaction).filter_by(order_id=order["id"]).first()
        payload = {
            "payment_no": payment.payment_no, "callback_id": payment.callback_id,
            "status": "SUCCESS", "amount": payment.amount, "channel": payment.channel,
            "sign": security.sign_callback(
                payment.payment_no, payment.callback_id, "SUCCESS", payment.amount, payment.channel),
        }
    finally:
        db.close()
    for _ in range(10):
        r = client.post("/api/payments/callback", json=payload)
        assert r.json()["code"] == 0
        assert r.json()["data"]["idempotent"] is True

    db = SessionLocal()
    try:
        order_row = db.get(models.OrderMain, order["id"])
        assert order_row.status == "PAID"
        assert order_row.paid_at == paid_at
        assert db.query(models.PaymentTransaction).filter_by(order_id=order["id"]).count() == count_before
    finally:
        db.close()


# ---------------------------------------------------------------------------
# AC-18 预测精度回测
# ---------------------------------------------------------------------------
def test_ac18_backtest(client, tokens, seeded):
    r = client.post("/api/forecasts/backtest", params={"canteen_id": seeded["canteen"]["id"], "days": 30},
                    headers=tokens["manager01"]).json()
    assert r["code"] == 0, r.text
    data = r["data"]
    assert data["dish_models"] >= 5
    assert data["wmape"] is not None
    assert data["wmape"] <= 0.20, f"WMAPE {data['wmape']} 超过 20%"


# ---------------------------------------------------------------------------
# 系统管理：角色变更与模型版本
# ---------------------------------------------------------------------------
def test_system_admin_roles_and_models(client, tokens):
    users = client.get("/api/users", params={"page": 1, "size": 50}, headers=tokens["sys01"]).json()["data"]
    target = next(u for u in users["list"] if u["campus_uid"] == "diner08")
    r = client.patch(f"/api/users/{target['id']}/roles", json={"roles": ["DINER", "PREP"]},
                     headers=tokens["sys01"])
    assert r.json()["code"] == 0
    assert "PREP" in r.json()["data"]["user"]["roles"]
    r2 = client.patch(f"/api/users/{target['id']}/roles", json={"roles": ["DINER"]},
                      headers=tokens["sys01"])
    assert r2.json()["code"] == 0

    models_resp = client.get("/api/models", headers=tokens["sys01"]).json()
    assert models_resp["code"] == 0
    assert models_resp["data"]["versions"], "模型版本应已生成"

    # 无权限用户不可查询审计
    denied = client.get("/api/audit-logs", headers=tokens["diner01"])
    assert denied.status_code == 403
