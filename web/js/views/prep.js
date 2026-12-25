import { api } from '../api.js';
import {
  icon,
  esc, num, fmtDateTime, mealLabel, statusBadge, toast, openModal, confirmDialog,
  setBusy, emptyState, fmtTime, todayISO,
} from '../ui.js';

let selectedMenuId = null;
let prepRoot = null;
let prepCtx = null;
const VIEW_KEY = 'sc_prep_view';
let boardView = localStorage.getItem(VIEW_KEY) === 'table' ? 'table' : 'card';
let boardCache = null;

/* ================================================================== */
/* 备餐看板                                                            */
/* ================================================================== */
export async function renderPrepBoard(root, ctx) {
  prepRoot = root;
  prepCtx = ctx;
  root.innerHTML = `
    <div class="page-head">
      <div><h1>备餐看板</h1><div class="desc">按档口汇总的建议备餐份数，可打印张贴。菜品上架后预订用户会收到取餐提醒。</div></div>
      <div class="page-actions">
        <select class="select min-w-240" id="prep-menu-select"></select>
        <div class="tabs no-print" id="prep-view">
          <button class="tab ${boardView === 'card' ? 'active' : ''}" data-view="card">卡片</button>
          <button class="tab ${boardView === 'table' ? 'active' : ''}" data-view="table">表格</button>
        </div>
        <button class="btn btn-ghost" id="prep-refresh">${icon('refresh')}刷新</button>
        <button class="btn btn-ghost" id="prep-print">${icon('print')}打印备餐单</button>
      </div>
    </div>
    <div id="prep-stage"><div class="skeleton" style="height:200px"></div></div>`;
  document.getElementById('prep-refresh').addEventListener('click', () => loadBoard());
  document.getElementById('prep-print').addEventListener('click', () => window.print());
  document.getElementById('prep-menu-select').addEventListener('change', (e) => {
    selectedMenuId = Number(e.target.value);
    loadBoard();
  });
  document.getElementById('prep-view').addEventListener('click', (e) => {
    const tab = e.target.closest('[data-view]');
    if (!tab || tab.dataset.view === boardView) return;
    boardView = tab.dataset.view;
    localStorage.setItem(VIEW_KEY, boardView);
    document.querySelectorAll('#prep-view .tab').forEach((x) => x.classList.toggle('active', x === tab));
    if (boardCache) renderBoard(boardCache.menu, boardCache.data, boardCache.itemMap);
  });
  await loadBoard();
}

async function fetchMenus(ctx) {
  const cid = ctx.state.user.canteen_id || ctx.state.canteenId;
  const data = await api.get('/api/menus', { canteen_id: cid });
  const rank = { ORDERING: 0, CUTOFF: 1, FORECASTING: 2, PREPARING: 3, SERVING: 4, SETTLED: 8, REVIEWED: 9, MENU_PUBLISHED: -1 };
  const today = todayISO();
  return (data.menus || []).sort((a, b) => {
    const da = a.serve_date === today ? -1 : 0;
    const db = b.serve_date === today ? -1 : 0;
    if (da !== db) return da - db;
    if (a.serve_date !== b.serve_date) return b.serve_date.localeCompare(a.serve_date);
    return (rank[a.status] ?? 5) - (rank[b.status] ?? 5);
  });
}

