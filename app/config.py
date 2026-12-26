"""系统配置。

所有可变参数通过环境变量或本文件集中管理，禁止在业务代码中硬编码地址、密钥与阈值。
非功能需求「配置项外置」的落地方式即为本文件 + 环境变量。
"""
from __future__ import annotations

import os
from pathlib import Path

from dotenv import load_dotenv

BASE_DIR = Path(__file__).resolve().parent.parent
load_dotenv(BASE_DIR / ".env")
DEMO_MODE = os.getenv("DEMO_MODE") == "1"
_default_origins = "http://127.0.0.1:8000,http://localhost:8000" if DEMO_MODE else ""
CORS_ORIGINS = [o.strip() for o in os.getenv("CORS_ORIGINS", _default_origins).split(",") if o.strip()]
PAYMENT_GATEWAY_URL = os.getenv("PAYMENT_GATEWAY_URL", "").rstrip("/")
PAYMENT_GATEWAY_TOKEN = os.getenv("PAYMENT_GATEWAY_TOKEN")
WEATHER_FILE = os.getenv("WEATHER_FILE")
DATA_DIR = Path(os.getenv("APP_DATA_DIR", str(BASE_DIR / "data")))
MODEL_DIR = DATA_DIR / "models"
DB_FILE = DATA_DIR / "smart_canteen.db"

DATABASE_URL = os.getenv("DATABASE_URL", f"sqlite:///{DB_FILE}")
SQL_ECHO = os.getenv("SQL_ECHO", "0") == "1"

# 密钥类配置：开发默认值仅用于本地运行，生产环境必须通过环境变量覆盖
JWT_SECRET = os.getenv("JWT_SECRET") or ("smart-canteen-dev-jwt-secret" if DEMO_MODE else "")
JWT_ALGORITHM = "HS256"
ACCESS_TOKEN_MINUTES = 120          # 访问令牌两小时（SRS 6.2）
REFRESH_TOKEN_DAYS = 7              # 刷新令牌七天（SRS 6.2）
PICKUP_CODE_SECRET = os.getenv("PICKUP_CODE_SECRET") or ("smart-canteen-dev-pickup-secret" if DEMO_MODE else "")
PAYMENT_CALLBACK_SECRET = os.getenv("PAYMENT_CALLBACK_SECRET") or ("smart-canteen-dev-callback-secret" if DEMO_MODE else "")
SESSION_IDLE_MINUTES = int(os.getenv("SESSION_IDLE_MINUTES", "30"))


def validate_config():
    if SCHEDULER_INTERVAL_SECONDS <= 0:
        raise RuntimeError("调度间隔必须大于零")
    if SESSION_IDLE_MINUTES <= 0 or "*" in CORS_ORIGINS:
        raise RuntimeError("请配置正数空闲时间和明确的 CORS_ORIGINS")
    if DEMO_MODE:
        return
    if PAYMENT_GATEWAY_URL and (not PAYMENT_GATEWAY_URL.startswith("https://") or not PAYMENT_GATEWAY_TOKEN):
        raise RuntimeError("支付适配器必须使用 HTTPS 并设置 PAYMENT_GATEWAY_TOKEN")
    secrets = (JWT_SECRET, PICKUP_CODE_SECRET, PAYMENT_CALLBACK_SECRET)
    if len(set(secrets)) != 3 or any(
        len(s.strip()) < 32 or len(set(s)) < 10 or s.startswith(("smart-canteen-dev-", "change-me"))
        for s in secrets
    ):
        raise RuntimeError("生产环境必须分别设置三个独立的随机密钥（至少32字符）："
                           "JWT_SECRET, PICKUP_CODE_SECRET, PAYMENT_CALLBACK_SECRET")

APP_NAME = "SMART-CANTEEN 智慧食堂点餐系统"
APP_VERSION = "1.0.0"

