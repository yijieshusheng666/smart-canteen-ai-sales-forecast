from __future__ import annotations

import logging
from contextlib import asynccontextmanager
from datetime import datetime

from fastapi import FastAPI, Request
from fastapi.exceptions import RequestValidationError
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, JSONResponse, Response
from fastapi.staticfiles import StaticFiles
from starlette.exceptions import HTTPException as StarletteHTTPException

from . import config
from .api import admin, auth, forecast, menus, orders, pickup, prep, reports, reviews, settings
from .common import BizError, fail_body, ok
from sqlalchemy import text
from sqlalchemy.exc import SQLAlchemyError
from .database import engine, init_db, singleton
from .scheduler import scheduler
from .seed import seed_if_empty

logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s %(levelname)s [%(name)s] %(message)s",
)
logger = logging.getLogger("smart_canteen")


@asynccontextmanager
async def lifespan(app: FastAPI):
    config.validate_config()
    with singleton("startup", wait=True) as acquired:
        if not acquired:
            raise RuntimeError("数据库初始化超时")
        init_db()
        if config.DEMO_MODE:
            logger.warning("演示环境，仅用于模拟支付和测试数据")
            seed_if_empty()
    if config.SCHEDULER_ENABLED:
        scheduler.start()
    yield
    scheduler.stop()


app = FastAPI(
    title=config.APP_NAME,
    version=config.APP_VERSION,
    description="面向高校/园区食堂的预测—预订—备餐—核销—复盘一体化运营平台",
    lifespan=lifespan,
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=config.CORS_ORIGINS,
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)


@app.exception_handler(BizError)
async def biz_error_handler(request: Request, exc: BizError):
    return JSONResponse(
        status_code=exc.http_status,
        content=fail_body(exc.code, exc.message, exc.data),
    )


@app.exception_handler(RequestValidationError)
async def validation_error_handler(request: Request, exc: RequestValidationError):
    errors = []
    for err in exc.errors():
        errors.append({"loc": [str(x) for x in err.get("loc", [])], "msg": err.get("msg", "")})
    return JSONResponse(status_code=400, content=fail_body(40001, "请求参数校验失败", {"errors": errors}))


@app.exception_handler(StarletteHTTPException)
async def http_error_handler(request: Request, exc: StarletteHTTPException):
    return JSONResponse(status_code=exc.status_code,
                        content=fail_body(exc.status_code * 100, str(exc.detail), None))


@app.exception_handler(Exception)
async def unhandled_error_handler(request: Request, exc: Exception):
    logger.exception("unhandled error: %s", exc)
    return JSONResponse(status_code=500, content=fail_body(50000, "服务内部错误", None))


@app.get("/api/health")
def health():
    try:
        with engine.connect() as conn:
            conn.execute(text("SELECT 1"))
    except SQLAlchemyError:
        return JSONResponse(status_code=503, content=fail_body(50301, "数据库不可用", {"database": "down"}))
    return ok({
        "database": "up",
        "demo_mode": config.DEMO_MODE,
        "settle_time": config.AUTO_SETTLE_TIME,
        "interval": config.SCHEDULER_INTERVAL_SECONDS,
        "idle_minutes": config.SESSION_IDLE_MINUTES,
        "weather": "file" if config.WEATHER_FILE else ("mock" if config.DEMO_MODE else "disabled"),
        "app": config.APP_NAME,
        "version": config.APP_VERSION,
        "time": datetime.now().isoformat(timespec="seconds"),
        "scheduler": "running" if scheduler.running else "disabled",
    })


for router in (auth.router, menus.router, orders.router, pickup.router,
               forecast.router, prep.router, reports.router, reviews.router, settings.router, admin.router):
    app.include_router(router)

WEB_DIR = config.BASE_DIR / "web"
app.mount("/static", StaticFiles(directory=WEB_DIR), name="static")


@app.get("/")
def index():
    return FileResponse(WEB_DIR / "index.html")


@app.get("/sw.js")
def service_worker():
    return FileResponse(WEB_DIR / "sw.js", media_type="application/javascript",
                        headers={"Cache-Control": "no-cache"})


@app.get("/favicon.ico")
def favicon():
    return Response(status_code=204)
