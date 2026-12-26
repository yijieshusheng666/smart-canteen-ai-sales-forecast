"""演示数据初始化。

数据口径：
- 90 天历史流水，满足「预测模型依赖不少于九十天历史流水」的约束。
- 历史流水直接写为已完成订单，作为模型训练与报表的真实数据来源。
- 天气、校历为确定性模拟数据（外部接口未接入），特征构建与演示数据共用同一函数。
- 库存初始批次含一项低于安全库存的原料，便于演示库存告警。
"""

from __future__ import annotations

import random
from datetime import date, datetime, time, timedelta

from sqlalchemy.orm import Session

from . import config, models, security
from .common import now
from .database import SessionLocal, init_db
from .money import round_money
from .services import forecast_service, nutrition_service

DEMO_PASSWORD = "123456"
CAMPUS = "CAMPUS-001"


def _dish_specs():
    return [
        # name, category, price, tags, stall_index, base_demand, recipe
        ("红烧肉盖饭", "盖饭", 16.0, ["咸鲜", "下饭"], 0, 55, [(1, 0.12), (2, 0.10), (13, 0.01), (14, 0.01)]),
        (
            "宫保鸡丁盖饭",
            "盖饭",
            14.0,
            ["微辣", "酸甜"],
            0,
            45,
            [(1, 0.12), (3, 0.09), (13, 0.01), (14, 0.01)],
        ),
        (
            "番茄炒蛋盖饭",
            "盖饭",
            12.0,
            ["酸甜", "家常"],
            0,
            40,
            [(1, 0.12), (5, 0.12), (4, 0.08), (13, 0.01)],
        ),
        ("牛肉拉面", "汤面", 15.0, ["汤面", "咸鲜"], 1, 50, [(6, 0.15), (7, 0.08), (8, 0.02), (15, 0.003)]),
        ("香菇鸡丝面", "汤面", 13.0, ["清淡", "汤面"], 1, 35, [(6, 0.15), (3, 0.08), (8, 0.03), (15, 0.003)]),
        ("鸡胸沙拉", "轻食", 18.0, ["低脂", "清淡"], 2, 28, [(3, 0.10), (9, 0.10), (5, 0.05), (13, 0.005)]),
        ("藜麦蔬菜碗", "轻食", 17.0, ["低脂", "高纤"], 2, 22, [(10, 0.06), (9, 0.08), (5, 0.05), (12, 0.05)]),
        ("酸奶水果杯", "甜品", 9.0, ["酸甜", "冷藏"], 2, 30, [(11, 0.12), (12, 0.08)]),
        ("红烧牛肉饭", "盖饭", 18.0, ["咸鲜", "浓郁"], 0, 42, [(1, 0.12), (7, 0.09), (5, 0.04), (14, 0.01)]),
        (
            "鱼香肉丝盖饭",
            "盖饭",
            15.0,
            ["微辣", "下饭"],
            0,
            38,
            [(1, 0.12), (2, 0.08), (8, 0.03), (14, 0.01), (13, 0.01)],
        ),
    ]


