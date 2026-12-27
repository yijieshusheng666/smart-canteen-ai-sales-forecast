from decimal import Decimal
from pathlib import Path

import pytest

from app.common import BizError
from app.services import gateway


def test_web_entry_and_assets(client):
    page = client.get("/")
    assert page.status_code == 200
    assert "/static/js/app.js" in page.text
    assert client.get("/static/css/app.css").status_code == 200
    assert client.get("/static/js/views/diner.js").status_code == 200
    assert client.get("/sw.js").status_code == 200
    root = Path(__file__).resolve().parents[1]
    assert not (root / "project.config.json").exists()
    assert not (root / "miniprogram").exists()


@pytest.mark.parametrize("channel", ["WECHAT", "ALIPAY", "CAMPUS_CARD"])
def test_web_payment_keeps_channel_and_https_checkout(monkeypatch, channel):
    def post(path, key, payload):
        assert path == "/checkout" and key == "P123"
        assert payload["channel"] == channel and payload["amount"] == "12.50"
        return {"checkout_url": "https://merchant.example/checkout/P123"}
    monkeypatch.setattr(gateway, "_post", post)
    data = {"channel": channel, "payment_no": "P123", "order_no": "O123", "amount": Decimal("12.50")}
    gateway.checkout(data)
    assert data["checkout_url"] == "https://merchant.example/checkout/P123"


@pytest.mark.parametrize("response", [
    {"wx_payment": {"paySign": "mini-only"}},
    {"checkout_url": "http://merchant.example/payment"},
    {"checkout_url": "https://["},
    {"checkout_url": "https:///payment"},
    {},
])
def test_web_payment_rejects_missing_or_invalid_checkout(monkeypatch, response):
    monkeypatch.setattr(gateway, "_post", lambda *_: response)
    data = {"channel": "WECHAT", "payment_no": "P123", "order_no": "O123", "amount": Decimal("12.50")}
    with pytest.raises(BizError):
        gateway.checkout(data)
    assert "checkout_url" not in data
