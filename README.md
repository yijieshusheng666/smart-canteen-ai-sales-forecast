# 智膳 · SMART-CANTEEN

FastAPI、SQLAlchemy、scikit-learn、原生 ES Modules 和微信小程序实现的食堂预订系统。业务流程覆盖菜单排期、下单、支付、销量预测、备餐、取餐核销、评价、采购、经营复盘和对账。

## 本地演示

使用 Python 3.11，在项目根目录执行。已有 `.env` 时保留原文件，按需合并示例配置。

```powershell
python -m venv .venv
.\.venv\Scripts\python.exe -m pip install -r requirements.txt
if (-not (Test-Path .env)) { Copy-Item .env.example .env }
.\.venv\Scripts\python.exe run.py
```

打开 [Web 工作台](http://127.0.0.1:8000) 或 [接口文档](http://127.0.0.1:8000/docs)。示例配置显式开启演示模式和后台任务，将新数据存到 `data/demo/`。首次启动写入 90 天模拟午餐流水、近期排期、订单、评价和库存，先提供规则预测，再由后台训练模型。模型就绪后在 AI 预测页点击「重新触发预测」。已有数据库不会被重置，演示菜单过期后可由食堂管理员在菜单排期页发布新餐次。

演示账号统一使用 `123456`。登录页可选择账号，左侧跨岗位入口会在确认后退出当前会话并登录相应演示账号。正式环境按实际授权显示导航。多档口订单由食堂管理员统一核销，备餐员只能核销本档口的订单。

| 账号 | 岗位 | Web 主要操作 | 小程序 |
| --- | --- | --- | --- |
| diner01 | 就餐者 | 就餐点餐、我的订单、取餐码、退订和评价 | 点餐、支付、订单、取餐码、评价 |
| prep01 | 备餐员 | 备餐看板、出餐进度、核销、剩餐登记 | 备餐、核销 |
| manager01 | 食堂管理员 | 菜单排期、AI 预测、订单、经营复盘、财务对账、评价、备餐核销 | 核销 |
| store01 | 库管采购员 | 库存、供应商、采购申请、出库 | 个人信息 |
| nutri01 | 营养师 | 配方、营养与过敏原 | 个人信息 |
| sys01 | 系统管理员 | 系统设置、角色、词库、模型版本、审计日志 | 个人信息 |

`diner02` 用于体验首次绑定手机号。演示支付和校园卡不会扣款。当前身份验证使用本地用户表，尚未接入学校统一身份系统。演示环境含公开账号和模拟签名，限在隔离环境使用。

## 环境与部署

项目会自动读取根目录 `.env`，进程环境变量优先。未显式开启 `DEMO_MODE=1` 时按正式环境启动。

| 变量 | 含义 |
| --- | --- |
| `DEMO_MODE` | 默认 0。正式环境禁止模拟回调、演示密码和初始化演示数据 |
| `HOST`、`PORT`、`RELOAD`、`LOG_LEVEL` | 默认 `127.0.0.1`、`8000`、`0`、`info`，由 `run.py` 传给 Uvicorn |
| `APP_DATA_DIR`、`DATABASE_URL`、`SQL_ECHO` | 默认数据目录为 `data/`，默认数据库为目录下的 `smart_canteen.db`。可设置 `postgresql+psycopg2://USER:PASSWORD@HOST:5432/DB`。SQL 日志默认关闭 |
| `JWT_SECRET`、`PICKUP_CODE_SECRET`、`PAYMENT_CALLBACK_SECRET` | 正式环境必须分别提供三个独立的随机密钥，每个至少 32 个字符 |
| `CORS_ORIGINS` | 明确列出允许的来源，以英文逗号分隔。正式环境默认仅同源，拒绝通配符 |
| `SESSION_IDLE_MINUTES` | 默认 30。服务端校验每个登录会话的最后访问时间，超时后刷新令牌也失效 |
| `SCHEDULER_ENABLED`、`SCHEDULER_INTERVAL_SECONDS`、`AUTO_SETTLE_TIME` | 内置调度默认关闭，间隔默认 15 秒，自动对账默认 22:00。可按食堂关闭自动对账 |
| `WEATHER_FILE` | 可选 JSON 文件路径。正式环境未配置时使用缺测标记 |
| `PAYMENT_GATEWAY_URL`、`PAYMENT_GATEWAY_TOKEN` | 商户支付适配器的 HTTPS 地址和服务端令牌 |
| `OMP_NUM_THREADS` | 演示与容器默认设置为 1，限制模型并行线程数 |

正式部署使用独立的数据库、模型目录和密钥。可运行 `python -c "import secrets; print(secrets.token_urlsafe(48))"` 三次生成密钥，交由部署环境注入。初次上线需导入组织的食堂、档口、原料和账号，密码哈希使用 `app.security.hash_password` 生成。管理员和库管须归属食堂，备餐员还须归属该食堂下的有效档口。修改角色后原会话失效。

### 服务和任务进程

- 单机演示可设置 `SCHEDULER_ENABLED=1`。多进程部署将 API 的 `SCHEDULER_ENABLED` 设为 0，另启 `python -m app.scheduler`。该进程负责模型任务、关单、截单预测、未取餐标记和对账。所有进程使用一致的数据库、时区、密钥与可信的共享模型目录。
- SQLite 开启 WAL、外键和忙等待，关键写操作使用 `BEGIN IMMEDIATE`，调度互斥使用库文件旁的文件锁，适用于单机。跨主机部署使用 PostgreSQL，关键写入和调度任务通过数据库 advisory lock 互斥。关键写事务采用粗粒度串行化，试点前按实际并发量压测。
- 容器方式先准备 `.env`，再执行 `docker compose up --build -d`。API 绑定本机 8000 端口，独立 worker 在健康检查成功后启动，共享 `canteen-data` 卷。容器固定数据目录 `/srv/data`。切换环境时用独立的 Compose 项目名、数据卷和数据库。
- `GET /api/health` 执行 `SELECT 1`，数据库不可用时返回 503。`scheduler` 字段只表示当前 API 进程是否内置调度器。独立任务进程可查看 `docker compose logs worker` 和预测任务状态。

### 数据升级

升级前停止旧版写入并完整备份数据库与模型目录。SQLite 可使用在线备份接口，勿只复制仍在写入的主文件。启动时自动执行 Alembic，也可手动运行以下命令。

```sh
python -m alembic upgrade head
python -m alembic current
python -m alembic check
```

迁移会识别原始无版本表结构，将价格和金额换算为整数分，业务层以 Decimal 计算元。迁移后核对订单数量、总额与外键。旧库仅有一个食堂时可自动关联库存和采购，多个食堂时需要人工确认归属。订单与预测明细仅在档口唯一时回填。演示库另按原生成器的账号、食堂、流水格式和菜品恢复示例档口。未能归属的历史记录保留，训练时跳过。旧模型需重训。若需回退应用，恢复配套的数据库和模型备份，避免丢失新增的档口维度和配置。

## 业务规则与接口

### 预订和支付

菜单按食堂、日期和餐次组织，同菜可在多个档口售卖。下单明细传 `dish_id`、`stall_id`、`qty`。限购合并同餐次同菜的各档口份数。管理端可调整单品限购、默认截单提前量、未支付超时、未取餐限制及统计周期。订单保存成交价、促销标记和支付截止时间。未支付关单记为 `CLOSED`，逾期未取记为 `NO_SHOW`。截单前可申请退款。

下单、发起支付、退订、核销、离线同步、生成备餐计划、出库和批量采购使用 `Idempotency-Key`。同一操作重试使用同一个键，不同操作使用新键。缓存按用户、权限范围及运行环境隔离。

正式支付需接入商户适配器。网关未配置时发起支付仅生成 `PENDING` 记录，无模拟到账。应用使用 Bearer 令牌和幂等键访问以下接口。

1. `POST /checkout` 接收 `payment_no`、`order_no`、`amount`（元，两位小数）和 `channel`。Web 使用返回的 HTTPS `checkout_url`，小程序使用 `wx_payment` 内的微信支付参数。
2. 商户服务向 `POST /api/payments/callback` 异步提交 `payment_no`、`callback_id`、`status`、`amount`、`channel`、`sign`。签名为前五个字段按上述顺序以 `|` 连接、金额保留两位小数后，使用 `PAYMENT_CALLBACK_SECRET` 计算的 HMAC-SHA256 十六进制值。以服务端确认到账后的订单状态为准。
3. `POST /refund` 接收 `payment_no`、`amount`。仅当返回 `status=SUCCESS` 和匹配的支付单号时提交退款。渠道须支持幂等重试。超时或金额不符时核查原始流水。

财务页对比本系统订单与已记录的渠道流水，部分退款按净额计。经营复盘按用餐日汇总。采购申请按现存量、安全库存、在途数量和预测消耗计算，报价为空时标记待询价。提交后计入在途，不会自动向供应商发单或虚增库存。营养和过敏原来自配方及原料，审核词库在系统设置中维护。

### 预测与回滚

`POST /api/forecasts/train?canteen_id=1` 和 `POST /api/forecasts/backtest?canteen_id=1&days=30` 返回 HTTP 202。使用 `GET /api/forecasts/jobs/{id}` 查询排队、执行、成功或失败状态。模型任务保存在数据库，独立进程或内置调度器必须至少启用一种。

每个食堂按餐次、档口、菜品分别建模，历史价格按当日成交金额除以份数计算。校历参照[国务院办公厅 2026 年节假日安排](https://www.beijing.gov.cn/cs/gncs/zcwj/202603/t20260327_4568275.html)，考试周和校内活动需按实际校历更新。天气文件示例为 `{"2026-12-26":{"condition":"多云","temp_low":3,"temp_high":12,"precip_prob":20}}`。仅演示环境未指定文件时使用模拟天气。

模型采用 HistGradientBoostingRegressor，使用时间顺序验证和特征分组置换。历史不足四周采用同类菜品参考和价格修正。模型不可用时回退到规则预测。页面在历史预测不足时明确展示同期基线。80% 区间基于残差估计，回测仅覆盖有历史成交的日期。系统管理员可在模型版本页激活同结构历史版本。joblib 模型只从可信的应用数据目录加载。

### 终端与弱网

Web 端在 HTTPS 或 localhost 下注册 Service Worker，仅缓存应用外壳和静态资源。在线支付成功或打开取餐凭证后，当前标签页可在弱网时显示最近的有效取餐码。缓存最晚在取餐时段结束或空闲期限到达时失效，退出登录时清除。离线展示无法实时获知退款或核销结果，以现场服务端校验为准。

微信开发者工具导入项目根目录，配置 `project.config.json` 的 AppID 和 `miniprogram/config.js` 的请求域名。`develop` 默认连接本机 8000，可通过调试入口调整。`trial`、`release` 分别使用固定 HTTPS 域名，需替换 `.invalid` 占位并在微信后台配置合法域名，未配置时客户端拒绝发送请求。

## 项目结构与测试

| 路径 | 用途 |
| --- | --- |
| `app/api/`、`app/services/` | 接口、授权、业务服务和预测任务 |
| `app/config.py`、`app/database.py`、`app/models.py` | 环境配置、数据库和实体 |
| `web/` | Web 工作台、菜品示例图、静态缓存 |
| `miniprogram/`、`project.config.json` | 微信小程序及开发者工具配置 |
| `migrations/`、`alembic.ini` | 数据库版本迁移 |
| `Dockerfile`、`docker-compose.yml`、`.github/workflows/ci.yml` | 容器和持续集成 |
| `tests/`、`pyproject.toml`、`requirements.txt` | 测试、项目配置和依赖 |
| `需求规格说明书-基于AI销量预测的智慧食堂点餐系统.docx` | 原始需求规格说明书 |

```sh
python -m pytest -q
node --test tests/miniprogram.test.cjs
```

后端测试使用独立临时 SQLite 数据库，覆盖下单并发、核销、退款、模型、对账、会话、权限与任务互斥。Node 测试使用微信接口桩，验证环境、购物车和订单请求契约。发布前需在目标 PostgreSQL、微信真机、真实商户沙箱和实际部署网络下分别联调。
