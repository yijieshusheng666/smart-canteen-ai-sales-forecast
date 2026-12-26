"""测试环境：独立临时数据库，关闭后台定时器。"""

from __future__ import annotations

import os
import tempfile

_TMP_DIR = tempfile.mkdtemp(prefix="smart_canteen_test_")
os.environ["DEMO_MODE"] = "1"
os.environ["WEATHER_FILE"] = ""
os.environ["PAYMENT_GATEWAY_URL"] = ""
os.environ["SESSION_IDLE_MINUTES"] = "30"
os.environ["CORS_ORIGINS"] = ""
os.environ["OMP_NUM_THREADS"] = "1"
os.environ["APP_DATA_DIR"] = _TMP_DIR
os.environ["DATABASE_URL"] = f"sqlite:///{_TMP_DIR}/test.db"
os.environ["SCHEDULER_ENABLED"] = "0"
os.environ["JWT_SECRET"] = "test-jwt-secret"
os.environ["PICKUP_CODE_SECRET"] = "test-pickup-secret"
os.environ["PAYMENT_CALLBACK_SECRET"] = "test-callback-secret"

import pytest
from fastapi.testclient import TestClient
from app.main import app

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
    stalls = client.get(
        "/api/stalls", params={"canteen_id": canteen["id"]}, headers=tokens["manager01"]
    ).json()["data"]["stalls"]
    return {"canteen": canteen, "dishes": dishes, "stalls": stalls}