# ---------------------------------------------------------------------------
# 角色与权限（SRS 表 2-1、表 2-2）
# ---------------------------------------------------------------------------
ROLE_BITS = {
    "DINER": 1,            # 就餐者
    "PREP": 2,             # 备餐员
    "CANTEEN_ADMIN": 4,    # 食堂管理员
    "STOREKEEPER": 8,      # 库管采购员
    "NUTRITIONIST": 16,    # 营养师
    "SYS_ADMIN": 32,       # 系统管理员
    "FORECAST_ENGINE": 64, # 预测引擎（系统角色）
}
ROLE_LABELS = {
    "DINER": "就餐者",
    "PREP": "备餐员",
    "CANTEEN_ADMIN": "食堂管理员",
    "STOREKEEPER": "库管采购员",
    "NUTRITIONIST": "营养师",
    "SYS_ADMIN": "系统管理员",
    "FORECAST_ENGINE": "预测引擎",
}

# 功能 -> {角色: "read"|"write"}，— 表示无权限
PERMISSIONS = {
    "menu_browse_order": {"DINER": "write", "PREP": "read", "CANTEEN_ADMIN": "read",
                          "STOREKEEPER": "read", "NUTRITIONIST": "read"},
    "order_cancel": {"DINER": "write", "CANTEEN_ADMIN": "write"},
    "pickup_verify": {"DINER": "read", "PREP": "write", "CANTEEN_ADMIN": "write"},
    "menu_price": {"CANTEEN_ADMIN": "write", "NUTRITIONIST": "read"},
    "forecast": {"CANTEEN_ADMIN": "write"},
    "prep_plan": {"PREP": "read", "CANTEEN_ADMIN": "write", "STOREKEEPER": "read"},
    "inventory_purchase": {"PREP": "read", "CANTEEN_ADMIN": "read", "STOREKEEPER": "write"},
    "nutrition_label": {"DINER": "read", "PREP": "read", "CANTEEN_ADMIN": "read",
                        "NUTRITIONIST": "write"},
    "waste": {"PREP": "write", "CANTEEN_ADMIN": "write"},
    "review": {"CANTEEN_ADMIN": "write"},
    "reports": {"PREP": "read", "CANTEEN_ADMIN": "read", "STOREKEEPER": "read",
                "NUTRITIONIST": "read", "SYS_ADMIN": "read"},
    "reconcile": {"CANTEEN_ADMIN": "write"},
    "system_config": {"SYS_ADMIN": "write"},
}

# ---------------------------------------------------------------------------
# 餐次与取餐时段（SRS 3.2 示例：11:40-12:00、12:00-12:20）
# 时段容量 = 档口每小时出餐能力 * 时段分钟数 / 60（SRS 3.2「容量依据窗口出餐能力设定」）
# ---------------------------------------------------------------------------
MEAL_TYPES = ("BREAKFAST", "LUNCH", "DINNER")
MEAL_LABELS = {"BREAKFAST": "早餐", "LUNCH": "午餐", "DINNER": "晚餐"}
MEAL_SLOTS = {
    "BREAKFAST": ["07:30-07:50", "07:50-08:10"],
    "LUNCH": ["11:40-12:00", "12:00-12:20"],
    "DINNER": ["17:40-18:00", "18:00-18:20"],
}

CUTOFF_MINUTES_BEFORE_SLOT = 30     # 截单时间默认为取餐时段开始前三十分钟
UNPAID_TIMEOUT_MINUTES = 15         # 未支付订单十五分钟自动关闭
SLOT_OCCUPY_STATUSES = ("UNPAID", "PAID", "PREPARING", "READY", "COMPLETED")
MAX_QTY_PER_DISH_PER_USER = 3       # 预订限额：单用户单菜品限购份数

NO_SHOW_LIMIT = 3                   # 连续/近七天未取餐次数上限
NO_SHOW_BLOCK_DAYS = 7              # 限制预订天数