def _material_specs():
    # name, unit, category, supplier, safety_stock, allergens, kcal, protein, fat, carb, sodium(per 100g)
    return [
        ("大米", "kg", "主食", "恒丰粮油", 80, [], 346, 7.4, 0.8, 77.9, 2),
        ("五花肉", "kg", "肉类", "正大食品", 40, [], 395, 13.6, 37.0, 2.4, 60),
        ("鸡胸肉", "kg", "肉类", "正大食品", 30, [], 133, 19.4, 5.0, 2.5, 63),
        ("鸡蛋", "kg", "蛋类", "德青源", 20, ["蛋类"], 144, 13.3, 8.8, 2.8, 131),
        ("番茄", "kg", "蔬菜", "绿源蔬菜", 25, [], 18, 0.9, 0.2, 3.9, 5),
        ("面粉", "kg", "主食", "恒丰粮油", 60, ["含麸质谷物"], 364, 10.3, 1.0, 75.0, 3),
        ("牛肉", "kg", "肉类", "正大食品", 20, [], 125, 19.9, 4.2, 2.0, 84),
        ("香菇", "kg", "蔬菜", "绿源蔬菜", 15, [], 26, 2.2, 0.3, 5.2, 1),
        ("生菜", "kg", "蔬菜", "绿源蔬菜", 18, [], 13, 1.4, 0.2, 2.0, 28),
        ("藜麦", "kg", "主食", "恒丰粮油", 10, [], 368, 14.1, 6.1, 64.0, 5),
        ("酸奶", "kg", "乳制品", "光明乳业", 12, ["乳制品"], 72, 3.2, 3.0, 9.3, 50),
        ("苹果", "kg", "水果", "鲜果仓", 20, [], 52, 0.3, 0.1, 14.0, 1),
        ("食用油", "L", "调味品", "金龙鱼", 15, [], 899, 0.0, 99.9, 0.0, 0),
        ("酱油", "L", "调味品", "海天味业", 10, ["大豆", "含麸质谷物"], 63, 5.6, 0.1, 10.0, 5757),
        ("食盐", "kg", "调味品", "中盐", 5, [], 0, 0.0, 0.0, 0.0, 38758),
    ]


def _user_specs():
    return [
        # campus_uid, nickname, phone, roles, canteen_id, stall_id
        ("diner01", "张同学", "13800000001", ["DINER"], None, None),
        ("diner02", "李同学", None, ["DINER"], None, None),
        ("diner03", "王同学", "13800000003", ["DINER"], None, None),
        ("diner04", "赵同学", "13800000004", ["DINER"], None, None),
        ("diner05", "陈同学", "13800000005", ["DINER"], None, None),
        ("diner06", "刘同学", "13800000006", ["DINER"], None, None),
        ("diner07", "周同学", "13800000007", ["DINER"], None, None),
        ("diner08", "吴同学", "13800000008", ["DINER"], None, None),
        ("prep01", "王师傅", "13900000001", ["PREP"], 1, 1),
        ("prep02", "刘师傅", "13900000002", ["PREP"], 1, 2),
        ("staff01", "兼职员工", "13900000003", ["DINER", "PREP"], 1, 2),
        ("manager01", "陈经理", "13600000001", ["CANTEEN_ADMIN"], 1, None),
        ("store01", "赵库管", "13600000002", ["STOREKEEPER"], 1, None),
        ("nutri01", "孙营养师", "13600000003", ["NUTRITIONIST"], None, None),
        ("sys01", "系统管理员", "13600000004", ["SYS_ADMIN"], None, None),
    ]


def _choose_demo_menu_slot(at: datetime) -> tuple[date, str]:
    """选择最近一个仍可预订（截单时间晚于当前时间 10 分钟）的日期与餐次。"""
    for offset in (0, 1, 2):
        d = at.date() + timedelta(days=offset)
        for meal in config.MEAL_TYPES:
            slot = config.MEAL_SLOTS[meal][0]
            first_start = datetime.combine(d, time.fromisoformat(slot.split("-")[0]))
            cutoff = first_start - timedelta(minutes=config.CUTOFF_MINUTES_BEFORE_SLOT)
            if cutoff > at + timedelta(minutes=10):
                return d, meal
    return at.date() + timedelta(days=1), "LUNCH"


def _demand_for(dish_id: int, base: int, d: date, rng: random.Random) -> int:
    weekday_factor = {0: 1.0, 1: 1.02, 2: 1.03, 3: 1.05, 4: 1.12, 5: 0.78, 6: 0.72}[d.weekday()]
    iso = d.isoformat()
    holiday_factor = 0.65 if iso in config.HOLIDAYS else 1.0
    exam_factor = 0.90 if iso in config.EXAM_WEEKS else 1.0
    weather = forecast_service.mock_weather(d)
    weather_factor = {"晴": 1.02, "多云": 1.0, "阴": 0.98, "小雨": 0.90, "中雨": 0.82}[weather["condition"]]
    cold_factor = 0.94 if weather["temp_low"] < 3 else 1.0
    noise = max(0.75, min(1.25, rng.gauss(1.0, 0.08)))
    return max(
        0,
        int(
            round(base * weekday_factor * holiday_factor * exam_factor * weather_factor * cold_factor * noise)
        ),
    )


