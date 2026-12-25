"""测试环境：独立临时数据库，关闭后台定时器。"""
from __future__ import annotations

import os
import tempfile

_TMP_DIR = tempfile.mkdtemp(prefix="smart_canteen_test_")
os.environ["APP_DATA_DIR"] = _TMP_DIR
os.environ["DATABASE_URL"] = f"sqlite:///{_TMP_DIR}/test.db"
os.environ["SCHEDULER_ENABLED"] = "0"
os.environ["JWT_SECRET"] = "test-jwt-secret"
os.environ["PICKUP_CODE_SECRET"] = "test-pickup-secret"
os.environ["PAYMENT_CALLBACK_SECRET"] = "test-callback-secret"
