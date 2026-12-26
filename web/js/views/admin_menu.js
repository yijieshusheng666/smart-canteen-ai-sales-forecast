import { desk, panel, dayShift, currentCanteen, line, action, photo, total } from '../layout.js';
import { api } from '../api.js';
import {
  icon,
  esc,
  money,
  num,
  fmtDateTime,
  mealLabel,
  statusBadge,
  toast,
  openModal,
  setBusy,
  emptyState,
  todayISO,
} from '../ui.js';

const starts = { BREAKFAST: '07:30', LUNCH: '11:40', DINNER: '17:40' };
function cutoff(day, meal) {
  const time = new Date(day + 'T' + starts[meal] + 'Z');
  time.setUTCMinutes(time.getUTCMinutes() - currentCanteen().rules.cutoff_minutes);
  return time.toISOString().slice(0, 16);
}
const MEALS = [
  ['BREAKFAST', '早餐'],
  ['LUNCH', '午餐'],
  ['DINNER', '晚餐'],
];

let viewState = { dishes: [], stalls: [], menus: [], canteenId: null, ctx: null, root: null };

export async function renderAdminMenu(root, ctx) {
  viewState = { ...viewState, root, ctx, canteenId: ctx.state.user.canteen_id || ctx.state.canteenId };
  root.innerHTML =
    '<div id="schedule"></div><div id="menu-tabs" class="tools mt-16"><button class="btn btn-ghost" data-view="list">已发布菜单</button><button class="btn btn-ghost" data-view="dishes">菜品库</button></div><div id="menu-stage" class="mt-16"></div>';
  root.querySelector('[data-view=list]').onclick = () => {
    renderMenuList();
    showStage();
  };
  root.querySelector('[data-view=dishes]').onclick = () => {
    renderDishLibrary();
    showStage();
  };
  await load();
}

async function load() {
  const stage = document.getElementById('menu-stage');
  if (!stage) return;
  stage.innerHTML = '<div class="skeleton" style="height:200px"></div>';
  try {
    const [dishes, stalls, menus] = await Promise.all([
      api.get('/api/dishes', { include_inactive: true }),
      api.get('/api/stalls', { canteen_id: viewState.canteenId }),
      api.get('/api/menus', { canteen_id: viewState.canteenId }),
    ]);
    viewState.dishes = dishes.dishes || [];
    viewState.stalls = stalls.stalls || [];
    viewState.menus = menus.menus || [];
    stage.innerHTML = '';
    renderSchedule();
  } catch (err) {
    stage.innerHTML = `<div class="card">${emptyState('加载失败', err.message, '!')}</div>`;
    toast(err.message, 'error');
  }
}

function showStage() {
  document.getElementById('menu-stage').scrollIntoView({ behavior: 'smooth', block: 'start' });
}