def seed_all(db: Session) -> dict:
    if db.query(models.AppUser).count() > 0:
        return {"seeded": False, "reason": "数据已存在"}

    rng = random.Random(config.SEED_RANDOM_SEED)
    stats: dict = {"seeded": True}

    canteen = models.Canteen(
        name="第一食堂",
        campus_id=CAMPUS,
        open_hours={"BREAKFAST": "07:00-09:00", "LUNCH": "11:00-13:00", "DINNER": "17:00-19:30"},
        status="ACTIVE",
    )
    db.add(canteen)
    db.flush()
    stalls = []
    for name, capacity in (("热菜档", 200), ("面食档", 150), ("轻食档", 100)):
        stall = models.Stall(canteen_id=canteen.id, name=name, capacity_per_hour=capacity, status="ACTIVE")
        db.add(stall)
        stalls.append(stall)
    db.flush()

    # 原料
    materials = {}
    suppliers = {}
    for name, unit, cat, supplier, safety, allergens, kcal, protein, fat, carb, sodium in _material_specs():
        m = models.Material(
            name=name,
            unit=unit,
            category=cat,
            supplier=supplier,
            safety_stock=safety,
            allergens=allergens,
            calories_100=kcal,
            protein_100=protein,
            fat_100=fat,
            carb_100=carb,
            sodium_100=sodium,
        )
        db.add(m)
        materials[name] = m
        if supplier not in suppliers:
            suppliers[supplier] = models.Supplier(name=supplier, canteen_id=canteen.id)
            db.add(suppliers[supplier])
        suppliers[supplier].materials.append(m)
    db.flush()

    # 菜品与配方
    material_list = list(materials.values())
    dishes = []
    dish_base = {}
    dish_stall = {}
    for idx, (name, cat, price, tags, stall_idx, base, recipe_indices) in enumerate(_dish_specs(), start=1):
        dish = models.Dish(
            name=name, category=cat, price=round_money(price), image_url="", taste_tags=tags, status="ACTIVE"
        )
        db.add(dish)
        db.flush()
        dish_stall[dish.id] = stalls[stall_idx].id
        recipe = [
            {"material_id": material_list[mid - 1].id, "qty_per_serving": qty} for mid, qty in recipe_indices
        ]
        nutrition_service.recompute_nutrition(db, dish.id, recipe)
        dishes.append(dish)
        dish_base[dish.id] = base
    db.flush()

    # 用户
    pwd_hash = security.hash_password(DEMO_PASSWORD)
    users = {}
    for uid, nickname, phone, roles, canteen_id, stall_id in _user_specs():
        u = models.AppUser(
            campus_uid=uid,
            nickname=nickname,
            phone=phone,
            password_hash=pwd_hash,
            role_mask=security.mask_from_roles(roles),
            canteen_id=canteen.id if canteen_id else None,
            stall_id=stalls[stall_id - 1].id if stall_id else None,
            status="ACTIVE",
        )
        db.add(u)
        users[uid] = u
    system_user = models.AppUser(
        campus_uid="SYSTEM_FORECAST",
        nickname="预测引擎",
        password_hash=security.hash_password(security.b64(rng.randbytes(24))),
        role_mask=security.mask_from_roles(["FORECAST_ENGINE"]),
        status="ACTIVE",
    )
    db.add(system_user)
    db.flush()

    diner_ids = [users[f"diner{i:02d}"].id for i in range(1, 9)]
    stats["users"] = len(users) + 1

    # 历史流水（90 天）
    today = date.today()
    order_rows, item_rows = [], []
    oid, iid = 0, 0
    history_start = today - timedelta(days=config.SEED_HISTORY_DAYS)
    for offset in range(config.SEED_HISTORY_DAYS):
        d = history_start + timedelta(days=offset)
        for dish in dishes:
            demand = _demand_for(dish.id, dish_base[dish.id], d, rng)
            remaining = demand
            slot = "11:40-12:00" if rng.random() < 0.55 else "12:00-12:20"
            while remaining > 0:
                qty = min(remaining, rng.choice([1, 1, 2, 2, 3]))
                remaining -= qty
                oid += 1
                iid += 1
                created = datetime.combine(d, time(11, 20)) + timedelta(minutes=rng.randint(0, 45))
                amount = round(dish.price * qty, 2)
                order_rows.append(
                    {
                        "id": oid,
                        "order_no": f"H{d.strftime('%Y%m%d')}{oid:06d}",
                        "user_id": rng.choice(diner_ids),
                        "canteen_id": canteen.id,
                        "menu_id": None,
                        "serve_date": d,
                        "meal_type": "LUNCH",
                        "pickup_slot": slot,
                        "note": "",
                        "amount": amount,
                        "pay_channel": "CAMPUS_CARD",
                        "status": "COMPLETED",
                        "created_at": created,
                        "paid_at": created + timedelta(seconds=40),
                        "updated_at": created,
                    }
                )
                item_rows.append(
                    {
                        "id": iid,
                        "order_id": oid,
                        "dish_id": dish.id,
                        "qty": qty,
                        "stall_id": dish_stall[dish.id],
                        "unit_price": dish.price,
                        "amount": amount,
                    }
                )
    db.bulk_insert_mappings(models.OrderMain, order_rows)
    db.bulk_insert_mappings(models.OrderItem, item_rows)
    stats["history_orders"] = len(order_rows)

    # 两笔昨日已完成订单，供就餐者评价与报表演示
    demo_orders = []
    for idx, dish in enumerate(dishes[:2], start=1):
        oid += 1
        iid += 1
        d = today - timedelta(days=1)
        created = datetime.combine(d, time(11, 45)) + timedelta(minutes=idx * 5)
        amount = round(dish.price, 2)
        order_rows_demo = {
            "id": oid,
            "order_no": f"DEMO{d.strftime('%Y%m%d')}{oid:04d}",
            "user_id": users["diner01"].id,
            "canteen_id": canteen.id,
            "menu_id": None,
            "serve_date": d,
            "meal_type": "LUNCH",
            "pickup_slot": "11:40-12:00",
            "note": "",
            "amount": amount,
            "pay_channel": "CAMPUS_CARD",
            "status": "COMPLETED",
            "created_at": created,
            "paid_at": created + timedelta(seconds=30),
            "updated_at": created,
        }
        demo_orders.append(order_rows_demo)
        db.bulk_insert_mappings(models.OrderMain, [order_rows_demo])
        db.bulk_insert_mappings(
            models.OrderItem,
            [
                {
                    "id": iid,
                    "order_id": oid,
                    "dish_id": dish.id,
                    "qty": 1,
                    "stall_id": dish_stall[dish.id],
                    "unit_price": dish.price,
                    "amount": amount,
                }
            ],
        )
        db.bulk_insert_mappings(
            models.PickupRecord,
            [
                {
                    "order_id": oid,
                    "pickup_code": security.generate_pickup_code(
                        order_rows_demo["order_no"], order_rows_demo["user_id"], created
                    ),
                    "verified_by": users["prep01"].id,
                    "verified_at": created + timedelta(minutes=10),
                    "channel": "MANUAL",
                }
            ],
        )

    # 菜单（最近可预订餐次）
    menu_date, meal_type = _choose_demo_menu_slot(now())
    slot = config.MEAL_SLOTS[meal_type][0]
    first_start = datetime.combine(menu_date, time.fromisoformat(slot.split("-")[0]))
    cutoff = first_start - timedelta(minutes=config.CUTOFF_MINUTES_BEFORE_SLOT)
    menu = models.Menu(
        canteen_id=canteen.id,
        serve_date=menu_date,
        meal_type=meal_type,
        publish_at=now() - timedelta(minutes=5),
        cutoff_at=cutoff,
        status="ORDERING",
    )
    db.add(menu)
    db.flush()
    for idx, dish in enumerate(dishes):
        stall = stalls[[0, 0, 0, 1, 1, 2, 2, 2, 0, 0][idx]]
        db.add(
            models.MenuItem(
                menu_id=menu.id,
                stall_id=stall.id,
                dish_id=dish.id,
                planned_qty=max(20, int(dish_base[dish.id] * 1.25)),
                status="SELLING",
            )
        )
    stats["menu_id"] = menu.id
    stats["menu_date"] = menu_date.isoformat()
    stats["meal_type"] = meal_type

    # 库存批次
    for m in materials.values():
        total = {
            "大米": 300,
            "五花肉": 200,
            "鸡胸肉": 150,
            "鸡蛋": 100,
            "番茄": 120,
            "面粉": 250,
            "牛肉": 100,
            "香菇": 80,
            "生菜": 90,
            "藜麦": 50,
            "酸奶": 8,
            "苹果": 100,
            "食用油": 60,
            "酱油": 50,
            "食盐": 30,
        }[m.name]
        db.add(
            models.InventoryBatch(
                canteen_id=canteen.id,
                material_id=m.id,
                batch_no=f"B{m.id:02d}-01",
                qty=round(total * 0.6, 3),
                unit=m.unit,
                inbound_at=now() - timedelta(days=10),
                expire_at=now() + timedelta(days=40),
            )
        )
        db.add(
            models.InventoryBatch(
                canteen_id=canteen.id,
                material_id=m.id,
                batch_no=f"B{m.id:02d}-02",
                qty=round(total * 0.4, 3),
                unit=m.unit,
                inbound_at=now() - timedelta(days=3),
                expire_at=now() + timedelta(days=60),
            )
        )

    # 只在新建演示库时关联一周的历史菜单、渠道流水和评价。
    db.flush()
    for days in range(1, 7):
        day = today - timedelta(days=days)
        start = datetime.combine(day, time(11, 10))
        past = models.Menu(
            canteen_id=canteen.id,
            serve_date=day,
            meal_type="LUNCH",
            publish_at=start - timedelta(days=1),
            cutoff_at=start,
            status="SETTLED",
        )
        db.add(past)
        db.flush()
        for index, dish in enumerate(dishes):
            entries = (
                db.query(models.OrderMain, models.OrderItem)
                .join(models.OrderItem, models.OrderItem.order_id == models.OrderMain.id)
                .filter(
                    models.OrderMain.serve_date == day,
                    models.OrderItem.dish_id == dish.id,
                    models.OrderMain.order_no.like("H%"),
                )
                .all()
            )
            sold = sum(item.qty for _, item in entries)
            db.add(
                models.MenuItem(
                    menu_id=past.id,
                    stall_id=dish_stall[dish.id],
                    dish_id=dish.id,
                    planned_qty=sold,
                    sold_qty=sold,
                    prepared_qty=sold,
                    status="SOLD_OUT",
                )
            )
            for order, _ in entries:
                order.menu_id = past.id
                order.pay_channel = "WECHAT" if order.id % 3 == 0 else "CAMPUS_CARD"
                db.add(
                    models.PaymentTransaction(
                        payment_no="P" + order.order_no,
                        order_id=order.id,
                        order_no=order.order_no,
                        channel=order.pay_channel,
                        amount=order.amount,
                        status="SUCCESS",
                        created_at=order.created_at,
                        paid_at=order.paid_at,
                    )
                )
            if days == 1 and index < 5 and entries:
                score = [4, 5, 5, 3, 5][index]
                db.add(
                    models.Review(
                        order_id=entries[0][0].id,
                        dish_id=dish.id,
                        score_json={k: score for k in ("口味", "分量", "温度", "性价比")},
                        content=[
                            "肉很软，酱汁稍微有点咸。",
                            "花生很香，下次还点。",
                            "番茄酸甜，分量刚好。",
                            "希望可以单独放辣椒。",
                            "汤很鲜，出餐也很快。",
                        ][index],
                        status="PENDING_REVIEW" if index == 0 else "APPROVED",
                        created_at=now() - timedelta(minutes=10 * index),
                    )
                )
    if db.bind.dialect.name == "postgresql":
        from sqlalchemy import text

        for table in ("order_main", "order_item"):
            db.execute(text(f"SELECT setval(pg_get_serial_sequence('{table}', 'id'), MAX(id)) FROM {table}"))
    for index, item in enumerate(menu.items[:6]):
        dish = item.dish
        created = now() - timedelta(minutes=index + 1)
        channel = "WECHAT" if index % 3 == 0 else "CAMPUS_CARD"
        order = models.OrderMain(
            order_no=f"SC{menu_date:%Y%m%d}{index + 1:04d}",
            user_id=diner_ids[2 + index],
            menu_id=menu.id,
            canteen_id=canteen.id,
            serve_date=menu_date,
            meal_type=meal_type,
            pickup_slot=slot,
            amount=dish.price,
            pay_channel=channel,
            status="PAID",
            created_at=created,
            paid_at=created + timedelta(seconds=12),
        )
        db.add(order)
        db.flush()
        item.reserved_qty = 1
        db.add(
            models.OrderItem(
                order_id=order.id,
                dish_id=dish.id,
                stall_id=item.stall_id,
                qty=1,
                unit_price=dish.price,
                amount=dish.price,
            )
        )
        db.add(
            models.PaymentTransaction(
                payment_no="P" + order.order_no,
                order_id=order.id,
                order_no=order.order_no,
                channel=channel,
                amount=order.amount,
                status="SUCCESS",
                created_at=order.created_at,
                paid_at=order.paid_at,
            )
        )
        db.add(
            models.PickupRecord(
                order_id=order.id,
                pickup_code=security.generate_pickup_code(order.order_no, order.user_id, created),
            )
        )
    db.commit()
    stats["dishes"] = len(dishes)
    stats["materials"] = len(materials)
    return stats