async function loadBoard() {
  const stage = document.getElementById('prep-stage');
  const select = document.getElementById('prep-menu-select');
  if (!stage) return;
  try {
    const menus = await fetchMenus(prepCtx);
    if (!menus.length) {
      stage.innerHTML = `<div class="card">${emptyState('暂无菜单', '等待食堂管理员发布菜单。', '空')}</div>`;
      return;
    }
    if (!selectedMenuId || !menus.some((m) => m.id === selectedMenuId)) {
      selectedMenuId = (menus.find((m) => ['PREPARING', 'SERVING', 'FORECASTING', 'CUTOFF', 'ORDERING'].includes(m.status)) || menus[0]).id;
    }
    select.innerHTML = menus.map((m) => `<option value="${m.id}" ${m.id === selectedMenuId ? 'selected' : ''}>${esc(m.serve_date)} ${esc(mealLabel(m.meal_type))} · ${esc(m.status_label)}</option>`).join('');
    const menu = menus.find((m) => m.id === selectedMenuId);
    const [planData, viewData] = await Promise.all([
      api.get('/api/prep-plans', { menu_id: menu.id }).catch((err) => ({ error: err })),
      api.get('/api/menus/today', { canteen_id: menu.canteen_id, serve_date: menu.serve_date, meal_type: menu.meal_type })
        .catch((err) => ({ error: err })),
    ]);
    if (planData.error) {
      stage.innerHTML = `<div class="card">${emptyState('无法加载备餐计划', planData.error.message, '!')}</div>`;
      return;
    }
    const view = viewData.menus?.[0];
    const itemMap = {};
    (view?.stalls || []).forEach((s) => s.items.forEach((i) => { itemMap[`${i.stall_id}-${i.dish_id}`] = i; }));
    boardCache = { menu, data: planData, itemMap };
    renderBoard(menu, planData, itemMap);
  } catch (err) {
    stage.innerHTML = `<div class="card">${emptyState('加载失败', err.message, '!')}</div>`;
    toast(err.message, 'error');
  }
}