function renderSchedule() {
  const { ctx, stalls, menus } = viewState;
  const root = viewState.root.querySelector('#schedule');
  if (!root) return;
  const { meal, date } = ctx.state;
  const monday = dayShift(date, -((new Date(date).getUTCDay() + 6) % 7));
  const days = Array.from({ length: 7 }, (_, i) => dayShift(monday, i));
  const week = menus.filter((m) => days.includes(m.serve_date));
  const target = week.find((m) => m.serve_date === date && m.meal_type === meal);
  const chosen = target?.items || [];
  const stats = [
    ['本周排期餐次', week.length + '场', '早 / 午 / 晚共 21 个时段'],
    ['上架菜品', new Set(week.flatMap((m) => m.items.map((i) => i.dish_id))).size + '道', '本周菜单去重统计'],
    ['待排餐次', 21 - week.length + '场', monday.slice(5) + ' 至 ' + days[6].slice(5)],
  ];
  const controls = `<div class="tools"><select id="stall-filter" class="compact" aria-label="按档口查看"><option value="">全部档口</option>${stalls.map((s) => `<option value="${s.id}">${esc(s.name)}</option>`).join('')}</select>
  <input class="compact" id="ms-lookup" placeholder="搜索菜品" style="width:100px">${action('prev-week', '上周')}${action('next-week', '下周')}</div>`;
  const side = `<span class="muted small">当前选中排期</span><h2>${date.slice(5)} ${mealLabel(meal)}</h2>
    <hr class="rule">${line('截单时间', esc((target?.cutoff_at || cutoff(date, meal)).slice(11, 16)))}${line('计划份数', total(chosen, (i) => i.planned_qty) + ' 份')}
    <div class="inset mt-16">${target ? esc(target.status_label) : '点击下方按钮，选择档口、菜品与计划份数。'}</div>
    ${chosen.map((i) => `<div class="food-line">${photo(i)}<div><b>${esc(i.name)}</b><small>${esc(stalls.find((s) => s.id === i.stall_id)?.name)}</small></div><span>${money(i.price)}<small>${i.planned_qty} 份</small></span></div>`).join('')}`;
  root.innerHTML = desk(
    stats,
    panel('本周菜单排期表', '<div class="table-wrap"><div class="calendar"></div></div>', controls),
    icon('filter') + '排期配置与发布',
    side,
    action('publish-open', target ? '查看当前排期' : '编排并发布菜单', true),
  );
  const draw = () => {
    const keyword = root.querySelector('#ms-lookup').value.trim();
    const filter = root.querySelector('#stall-filter').value;
    root.querySelector('.calendar').innerHTML =
      days
        .map(
          (d) =>
            `<div>${weekLabel(d)}<br>${d.slice(5).replace('-', '/')}${d === todayISO() ? ' 今天' : ''}</div>`,
        )
        .join('') +
      stalls
        .filter((s) => !filter || s.id === Number(filter))
        .map(
          (s) =>
            `<b>${esc(s.name)}</b>` +
            days
              .map((d) => {
                const m = week.find((m) => m.serve_date === d && m.meal_type === meal);
                const items = (m?.items || []).filter((i) => i.stall_id === s.id && i.name.includes(keyword));
                return `<button data-day="${d}" class="${d === date ? 'chosen' : ''} ${items.length ? '' : 'blank'}">${items.map((i) => `<span>${esc(i.name)}<br>${money(i.price)}<br>${i.planned_qty} 份</span>`).join('') || (m ? '—' : '+')}</button>`;
              })
              .join(''),
        )
        .join('');
    root.querySelectorAll('[data-day]').forEach((b) => (b.onclick = () => change(b.dataset.day)));
  };
  function change(d) {
    ctx.state.date = d;
    document.getElementById('day').value = d;
    renderSchedule();
  }
  root.querySelector('#prev-week').onclick = () => change(dayShift(date, -7));
  root.querySelector('#next-week').onclick = () => change(dayShift(date, 7));
  root.querySelector('#ms-lookup').oninput = draw;
  root.querySelector('#stall-filter').onchange = draw;
  root.querySelector('#publish-open').onclick = () => {
    if (target) viewMenu(target.id);
    else {
      renderPublishForm();
      showStage();
    }
  };
  draw();
}

function defaultStallId(category) {
  const byName = (part) => viewState.stalls.find((s) => s.name.includes(part))?.id;
  if (['盖饭', '热菜'].includes(category)) return byName('热菜') || viewState.stalls[0]?.id;
  if (['汤面', '面食'].includes(category)) return byName('面食') || viewState.stalls[0]?.id;
  return byName('轻食') || viewState.stalls[0]?.id;
}

function weekLabel(iso) {
  const d = new Date(`${iso}T00:00:00`);
  return '周' + '日一二三四五六'[d.getDay()];
}