ORDER_STATUS_LABELS = {
    "UNPAID": "待支付",
    "PAID": "已支付",
    "PREPARING": "备餐中",
    "READY": "待取餐",
    "COMPLETED": "已完成",
    "REFUNDED": "已退款",
    "CLOSED": "已关闭",     # 未支付取消/超时关闭（业务规则要求，见 README 说明）
    "NO_SHOW": "未取餐",    # 时段结束未核销（业务规则要求，见 README 说明）
}
MENU_STATUS_LABELS = {
    "MENU_PUBLISHED": "菜单已发布",
    "ORDERING": "开放预订中",
    "CUTOFF": "已截单",
    "FORECASTING": "销量预测中",
    "PREPARING": "备餐中",
    "SERVING": "取餐核销中",
    "SETTLED": "已结算",
    "REVIEWED": "已复盘",
}
MENU_ITEMS_STATUS = ("SELLING", "SOLD_OUT", "OFF_SHELF")
MENU_ITEM_STATUS_LABELS = {"SELLING": "可售", "SOLD_OUT": "售罄", "OFF_SHELF": "停售"}
PAY_CHANNELS = ("CAMPUS_CARD", "WECHAT", "ALIPAY")
PAY_CHANNEL_LABELS = {"CAMPUS_CARD": "校园卡余额", "WECHAT": "微信支付", "ALIPAY": "支付宝"}
ADJUST_REASONS = ("临时活动", "设备故障", "供应商缺货", "天气预报突变", "其他")

# ---------------------------------------------------------------------------
# 预测（SRS 3.2、6.4）
# ---------------------------------------------------------------------------
FORECAST_HISTORY_DAYS = 180         # 训练可用历史窗口
COLD_START_DAYS = 28                # 上新不足四周使用冷启动策略
FORECAST_MIN_TRAIN_DAYS = 30        # 训练最少样本天数
FORECAST_CI_Z = 1.2816              # 80% 置信区间
FORECAST_DEFAULT_QTY = 30           # 无任何历史时的兜底值
FORECAST_PRICE_ELASTICITY = -0.9    # 冷启动价格弹性修正
WEATHER_CACHE_VERSION = "mock-weather-v1"

# 节假日与调休（演示用校历数据，可由后勤部门替换为结构化导入文件）
def _date_range(start: str, end: str) -> set[str]:
    from datetime import date, timedelta
    s = date.fromisoformat(start)
    e = date.fromisoformat(end)
    out = set()
    while s <= e:
        out.add(s.isoformat())
        s += timedelta(days=1)
    return out

HOLIDAYS = (
    {"2026-01-01", "2026-01-02", "2026-01-03"}
    | _date_range("2026-02-15", "2026-02-23")
    | _date_range("2026-04-04", "2026-04-06")
    | _date_range("2026-05-01", "2026-05-05")
    | _date_range("2026-06-19", "2026-06-21")
    | _date_range("2026-09-25", "2026-09-27")
    | _date_range("2026-10-01", "2026-10-07")
    | {"2027-01-01"}
)
ADJUSTED_WORKDAYS = {"2026-01-04", "2026-02-14", "2026-02-28", "2026-05-09", "2026-09-20", "2026-10-10"}
EXAM_WEEKS = _date_range("2026-06-15", "2026-06-30") | _date_range("2026-12-21", "2027-01-10")
# 校历事件（crumb：仅作特征，不做额外功能）
SCHOOL_EVENTS = {
    "2026-09-10": "迎新",
    "2026-12-31": "跨年活动",
}

# ---------------------------------------------------------------------------
# 业务阈值
# ---------------------------------------------------------------------------
LOW_STOCK_ALERT = True
PURCHASE_FORECAST_DAYS = 3          # 采购建议综合未来三日预测需求
WASTE_ALERT_RATIO = 0.30            # 单菜品剩餐率连续三日超过 30%
REVIEW_LOW_SCORE = 3.0              # 评价低于阈值提醒管理员
REPORT_EXPORT_LIMIT = 10000         # 单次导出上限
SENSITIVE_WORDS = ("垃圾", "难吃死了", "骗子", "傻", "滚")
AUTO_SETTLE_TIME = os.getenv("AUTO_SETTLE_TIME", "22:00")
SCHEDULER_ENABLED = os.getenv("SCHEDULER_ENABLED", "0") == "1"
SCHEDULER_INTERVAL_SECONDS = int(os.getenv("SCHEDULER_INTERVAL_SECONDS", "15"))

# 演示数据：90 天历史流水，满足模型对不少于 90 天历史的要求
SEED_HISTORY_DAYS = 90
SEED_RANDOM_SEED = 20261206

# 时段核销失败锁定（连续多次失败锁定该码十分钟）
PICKUP_FAIL_LIMIT = 5
PICKUP_LOCK_MINUTES = 10