function renderBoard(menu, data, itemMap) {
  const stage = document.getElementById('prep-stage');
  const confirmed = data.plans.filter((p) => p.confirmed_qty !== null).length;
  const rows = data.plans.map((p) => {
    const item = itemMap[`${p.stall_id}-${p.dish_id}`];
    const planned = Number(item?.planned_qty ?? p.plan_qty ?? 0);
    const remaining = item ? Number(item.remaining || 0) : null;
    const done = remaining === null ? 0 : Math.max(0, planned - remaining);
    const pct = planned > 0 ? Math.round((done / planned) * 100) : 0;
    const state = remaining === 0 ? 'soldout' : (planned > 0 && remaining / planned <= 0.1 ? 'warn' : '');
    return { p, item, planned, remaining, done, pct, state };
  });
  const totalPlanned = rows.reduce((s, r) => s + r.planned, 0);
  const totalRemaining = rows.reduce((s, r) => s + (r.remaining || 0), 0);
  const totalDone = rows.reduce((s, r) => s + r.done, 0);
  const overall = totalPlanned > 0 ? Math.round((totalDone / totalPlanned) * 100) : 0;
  // 预警卡片排到最前，其余保持原顺序
  const ordered = [...rows].sort((a, b) => (b.state ? 1 : 0) - (a.state ? 1 : 0));

  const meterCls = (pct) => (pct >= 90 ? 'green' : pct >= 50 ? 'amber' : 'red');

  const cardView = `<div class="prep-grid">
    ${ordered.map((r) => `<article class="prep-card ${r.state}">
      <div class="pc-head">
        <div>
          <div class="pc-name">${esc(r.p.dish_name)}</div>
          <div class="pc-stall">${esc(r.p.stall_name)}</div>
        </div>
        ${r.item ? statusBadge(r.item.status, r.item.status_label) : '<span class="badge badge-gray">未上架</span>'}
      </div>
      <div class="pc-nums">
        <div class="pc-num"><b>${num(r.planned)}</b><span>计划</span></div>
        <div class="pc-num"><b>${num(r.done)}</b><span>已出</span></div>
        <div class="pc-num"><b>${r.remaining === null ? '—' : num(r.remaining)}</b><span>剩余</span></div>
      </div>
      <span class="meter ${meterCls(r.pct)}"><i style="width:${r.pct}%"></i></span>
      <div class="pc-foot">
        <span class="pc-pct">完成度 ${r.pct}%</span>
        <span class="row no-print">
          ${r.item ? (r.item.status === 'SOLD_OUT'
            ? `<button class="btn btn-ghost btn-sm" data-status="SELLING" data-item="${r.item.id}">恢复可售</button>`
            : `<button class="btn btn-ghost btn-sm" data-status="SOLD_OUT" data-item="${r.item.id}">登记售罄</button>`) : ''}
          ${r.item ? `<button class="btn btn-ghost btn-sm" data-waste="${r.item.id}" data-name="${esc(r.p.dish_name)}">剩餐登记</button>` : ''}
        </span>
      </div>
    </article>`).join('')}
  </div>`;

  const tableView = `<div class="table-wrap">
    <table class="table">
      <thead><tr>
        <th>档口</th><th>菜品</th><th class="num">建议份数</th><th class="num">确认份数</th>
        <th>可售状态</th><th class="num">剩余</th><th>完成度</th><th class="actions no-print">操作</th>
      </tr></thead>
      <tbody>
        ${rows.map((r) => `<tr class="${r.state === 'soldout' ? 'row-danger' : r.state === 'warn' ? 'row-warn' : ''}">
          <td>${esc(r.p.stall_name)}</td>
          <td><b>${esc(r.p.dish_name)}</b></td>
          <td class="num">${num(r.p.plan_qty)}</td>
          <td class="num"><b>${r.p.confirmed_qty === null ? '未确认' : num(r.p.confirmed_qty)}</b></td>
          <td>${r.item ? statusBadge(r.item.status, r.item.status_label) : '<span class="muted">—</span>'}</td>
          <td class="num">${r.remaining === null ? '—' : num(r.remaining)}</td>
          <td><span class="meter meter-inline ${meterCls(r.pct)}"><i style="width:${r.pct}%"></i></span> <span class="tiny muted">${r.pct}%</span></td>
          <td class="actions no-print">
            ${r.item ? (r.item.status === 'SOLD_OUT'
              ? `<button class="btn btn-ghost btn-sm" data-status="SELLING" data-item="${r.item.id}">恢复可售</button>`
              : `<button class="btn btn-ghost btn-sm" data-status="SOLD_OUT" data-item="${r.item.id}">登记售罄</button>`) : ''}
            ${r.item ? `<button class="btn btn-ghost btn-sm" data-waste="${r.item.id}" data-name="${esc(r.p.dish_name)}">剩餐登记</button>` : ''}
          </td>
        </tr>`).join('')}
      </tbody>
    </table>
  </div>`;

  stage.innerHTML = `
    <div class="prep-board">
      <div class="summary-grid mb-16">
        <div class="stat"><div class="label">计划总份数</div><div class="value">${num(totalPlanned)}<small>份</small></div><div class="foot">${data.plans.length} 道菜</div></div>
        <div class="stat green"><div class="label">已确认</div><div class="value">${confirmed}<small>/ ${data.plans.length} 道</small></div><div class="foot">未确认的菜品不会生成领料单</div></div>
        <div class="stat amber"><div class="label">当前剩余</div><div class="value">${num(totalRemaining)}<small>份</small></div><div class="foot">售罄或临期菜品会排到最前</div></div>
        <div class="stat"><div class="label">整体完成度</div><div class="value">${overall}<small>%</small></div><div class="foot"><span class="meter ${meterCls(overall)} w-full"><i style="width:${overall}%"></i></span></div></div>
        <div class="stat blue"><div class="label">菜单状态</div><div class="value value-text">${esc(menu.status_label)}</div><div class="foot">截单 ${esc(fmtDateTime(menu.cutoff_at))}</div></div>
      </div>
      <div class="card mb-16">
        <div class="card-head">
          <div>
            <h3>${esc(menu.serve_date)} · ${esc(mealLabel(menu.meal_type))} · 备餐单</h3>
            <div class="hint">${esc(menu.status_label)} · 截单 ${esc(fmtDateTime(menu.cutoff_at))} · 共 ${data.plans.length} 道菜（已确认 ${confirmed}）</div>
          </div>
          <div class="row no-print">
            ${statusBadge(menu.status, menu.status_label)}
            ${['PREPARING', 'SERVING'].includes(menu.status)
              ? `<button class="btn ${menu.status === 'PREPARING' ? '' : 'btn-ghost'} btn-sm" id="serve-menu">${menu.status === 'PREPARING' ? '开餐上架' : '已开餐'}</button>`
              : ''}
          </div>
        </div>
        <div class="card-body">
          ${data.plans.length ? (boardView === 'table' ? tableView : cardView)
            : emptyState('尚无备餐计划', '食堂管理员生成并确认预测结果后，这里会出现按档口汇总的备餐单。', '空')}
        </div>
      </div>
      <div class="grid grid-2">
        <div class="card">
          <div class="card-head"><h3>原料需求（按配方展开）</h3><span class="hint">确认计划后生成领料单</span></div>
          <div class="card-body">
            ${data.material_requirements?.length ? `
              <div class="table-wrap"><table class="table">
                <thead><tr><th>原料</th><th class="num">需求量</th><th class="num">当前库存</th><th class="num">缺口</th></tr></thead>
                <tbody>${data.material_requirements.map((r) => `<tr class="${r.shortage > 0 ? 'row-danger' : ''}">
                  <td>${esc(r.name)}</td><td class="num">${r.required_qty} ${esc(r.unit)}</td>
                  <td class="num">${r.stock} ${esc(r.unit)}</td>
                  <td class="num">${r.shortage > 0 ? `<span class="badge badge-red">缺 ${r.shortage}</span>` : '—'}</td>
                </tr>`).join('')}</tbody>
              </table></div>` : '<p class="muted small">暂无可展开的原料需求。</p>'}
            ${data.dishes_without_recipe?.length ? `<p class="small mt-12"><span class="badge badge-amber">缺配方</span> 以下菜品尚未维护配方：${esc(data.dishes_without_recipe.join('、'))}</p>` : ''}
          </div>
        </div>
        <div class="card">
          <div class="card-head"><h3>档口操作提示</h3></div>
          <div class="card-body hint-list">
            <p>· 菜品售罄后点击「登记售罄」，前台将实时置灰，无法继续下单。</p>
            <p>· 开餐上架后，已支付订单会自动转为「待取餐」并显示取餐窗口。</p>
            <p>· 收餐后登记各菜品剩余份数与重量，日报剩餐率即时更新。</p>
            <p>· 备餐计划仅作建议，可结合现场情况调整，调整记录会进入模型反馈样本。</p>
          </div>
        </div>
      </div>
    </div>`;

  document.getElementById('serve-menu')?.addEventListener('click', async (e) => {
    const ok = await confirmDialog({
      title: '开餐上架',
      message: '开餐后该菜单进入取餐核销阶段，已支付订单将转为「待取餐」。是否继续？',
      confirmText: '确认开餐',
    });
    if (!ok) return;
    setBusy(e.target, true, '处理中…');
    try {
      await api.post(`/api/menus/${menu.id}/serve`);
      toast('已开餐，预订用户将收到取餐提醒', 'success');
      loadBoard();
    } catch (err) {
      toast(err.message, 'error');
      setBusy(e.target, false);
    }
  });

  stage.querySelectorAll('[data-status]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      setBusy(btn, true, '处理中…');
      try {
        await api.patch(`/api/menu-items/${btn.dataset.item}/status`, { status: btn.dataset.status });
        toast(btn.dataset.status === 'SOLD_OUT' ? '已登记售罄' : '已恢复可售', 'success');
        loadBoard();
      } catch (err) {
        toast(err.message, 'error');
        setBusy(btn, false);
      }
    });
  });

  stage.querySelectorAll('[data-waste]').forEach((btn) => {
    btn.addEventListener('click', () => openWasteModal(Number(btn.dataset.waste), btn.dataset.name));
  });
}