function renderPublishForm() {
  const stage = document.getElementById('menu-stage');
  const defaultDate = viewState.ctx.state.date;
  const defaultMeal = viewState.ctx.state.meal;
  const days = Array.from({ length: 7 }, (_, i) => {
    const iso = todayISO(i);
    return { iso, md: iso.slice(5), week: i === 0 ? '今天' : weekLabel(iso) };
  });
  stage.innerHTML = `
    <div class="menu-editor">
      <div class="card">
        <div class="card-head"><h3>编排菜单</h3><span class="hint">勾选菜品并设置计划份数</span></div>
        <div class="card-body">
          <div class="section-title mb-8">供餐日期（近 7 天）</div>
          <div class="chipbar mb-12" id="ms-datebar">
            ${days
              .map(
                (
                  d,
                ) => `<button type="button" class="slot-chip date-chip ${d.iso === defaultDate ? 'active' : ''}" data-date="${d.iso}">
              <b>${d.md}</b><span>${d.week}</span>
            </button>`,
              )
              .join('')}
          </div>
          <div class="form-grid">
            <div class="field"><label for="ms-date">指定日期</label>
              <input class="input" type="date" id="ms-date" value="${defaultDate}" min="${todayISO()}" /></div>
            <div class="field"><label for="ms-meal">餐次</label>
              <select class="select" id="ms-meal">${MEALS.map(([v, l]) => `<option value="${v}" ${v === defaultMeal ? 'selected' : ''}>${l}</option>`).join('')}</select></div>
            <div class="field"><label for="ms-cutoff">截单时间</label>
              <input class="input" type="datetime-local" id="ms-cutoff" value="${cutoff(defaultDate, defaultMeal)}" /></div>
            <div class="field"><label>说明</label>
              <div class="input input-readonly">截单默认取餐时段开始前 30 分钟</div></div>
          </div>
          <div class="row row-wrap mt-16 mb-8">
            <div class="section-title">选择菜品与档口</div>
            <span class="spacer"></span>
            <button class="btn btn-ghost btn-sm" id="ms-copy">${icon('refresh')}复制最近同餐次</button>
          </div>
          <div class="row row-wrap mb-8 bulk-bar" id="ms-bulk">
            <span class="small"><b id="ms-bulk-count">已选 0 项</b></span>
            <span class="spacer"></span>
            <span class="small muted">批量设为</span>
            <input class="input input-sm input-inline" type="number" id="ms-bulk-qty" min="0" step="1" value="60" />
            <span class="small muted">份</span>
            <button class="btn btn-soft btn-sm" id="ms-bulk-apply">应用</button>
          </div>
          <div class="table-wrap">
            <table class="table">
              <thead><tr><th class="w-40"><input type="checkbox" id="ms-all" aria-label="全选" /></th><th>菜品</th><th>分类</th><th>价格</th><th>促销价</th><th>档口</th><th class="num">计划份数</th></tr></thead>
              <tbody>
                ${viewState.dishes
                  .filter((d) => d.status === 'ACTIVE')
                  .map(
                    (d) => `
                  <tr>
                    <td><input type="checkbox" class="dish-check" data-dish="${d.id}" aria-label="${esc(d.name)}" /></td>
                    <td><b>${esc(d.name)}</b><div class="tiny muted">${esc((d.taste_tags || []).join(' / '))}</div></td>
                    <td>${esc(d.category)}</td>
                    <td>${money(d.price)}</td><td><input class="compact" style="width:75px" type="number" step=".01" min="0.01" placeholder="可选" data-promo="${d.id}"></td>
                    <td><select class="select input-sm" data-stall="${d.id}">
                      ${viewState.stalls.map((s) => `<option value="${s.id}" ${s.id === defaultStallId(d.category) ? 'selected' : ''}>${esc(s.name)}</option>`).join('')}
                    </select></td>
                    <td class="num"><input class="input input-sm input-inline" type="number" min="0" step="1" value="60" data-qty="${d.id}" /></td>
                  </tr>`,
                  )
                  .join('')}
              </tbody>
            </table>
          </div>
          <div class="row mt-16">
            <span class="small muted" id="selected-count">已选 0 道菜</span>
            <span class="spacer"></span>
            <button class="btn btn-lg" id="publish-btn">发布菜单</button>
          </div>
        </div>
      </div>
      <div class="card">
        <div class="card-head"><h3>排期提示</h3></div>
        <div class="card-body hint-list">
          <p>· 菜单发布后进入「开放预订」，菜品与价格锁定。</p>
          <p>· 每个取餐时段容量按档口出餐能力自动计算，余量实时展示。</p>
          <p>· 到截单时间系统停止接单、冻结菜单并自动触发销量预测。</p>
          <p>· 已支付订单按原价履约；价格调整仅影响之后创建的订单。</p>
          <p>· 单用户单菜品限购 3 份，防止囤单。</p>
        </div>
        <div class="card-body divided">
          <div class="section-title mb-8">当前档口出餐能力</div>
          ${viewState.stalls.map((s) => `<div class="row row-line small"><span>${esc(s.name)}</span><span class="spacer"></span><b>${s.capacity_per_hour} 份/小时</b></div>`).join('')}
        </div>
      </div>
    </div>`;

  const checks = [...stage.querySelectorAll('.dish-check')];
  const allBox = document.getElementById('ms-all');
  const bulk = document.getElementById('ms-bulk');
  const updateCount = () => {
    const n = checks.filter((c) => c.checked).length;
    document.getElementById('selected-count').textContent = `已选 ${n} 道菜`;
    document.getElementById('ms-bulk-count').textContent = `已选 ${n} 项`;
    bulk.classList.toggle('on', n > 0);
    allBox.checked = n > 0 && n === checks.length;
    allBox.indeterminate = n > 0 && n < checks.length;
  };
  checks.forEach((c) => c.addEventListener('change', updateCount));
  allBox.addEventListener('change', () => {
    checks.forEach((c) => {
      c.checked = allBox.checked;
    });
    updateCount();
  });
  document.getElementById('ms-bulk-apply').addEventListener('click', () => {
    const qty = document.getElementById('ms-bulk-qty').value;
    checks
      .filter((c) => c.checked)
      .forEach((c) => {
        stage.querySelector(`[data-qty="${c.dataset.dish}"]`).value = qty;
      });
    toast(`已把 ${checks.filter((c) => c.checked).length} 道菜设为 ${qty} 份`, 'success', 1800);
  });

  const dateInput = document.getElementById('ms-date');
  const syncDateBar = () => {
    stage.querySelectorAll('#ms-datebar [data-date]').forEach((b) => {
      b.classList.toggle('active', b.dataset.date === dateInput.value);
    });
  };
  stage.querySelectorAll('#ms-datebar [data-date]').forEach((b) => {
    b.addEventListener('click', () => {
      dateInput.value = b.dataset.date;
      updateCutoff();
      syncDateBar();
    });
  });

  const updateCutoff = () => {
    const d = dateInput.value;
    const meal = document.getElementById('ms-meal').value;
    document.getElementById('ms-cutoff').value = cutoff(d, meal);
  };
  dateInput.addEventListener('change', () => {
    updateCutoff();
    syncDateBar();
  });
  document.getElementById('ms-meal').addEventListener('change', updateCutoff);

  document.getElementById('ms-copy').addEventListener('click', async (e) => {
    const meal = document.getElementById('ms-meal').value;
    const source = viewState.menus.find((m) => m.meal_type === meal);
    if (!source) {
      toast('没有可复制的同餐次菜单', 'warn');
      return;
    }
    setBusy(e.target, true, '读取中…');
    try {
      const data = await api.get('/api/menus/today', {
        canteen_id: source.canteen_id,
        serve_date: source.serve_date,
        meal_type: source.meal_type,
      });
      const block = data.menus?.[0];
      if (!block) {
        toast('源菜单没有明细', 'warn');
        return;
      }
      const map = {};
      block.stalls.forEach((s) =>
        s.items.forEach((i) => {
          map[i.dish_id] = { stall_id: s.id, qty: i.planned_qty };
        }),
      );
      let n = 0;
      checks.forEach((c) => {
        const hit = map[Number(c.dataset.dish)];
        c.checked = Boolean(hit);
        if (hit) {
          n += 1;
          stage.querySelector(`[data-stall="${c.dataset.dish}"]`).value = String(hit.stall_id);
          stage.querySelector(`[data-qty="${c.dataset.dish}"]`).value = hit.qty;
        }
      });
      updateCount();
      toast(`已复制 ${source.serve_date} ${mealLabel(meal)} 的 ${n} 道菜`, 'success');
    } catch (err) {
      toast(err.message, 'error');
    } finally {
      setBusy(e.target, false);
    }
  });

  document.getElementById('publish-btn').addEventListener('click', async (e) => {
    const picked = checks.filter((c) => c.checked);
    if (!picked.length) {
      toast('请至少选择一个菜品', 'warn');
      return;
    }
    const items = picked.map((c) => ({
      dish_id: Number(c.dataset.dish),
      stall_id: Number(stage.querySelector(`[data-stall="${c.dataset.dish}"]`).value),
      promo_price: stage.querySelector(`[data-promo="${c.dataset.dish}"]`).value || null,
      planned_qty: Number(stage.querySelector(`[data-qty="${c.dataset.dish}"]`).value || 0),
    }));
    const payload = {
      canteen_id: viewState.canteenId,
      serve_date: dateInput.value,
      meal_type: document.getElementById('ms-meal').value,
      cutoff_at: document.getElementById('ms-cutoff').value,
      items,
    };
    setBusy(e.target, true, '发布中…');
    try {
      const data = await api.post('/api/menus', payload);
      toast(`菜单已发布：${data.menu.serve_date} ${mealLabel(data.menu.meal_type)}`, 'success');
      const menus = await api.get('/api/menus', { canteen_id: viewState.canteenId });
      viewState.menus = menus.menus || [];
      viewState.ctx.state.date = payload.serve_date;
      viewState.ctx.state.meal = payload.meal_type;
      viewState.ctx.navigate('admin-menu');
      document
        .querySelectorAll('#menu-tabs .tab')
        .forEach((t) => t.classList.toggle('active', t.dataset.view === 'list'));
    } catch (err) {
      toast(err.message, 'error');
      setBusy(e.target, false);
    }
  });
}

