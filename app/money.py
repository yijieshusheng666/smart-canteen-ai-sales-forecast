"""人民币在业务层使用 Decimal 元，在数据库使用整数分。"""
from decimal import Decimal, ROUND_HALF_UP

from sqlalchemy import BigInteger, TypeDecorator


def round_money(value) -> Decimal:
    return Decimal(str(value or 0)).quantize(Decimal("0.01"), rounding=ROUND_HALF_UP)


class Money(TypeDecorator):
    impl = BigInteger
    cache_ok = True

    def process_bind_param(self, value, dialect):
        return None if value is None else int(round_money(value) * 100)

    def process_result_value(self, value, dialect):
        return None if value is None else Decimal(value).scaleb(-2)