function openWasteModal(menuItemId, dishName) {
  const modal = openModal({
    title: `剩餐登记 · ${dishName}`,
    body: `
      <div class="form-grid">
        <div class="field"><label for="leftover-qty">剩余份数</label>
          <input class="input" id="leftover-qty" type="number" min="0" step="1" value="0" /></div>
        <div class="field"><label for="leftover-weight">剩余重量（kg）</label>
          <input class="input" id="leftover-weight" type="number" min="0" step="0.1" value="0" /></div>
      </div>
      <p class="tiny muted">剩余重量按称重折算，日报将以「剩余份数 /（销量 + 剩余份数）」计算剩餐率。</p>`,
    footer: `<button class="btn btn-ghost" data-act="cancel">取消</button><button class="btn" id="waste-submit">保存</button>`,
  });
  modal.root.querySelector('[data-act="cancel"]').addEventListener('click', modal.close);
  modal.root.querySelector('#waste-submit').addEventListener('click', async (e) => {
    setBusy(e.target, true, '保存中…');
    try {
      const res = await api.post('/api/waste-records', {
        menu_item_id: menuItemId,
        leftover_qty: Number(modal.root.querySelector('#leftover-qty').value || 0),
        leftover_weight: Number(modal.root.querySelector('#leftover-weight').value || 0),
      });
      if (res.alerts?.length) res.alerts.forEach((a) => toast(a.message, 'warn', 5000));
      toast('剩餐已登记，日报已更新', 'success');
      modal.close();
      loadBoard();
    } catch (err) {
      toast(err.message, 'error');
      setBusy(e.target, false);
    }
  });
}

