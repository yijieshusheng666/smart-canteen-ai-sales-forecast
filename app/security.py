from __future__ import annotations

import base64
from decimal import Decimal
import hashlib
import hmac
from datetime import datetime, timedelta, timezone
from typing import Iterable

import jwt
from passlib.context import CryptContext

from . import config

pwd_context = CryptContext(schemes=["pbkdf2_sha256"], deprecated="auto")

CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"  # 去除易混淆字符，便于口述


# ---------------------------------------------------------------------------
# 密码与令牌
# ---------------------------------------------------------------------------
def hash_password(raw: str) -> str:
    return pwd_context.hash(raw)


def verify_password(raw: str, hashed: str) -> bool:
    try:
        return pwd_context.verify(raw, hashed)
    except Exception:
        return False


def _token(user_id: int, role_mask: int, sid: str, token_type: str, expires_delta: timedelta) -> str:
    now = datetime.now(timezone.utc)
    payload = {
        "sub": str(user_id), "sid": sid,
        "role_mask": role_mask,
        "type": token_type,
        "iat": now,
        "exp": now + expires_delta,
    }
    return jwt.encode(payload, config.JWT_SECRET, algorithm=config.JWT_ALGORITHM)


def create_access_token(user_id: int, role_mask: int, sid: str) -> str:
    return _token(user_id, role_mask, sid, "access", timedelta(minutes=config.ACCESS_TOKEN_MINUTES))


def create_refresh_token(user_id: int, role_mask: int, sid: str) -> str:
    return _token(user_id, role_mask, sid, "refresh", timedelta(days=config.REFRESH_TOKEN_DAYS))


def decode_token(token: str, expected_type: str = "access") -> dict:
    payload = jwt.decode(token, config.JWT_SECRET, algorithms=[config.JWT_ALGORITHM])
    if payload.get("type") != expected_type:
        raise jwt.InvalidTokenError("token type mismatch")
    return payload


# ---------------------------------------------------------------------------
# 角色与权限
# ---------------------------------------------------------------------------
def roles_from_mask(mask: int) -> list[str]:
    return [name for name, bit in config.ROLE_BITS.items() if mask & bit]


def mask_from_roles(roles: Iterable[str]) -> int:
    mask = 0
    for r in roles:
        if r not in config.ROLE_BITS:
            raise ValueError(f"未知角色：{r}")
        mask |= config.ROLE_BITS[r]
    return mask


def role_labels(roles: Iterable[str]) -> list[str]:
    return [config.ROLE_LABELS.get(r, r) for r in roles]


def has_perm(role_mask: int, perm: str, write: bool = False) -> bool:
    table = config.PERMISSIONS.get(perm, {})
    for role in roles_from_mask(role_mask):
        level = table.get(role)
        if level == "write":
            return True
        if level == "read" and not write:
            return True
    return False


def perm_level(role_mask: int, perm: str) -> str | None:
    best = None
    table = config.PERMISSIONS.get(perm, {})
    for role in roles_from_mask(role_mask):
        level = table.get(role)
        if level == "write":
            return "write"
        if level == "read":
            best = "read"
    return best


def mask_phone(phone: str | None) -> str | None:
    if not phone:
        return None
    if len(phone) <= 7:
        return phone[:2] + "****"
    return phone[:3] + "****" + phone[-4:]


# ---------------------------------------------------------------------------
# 取餐码：订单标识 + 用户标识 + 时间戳 经服务端签名，长度 8 位
# ---------------------------------------------------------------------------
def _code_digest(order_no: str, user_id: int, created_at: datetime) -> bytes:
    msg = f"{order_no}|{user_id}|{created_at.isoformat(timespec='seconds')}".encode()
    return hmac.new(config.PICKUP_CODE_SECRET.encode(), msg, hashlib.sha256).digest()


def generate_pickup_code(order_no: str, user_id: int, created_at: datetime) -> str:
    digest = _code_digest(order_no, user_id, created_at)
    chars = [CODE_ALPHABET[b % len(CODE_ALPHABET)] for b in digest[:8]]
    return "".join(chars)


def verify_pickup_code(code: str, order_no: str, user_id: int, created_at: datetime) -> bool:
    expected = generate_pickup_code(order_no, user_id, created_at)
    return hmac.compare_digest((code or "").strip().upper(), expected)


# ---------------------------------------------------------------------------
# 支付回调签名
# ---------------------------------------------------------------------------
def _callback_message(payment_no: str, callback_id: str, status: str, amount: Decimal, channel: str) -> bytes:
    return f"{payment_no}|{callback_id}|{status}|{amount:.2f}|{channel}".encode()


def sign_callback(payment_no: str, callback_id: str, status: str, amount: Decimal, channel: str) -> str:
    return hmac.new(
        config.PAYMENT_CALLBACK_SECRET.encode(),
        _callback_message(payment_no, callback_id, status, amount, channel),
        hashlib.sha256,
    ).hexdigest()


def verify_callback_sign(payment_no: str, callback_id: str, status: str, amount: Decimal, channel: str, sign: str) -> bool:
    expected = sign_callback(payment_no, callback_id, status, amount, channel)
    return hmac.compare_digest((sign or "").lower(), expected)


def b64(data: bytes) -> str:
    return base64.b64encode(data).decode()