function renderMenuList() {
  const stage = document.getElementById('menu-stage');
  stage.innerHTML = `
    <div class="card">
      <div class="card-head"><h3>已发布菜单</h3><span class="hint">共 ${viewState.menus.length} 个</span></div>
      <div class="card-body">
        ${
          viewState.menus.length
            ? `<div class="table-wrap"><table class="table">
          <thead><tr><th>日期</th><th>餐次</th><th>状态</th><th>截单时间</th><th>发布时间</th><th class="actions">操作</th></tr></thead>
          <tbody>${viewState.menus
            .map(
              (m) => `<tr>
            <td><b>${esc(m.serve_date)}</b></td>
            <td>${esc(m.meal_label || mealLabel(m.meal_type))}</td>
            <td>${statusBadge(m.status, m.status_label)}</td>
            <td>${esc(fmtDateTime(m.cutoff_at))}</td>
            <td class="muted">${esc(fmtDateTime(m.publish_at))}</td>
            <td class="actions"><button class="btn btn-ghost btn-sm" data-menu="${m.id}">查看</button></td>
          </tr>`,
            )
            .join('')}</tbody>
        </table></div>`
            : emptyState('尚未发布菜单', '切换到「发布菜单」编排第一份菜单。', '空')
        }
      </div>
    </div>`;
  stage.querySelectorAll('[data-menu]').forEach((btn) => {
    btn.addEventListener('click', () => viewMenu(Number(btn.dataset.menu)));
  });
}