def _restore_demo_stalls(db):
    """Only the original sample generator has this campus, account and order format."""
    canteen = db.query(models.Canteen).filter_by(campus_id=CAMPUS, name="第一食堂").first()
    demo = db.query(models.AppUser).filter_by(campus_uid="diner01", phone="13800000001").first()
    if not (canteen and demo and security.verify_password(DEMO_PASSWORD, demo.password_hash)):
        return
    o, i = models.OrderMain, models.OrderItem
    rows = (
        db.query(o.id, o.serve_date, o.order_no)
        .join(i, i.order_id == o.id)
        .filter(
            o.canteen_id == canteen.id,
            o.menu_id.is_(None),
            o.meal_type == "LUNCH",
            o.status == "COMPLETED",
            o.order_no.like("H%"),
            i.stall_id.is_(None),
        )
    )
    ids = [oid for oid, day, no in rows if day and no == f"H{day:%Y%m%d}{oid:06d}"]
    if not ids:
        return
    for idx, name in enumerate(("热菜档", "面食档", "轻食档")):
        stalls = [s for s in canteen.stalls if s.name == name]
        if len(stalls) != 1:
            continue
        names = [spec[0] for spec in _dish_specs() if spec[4] == idx]
        dishes = db.query(models.Dish.id).filter(models.Dish.name.in_(names))
        for start in range(0, len(ids), 800):
            db.query(i).filter(
                i.stall_id.is_(None), i.dish_id.in_(dishes), i.order_id.in_(ids[start : start + 800])
            ).update({"stall_id": stalls[0].id}, synchronize_session=False)
    db.commit()


def seed_if_empty() -> dict:
    if not config.DEMO_MODE:
        raise RuntimeError("仅演示环境允许初始化示例数据")
    db = SessionLocal()
    try:
        result = seed_all(db)
        if not result["seeded"]:
            _restore_demo_stalls(db)
        elif config.SCHEDULER_ENABLED:
            menu = db.get(models.Menu, result["menu_id"])
            forecast_service.run_forecast(
                db, None, menu.canteen_id, menu.serve_date, menu.meal_type, False, None
            )
        return result
    finally:
        db.close()


if __name__ == "__main__":
    init_db()
    result = seed_if_empty()
    print(result)
