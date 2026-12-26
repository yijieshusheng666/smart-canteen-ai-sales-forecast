"""HTTPS contract for a merchant-owned payment adapter. No payment credentials in clients."""

from urllib.parse import urlsplit

import httpx

from .. import config
from ..common import BizError


def _post(path, key, payload):
    if not config.PAYMENT_GATEWAY_URL:
        raise BizError(50302, "支付渠道尚未接入，请联系食堂", http_status=503)
    try:
        response = httpx.post(
            config.PAYMENT_GATEWAY_URL + path,
            headers={"Authorization": f"Bearer {config.PAYMENT_GATEWAY_TOKEN}", "Idempotency-Key": key},
            json=payload,
            timeout=5,
        )
        response.raise_for_status()
        result = response.json()
        if isinstance(result, dict):
            return result
    except (httpx.HTTPError, ValueError):
        pass
    raise BizError(50302, "渠道响应异常，请先核对订单状态", http_status=503)


def checkout(data):
    from ..money import round_money

    response = _post(
        "/checkout",
        data["payment_no"],
        {
            "payment_no": data["payment_no"],
            "order_no": data["order_no"],
            "amount": str(round_money(data["amount"])),
            "channel": data["channel"],
        },
    )
    url = response.get("checkout_url")
    if isinstance(url, str) and url.startswith("https://") and urlsplit(url).hostname:
        data["checkout_url"] = url
    params = response.get("wx_payment")
    if data["channel"] == "WECHAT" and isinstance(params, dict):
        data["wx_payment"] = {
            k: params.get(k) for k in ("timeStamp", "nonceStr", "package", "signType", "paySign")
        }
    if "checkout_url" not in data and "wx_payment" not in data:
        raise BizError(50302, "渠道未提供有效支付参数", http_status=503)


def refund(payment, amount):
    key = f"{payment.payment_no}-{int((payment.refunded_amount or 0) * 100)}-{int(amount * 100)}"
    result = _post("/refund", key, {"payment_no": payment.payment_no, "amount": str(amount)})
    if result.get("status") != "SUCCESS" or result.get("payment_no") != payment.payment_no:
        raise BizError(50302, "渠道未确认退款，请先核对流水", http_status=503)