/* ================================================================== */
/* 取餐核销                                                            */
/* ================================================================== */
const QUEUE_KEY = 'sc_offline_pickups';
const TERMINAL_KEY = 'sc_terminal_id';
const LOG_KEY = 'sc_verify_log';
let lastVerify = null;

function loadQueue() {
  try { return JSON.parse(localStorage.getItem(QUEUE_KEY) || '[]'); } catch { return []; }
}
function saveQueue(items) {
  localStorage.setItem(QUEUE_KEY, JSON.stringify(items.slice(-500)));
}
function loadLog() {
  try { return JSON.parse(localStorage.getItem(LOG_KEY) || '[]'); } catch { return []; }
}
function pushLog(entry) {
  const log = loadLog();
  log.push({ ...entry, at: new Date().toISOString() });
  localStorage.setItem(LOG_KEY, JSON.stringify(log.slice(-10)));
}
function renderLog() {
  const box = document.getElementById('verify-log');
  if (!box) return;
  const log = loadLog().slice().reverse();
  box.innerHTML = log.length
    ? log.map((x) => `<div class="log-item">
        <span class="badge ${x.kind === 'ok' ? 'badge-green' : x.kind === 'dup' ? 'badge-amber' : 'badge-red'}">${x.kind === 'ok' ? '成功' : x.kind === 'dup' ? '重复' : '失败'}</span>
        <span class="code">${esc(x.code)}</span>
        <span class="meta">${esc(fmtDateTime(x.at))}</span>
      </div>`).join('')
    : '<p class="tiny muted">本次会话还没有核销记录。</p>';
}
function terminalId() {
  let id = localStorage.getItem(TERMINAL_KEY);
  if (!id) {
    id = `TERM-${Math.random().toString(36).slice(2, 8).toUpperCase()}`;
    localStorage.setItem(TERMINAL_KEY, id);
  }
  return id;
}