async function viewMenu(menuId) {
  const menu = viewState.menus.find((m) => m.id === menuId);
  try {
    const data = await api.get('/api/menus/today', {
      canteen_id: menu.canteen_id,
      serve_date: menu.serve_date,
      meal_type: menu.meal_type,
    });
    const block = data.menus?.[0];
    if (!block) {
      toast('菜单明细不存在', 'warn');
      return;
    }
    const modal = openModal({
      title: `${menu.serve_date} ${mealLabel(menu.meal_type)} · 菜单明细`,
      wide: true,
      body: `
        <div class="row mb-16">${statusBadge(menu.status, menu.status_label)}
          <span class="small muted">截单 ${esc(fmtDateTime(menu.cutoff_at))}</span></div>
        <div class="table-wrap"><table class="table">
          <thead><tr><th>档口</th><th>菜品</th><th class="num">计划</th><th class="num">已售</th><th class="num">预占</th><th class="num">余量</th><th>状态</th></tr></thead>
          <tbody>${block.stalls
            .flatMap((s) =>
              s.items.map(
                (i) => `<tr>
            <td>${esc(s.name)}</td><td><b>${esc(i.name)}</b></td>
            <td class="num">${i.planned_qty}</td><td class="num">${i.sold_qty}</td><td class="num">${i.reserved_qty}</td>
            <td class="num">${i.remaining}</td><td>${statusBadge(i.status, i.status_label)}</td>
          </tr>`,
              ),
            )
            .join('')}</tbody>
        </table></div>`,
      footer: '<button class="btn btn-ghost" data-act="close">关闭</button>',
    });
    modal.root.querySelector('[data-act="close"]').addEventListener('click', modal.close);
  } catch (err) {
    toast(err.message, 'error');
  }
}