export async function renderVerify(root, ctx) {
  const isAdmin = (ctx.state.user.roles || []).includes('CANTEEN_ADMIN');
  const offline = localStorage.getItem('sc_offline_mode') === '1';
  root.innerHTML = `
    <div class="page-head">
      <div><h1>取餐核销</h1><div class="desc">扫描取餐二维码，或直接输入八位取餐码。系统校验签名、订单状态与取餐时段，同一码只允许核销一次。</div></div>
      <div class="page-actions"><span class="badge badge-gray">终端 ${esc(terminalId())}</span></div>
    </div>
    <div class="verify-layout">
      <div class="card">
        <div class="card-head"><h3>核销取餐码</h3><span class="hint">${isAdmin ? '管理员可在时段外授权核销' : '时段外核销需管理员授权'}</span></div>
        <div class="card-body">
          <div class="verify-input">
            <input id="pickup-code" maxlength="8" autocomplete="off" autofocus placeholder="输入 8 位取餐码" />
            <button class="btn btn-lg w-120" id="verify-btn">核销</button>
          </div>
          <div class="row mt-12">
            <label class="checkbox"><input type="checkbox" id="offline-toggle" ${offline ? 'checked' : ''} /> 离线模式（断网时先本地记录）</label>
            <span class="spacer"></span>
            ${isAdmin ? '<label class="checkbox"><input type="checkbox" id="force-toggle" /> 时段外授权核销</label>' : ''}
          </div>
          <p class="scan-hint">扫码枪可直接将二维码内容输入到上方输入框并按回车。连续校验失败会临时锁定该码十分钟。</p>
          <div id="verify-result"></div>
        </div>
      </div>
      <aside class="stack">
        <div class="card">
          <div class="card-head"><h3>最近核销流水</h3><span class="hint">保留最近 10 条</span></div>
          <div class="card-body"><div class="log-list" id="verify-log"></div></div>
        </div>
        <div class="card">
          <div class="card-head"><h3>离线核销队列</h3><span class="badge badge-amber" id="queue-count">0</span></div>
          <div class="card-body">
            <p class="offline-queue">断网时核销记录暂存本机，恢复网络后按终端时间同步；服务端按取餐码去重，重复记录以最早时间为准。</p>
            <div id="queue-list" class="mt-12"></div>
            <button class="btn btn-ghost btn-block mt-12" id="sync-btn">同步离线记录</button>
          </div>
        </div>
        <div class="card">
          <div class="card-head"><h3>核对提示</h3></div>
          <div class="card-body hint-list">
            <p>· 未支付订单不会生成有效取餐码。</p>
            <p>· 同一码重复核销会返回首次核销时间与档口。</p>
            <p>· 取餐时段外核销需管理员授权，授权动作记录审计日志。</p>
          </div>
        </div>
      </aside>
    </div>`;

  const input = document.getElementById('pickup-code');
  const btn = document.getElementById('verify-btn');
  const resultBox = document.getElementById('verify-result');
  const offlineToggle = document.getElementById('offline-toggle');
  const forceToggle = document.getElementById('force-toggle');

  offlineToggle.addEventListener('change', () => {
    localStorage.setItem('sc_offline_mode', offlineToggle.checked ? '1' : '0');
    toast(offlineToggle.checked ? '已切换为离线核销模式' : '已恢复在线核销', 'info');
  });

  const doVerify = async () => {
    const code = input.value.trim().toUpperCase();
    if (!code) { toast('请输入取餐码', 'warn'); return; }
    if (offlineToggle.checked) {
      const queue = loadQueue();
      queue.push({ pickup_code: code, verified_at: new Date().toISOString(), channel: 'OFFLINE' });
      saveQueue(queue);
      input.value = '';
      renderQueue();
      resultBox.innerHTML = `<div class="verify-result ok big"><h4>${icon('checkCircle')}已离线记录</h4><div class="small">取餐码 <b class="mono">${esc(code)}</b> 已暂存本机，请在恢复网络后同步。</div></div>`;
      pushLog({ code, kind: 'ok' });
      renderLog();
      toast('已加入离线核销队列', 'success');
      return;
    }
    setBusy(btn, true, '核销中…');
    try {
      const data = await api.post('/api/pickup/verify', {
        pickup_code: code,
        channel: 'MANUAL',
        force: Boolean(forceToggle?.checked),
      }, { idempotent: true });
      lastVerify = null;
      resultBox.innerHTML = `
        <div class="verify-result ok big">
          <h4>${icon('checkCircle')}核销成功</h4>
          <div class="small">订单 <span class="mono">${esc(data.order_no)}</span></div>
          <div class="small">档口：${esc(data.stall || '—')} · 状态：${esc(data.status)}</div>
          <div class="small muted">核销时间：${esc(fmtDateTime(data.verified_at))}</div>
        </div>`;
      input.value = '';
      pushLog({ code, kind: 'ok' });
      renderLog();
      toast('核销成功', 'success');
    } catch (err) {
      if (err.code === 40901) {
        const d = err.data || {};
        resultBox.innerHTML = `<div class="verify-result dup big">
          <h4>${icon('warning')}该取餐码已核销</h4>
          <div class="small">首次核销时间：${esc(fmtDateTime(d.first_verified_at))}</div>
          <div class="small">档口：${esc(d.stall || '—')}</div>
        </div>`;
        pushLog({ code, kind: 'dup' });
      } else if (err.code === 42219 && isAdmin) {
        lastVerify = code;
        resultBox.innerHTML = `<div class="verify-result fail big">
          <h4>${icon('alert')}不在取餐时段内</h4>
          <div class="small">取餐时段 ${esc(err.data?.slot || '')}（${esc(fmtDateTime(err.data?.slot_start))} - ${esc(fmtTime(err.data?.slot_end))}）。</div>
          <button class="btn btn-amber btn-sm mt-12" id="force-verify">管理员授权并核销</button>
        </div>`;
        document.getElementById('force-verify').addEventListener('click', async (e) => {
          setBusy(e.target, true, '授权核销中…');
          try {
            const data = await api.post('/api/pickup/verify', { pickup_code: lastVerify, channel: 'MANUAL', force: true }, { idempotent: true });
            resultBox.innerHTML = `<div class="verify-result ok big"><h4>${icon('checkCircle')}已授权核销</h4>
              <div class="small">订单 <span class="mono">${esc(data.order_no)}</span> · 核销时间 ${esc(fmtDateTime(data.verified_at))}</div>
              <div class="tiny muted mt-8">授权动作已记录审计日志。</div></div>`;
            input.value = '';
            pushLog({ code: lastVerify, kind: 'ok' });
            renderLog();
            toast('授权核销成功', 'success');
          } catch (e2) {
            toast(e2.message, 'error');
            setBusy(e.target, false);
          }
        });
      } else {
        resultBox.innerHTML = `<div class="verify-result fail big"><h4>${icon('alert')}核销失败</h4><div class="small">${esc(err.message)}</div></div>`;
        pushLog({ code, kind: 'fail' });
      }
      renderLog();
      toast(err.message, 'error');
    } finally {
      setBusy(btn, false);
      input.focus();
    }
  };

  btn.addEventListener('click', doVerify);
  input.addEventListener('keydown', (e) => { if (e.key === 'Enter') doVerify(); });
  document.getElementById('sync-btn').addEventListener('click', syncQueue);

  function renderQueue() {
    const queue = loadQueue();
    document.getElementById('queue-count').textContent = String(queue.length);
    const list = document.getElementById('queue-list');
    list.innerHTML = queue.length
      ? queue.slice(-5).reverse().map((q) => `<div class="row row-line row-dashed small">
          <span class="mono">${esc(q.pickup_code)}</span><span class="spacer"></span>
          <span class="muted tiny">${esc(fmtDateTime(q.verified_at))}</span></div>`).join('')
      : '<p class="tiny muted">暂无离线记录。</p>';
  }
  renderQueue();
  renderLog();

  async function syncQueue() {
    const queue = loadQueue();
    if (!queue.length) { toast('没有待同步记录', 'info'); return; }
    const btnSync = document.getElementById('sync-btn');
    setBusy(btnSync, true, '同步中…');
    try {
      const data = await api.post('/api/pickup/offline-sync', {
        terminal_id: terminalId(),
        records: queue.map((q) => ({ pickup_code: q.pickup_code, verified_at: q.verified_at })),
      }, { idempotent: true });
      const failedCodes = new Set((data.failed || []).map((f) => f.pickup_code));
      const remaining = queue.filter((q) => failedCodes.has(q.pickup_code));
      saveQueue(remaining);
      renderQueue();
      resultBox.innerHTML = `<div class="verify-result ${data.failed?.length ? 'dup' : 'ok'}">
        <h4>离线记录同步完成</h4>
        <div class="small">成功 ${data.synced} 条 · 重复 ${data.duplicated} 条 · 失败 ${data.failed?.length || 0} 条</div>
        ${data.failed?.length ? `<div class="tiny muted mt-8">${data.failed.map((f) => `${esc(f.pickup_code)}：${esc(f.reason)}`).join('；')}</div>` : ''}
      </div>`;
      toast('离线记录已同步', 'success');
    } catch (err) {
      toast(err.message, 'error');
    } finally {
      setBusy(btnSync, false);
    }
  }
}