/* ------------------------------------------------------------------ */
/* 菜品库                                                              */
/* ------------------------------------------------------------------ */
function renderDishLibrary() {
  const stage = document.getElementById('menu-stage');
  stage.innerHTML = `
    <div class="card">
      <div class="card-head">
        <h3>菜品库</h3>
        <button class="btn btn-sm" id="new-dish">${icon('plus')}新增菜品</button>
      </div>
      <div class="card-body">
        <div class="table-wrap"><table class="table">
          <thead><tr><th>菜品</th><th>分类</th><th>价格</th><th>口味标签</th><th>营养标签</th><th>状态</th><th class="actions">操作</th></tr></thead>
          <tbody>${viewState.dishes
            .map(
              (d) => `<tr>
            <td><b>${esc(d.name)}</b></td>
            <td>${esc(d.category)}</td>
            <td>${money(d.price)}</td>
            <td class="small muted">${esc((d.taste_tags || []).join(' / '))}</td>
            <td>${d.nutrition ? `<span class="badge badge-green">已维护</span>` : '<span class="badge badge-amber">未维护</span>'}</td>
            <td>${d.status === 'ACTIVE' ? '<span class="badge badge-green">在售</span>' : '<span class="badge badge-gray">停用</span>'}</td>
            <td class="actions"><button class="btn btn-ghost btn-sm" data-edit="${d.id}">编辑</button></td>
          </tr>`,
            )
            .join('')}</tbody>
        </table></div>
      </div>
    </div>`;
  document.getElementById('new-dish').addEventListener('click', () => openDishModal(null));
  stage.querySelectorAll('[data-edit]').forEach((btn) => {
    btn.addEventListener('click', () =>
      openDishModal(viewState.dishes.find((d) => d.id === Number(btn.dataset.edit))),
    );
  });
}

function openDishModal(dish) {
  const editing = Boolean(dish);
  const modal = openModal({
    title: editing ? `编辑菜品 · ${dish.name}` : '新增菜品',
    body: `
      <div class="form-grid">
        <div class="field"><label>菜品名称</label><input class="input" id="d-name" value="${esc(dish?.name || '')}" /></div>
        <div class="field"><label>分类</label><input class="input" id="d-cat" value="${esc(dish?.category || '盖饭')}" /></div>
        <div class="field"><label>价格（元）</label><input class="input" id="d-price" type="number" min="0.01" step="0.5" value="${dish?.price ?? 15}" /></div>
        <div class="field"><label>状态</label><select class="select" id="d-status">
          <option value="ACTIVE" ${dish?.status !== 'INACTIVE' ? 'selected' : ''}>在售</option>
          <option value="INACTIVE" ${dish?.status === 'INACTIVE' ? 'selected' : ''}>停用</option>
        </select></div>
        <div class="field full"><label>口味标签（逗号分隔）</label><input class="input" id="d-tags" value="${esc((dish?.taste_tags || []).join('，'))}" /></div>
        <div class="field full"><label>图片地址（可选）</label><input class="input" id="d-image" value="${esc(dish?.image_url || '')}" placeholder="/static/images/dish.png 或对象存储 URL" /></div>
      </div>`,
    footer: `<button class="btn btn-ghost" data-act="cancel">取消</button><button class="btn" id="dish-save">${editing ? '保存修改' : '创建菜品'}</button>`,
  });
  modal.root.querySelector('[data-act="cancel"]').addEventListener('click', modal.close);
  modal.root.querySelector('#dish-save').addEventListener('click', async (e) => {
    const payload = {
      name: modal.root.querySelector('#d-name').value.trim(),
      category: modal.root.querySelector('#d-cat').value.trim(),
      price: Number(modal.root.querySelector('#d-price').value),
      status: modal.root.querySelector('#d-status').value,
      taste_tags: modal.root
        .querySelector('#d-tags')
        .value.split(/[，,]/)
        .map((s) => s.trim())
        .filter(Boolean),
      image_url: modal.root.querySelector('#d-image').value.trim(),
    };
    if (!payload.name || !payload.category) {
      toast('请填写名称与分类', 'warn');
      return;
    }
    setBusy(e.target, true, '保存中…');
    try {
      if (editing) await api.patch(`/api/dishes/${dish.id}`, payload);
      else await api.post('/api/dishes', payload);
      toast(editing ? '菜品已更新' : '菜品已创建', 'success');
      modal.close();
      const dishes = await api.get('/api/dishes', { include_inactive: true });
      viewState.dishes = dishes.dishes || [];
      renderDishLibrary();
    } catch (err) {
      toast(err.message, 'error');
      setBusy(e.target, false);
    }
  });
}
