import { api } from '../api.js';
import {
  icon,
  esc, money, num, fmtDateTime, mealLabel, toast, openModal, confirmDialog,
  setBusy, emptyState, todayISO,
} from '../ui.js';

const st = {
  root: null, ctx: null, canteenId: null, menus: [], menuId: null,
  alerts: [], suggestions: [], batches: [], outboundResult: null,
};

export async function renderInventory(root, ctx) {
  st.root = root;
  st.ctx = ctx;
  st.canteenId = ctx.state.user.canteen_id || ctx.state.canteenId;
  root.innerHTML = `
    <div class="page-head">
      <div><h1>库存与采购</h1><div class="desc">按备餐单领料出库，库存按批次先进先出扣减；低于安全库存自动告警。采购建议综合当前库存、在途采购与未来三日预测需求。</div></div>
      <div class="page-actions"><button class="btn btn-ghost" id="in-refresh">${icon('refresh')}刷新</button></div>
    </div>
    <div id="in-summary" class="mb-16"></div>
    <div id="in-alerts" class="mb-16"></div>
    <div class="grid grid-asym-side mb-16">
      <div class="card">
        <div class="card-head"><h3>领料出库</h3><span class="hint">按已确认备餐单</span></div>
        <div class="card-body">
          <div class="field"><label>备餐单</label>
            <select class="select" id="in-menu"><option value="">请选择菜单</option></select>
          </div>
          <button class="btn btn-block" id="in-outbound">确认出库</button>
          <p class="tiny muted mt-12">库存按批次先进先出扣减；同一备餐单只允许出库一次。</p>
          <div id="in-out-result"></div>
        </div>
      </div>
      <div class="card">
        <div class="card-head"><h3>采购建议</h3><span class="hint">系统不直接向供应商下单</span></div>
        <div class="card-body" id="in-suggestions"><div class="skeleton" style="height:160px"></div></div>
      </div>
    </div>
    <div class="card">
      <div class="card-head"><h3>库存批次</h3><span class="hint">先进先出 · 到期优先</span></div>
      <div class="card-body" id="in-batches"><div class="skeleton" style="height:160px"></div></div>
    </div>`;
  document.getElementById('in-refresh').addEventListener('click', loadAll);
  document.getElementById('in-outbound').addEventListener('click', outbound);
  await loadAll();
}

async function loadAll() {
  await Promise.all([loadMenus(), loadAlerts(), loadSuggestions(), loadBatches()]);
  renderSummary();
}

/* 效期分级：>30 天绿 / 7–30 天黄 / <7 天红 / 已过期灰 */
function expiryBadge(expireAt) {
  if (!expireAt) return '<span class="muted">—</span>';
  const days = Math.ceil((new Date(expireAt).getTime() - Date.now()) / 86400000);
  if (days < 0) return '<span class="badge badge-gray">已过期</span>';
  if (days < 7) return `<span class="badge badge-red">剩 ${days} 天</span>`;
  if (days <= 30) return `<span class="badge badge-amber">剩 ${days} 天</span>`;
  return `<span class="badge badge-green">剩 ${days} 天</span>`;
}

function expiryDays(expireAt) {
  if (!expireAt) return Infinity;
  return Math.ceil((new Date(expireAt).getTime() - Date.now()) / 86400000);
}

function renderSummary() {
  const box = document.getElementById('in-summary');
  if (!box) return;
  const expiring = st.batches.filter((b) => expiryDays(b.expire_at) < 7).length;
  const pendingSuggest = st.suggestions.filter((s) => s.status !== 'SUBMITTED').length;
  box.innerHTML = `
    <div class="summary-grid">
      <div class="stat"><div class="label">库存批次</div><div class="value">${st.batches.length}</div><div class="foot">先进先出扣减</div></div>
      <div class="stat ${expiring ? 'amber' : 'green'}"><div class="label">临期批次</div><div class="value">${expiring}</div><div class="foot">剩余不足 7 天</div></div>
      <div class="stat ${st.alerts.length ? 'red' : 'green'}"><div class="label">低库存预警</div><div class="value">${st.alerts.length}</div><div class="foot">低于安全库存的原料</div></div>
      <div class="stat blue"><div class="label">待提交采购建议</div><div class="value">${pendingSuggest}</div><div class="foot">提交后计入在途</div></div>
      <div class="stat"><div class="label">可领料菜单</div><div class="value">${st.menus.length}</div><div class="foot">已确认备餐计划</div></div>
    </div>`;
}

async function loadMenus() {
  try {
    const data = await api.get('/api/menus', { canteen_id: st.canteenId });
    st.menus = (data.menus || []).filter((m) => ['PREPARING', 'SERVING', 'SETTLED'].includes(m.status));
    if (!st.menuId && st.menus.length) st.menuId = st.menus[0].id;
    document.getElementById('in-menu').innerHTML = st.menus.length
      ? st.menus.map((m) => `<option value="${m.id}" ${m.id === st.menuId ? 'selected' : ''}>${esc(m.serve_date)} ${esc(mealLabel(m.meal_type))} · ${esc(m.status_label)}</option>`).join('')
      : '<option value="">暂无已确认备餐的菜单</option>';
  } catch (err) { toast(err.message, 'error'); }
}

async function loadAlerts() {
  try {
    const data = await api.get('/api/inventory/alerts');
    st.alerts = data.alerts || [];
    const box = document.getElementById('in-alerts');
    box.innerHTML = st.alerts.length
      ? `<div class="card alarm">
          <div class="card-head"><h3>库存预警 · ${st.alerts.length} 项低于安全库存</h3>
          <span class="hint">已同步库管与食堂管理员</span></div>
          <div class="card-body"><div class="nutrition-preview cols-4">${st.alerts.map((a) => `
            <div class="nutrition-cell left">
              <b class="sm">${esc(a.name)}</b>
              <span>库存 ${a.stock} ${esc(a.unit)} · 安全 ${a.safety_stock}</span>
              <div class="badge badge-red mt-8">缺 ${a.gap} ${esc(a.unit)}</div>
            </div>`).join('')}</div></div>
        </div>`
      : `<div class="card"><div class="card-body row"><span class="badge badge-green">库存正常</span><span class="small muted">所有原料均高于安全库存</span></div></div>`;
  } catch (err) { toast(err.message, 'error'); }
}

async function loadSuggestions() {
  const box = document.getElementById('in-suggestions');
  try {
    const data = await api.get('/api/purchase-suggestions', { canteen_id: st.canteenId });
    st.suggestions = data.suggestions || [];
    // 建议量大的排前面，缺货风险高的标「紧急」
    const sorted = [...st.suggestions].sort((a, b) => Number(b.suggest_qty || 0) - Number(a.suggest_qty || 0));
    box.innerHTML = sorted.length ? `
      <div class="table-wrap"><table class="table">
        <thead><tr><th>优先级</th><th>原料</th><th class="num">建议量</th><th class="num">库存</th><th class="num">需求 / 在途</th><th class="actions">提交</th></tr></thead>
        <tbody>${sorted.map((s) => {
          const urgent = Number(s.current_stock || 0) <= 0;
          const submitted = s.status === 'SUBMITTED';
          return `<tr class="${urgent && !submitted ? 'row-danger' : ''}">
          <td>${submitted ? '<span class="badge badge-green">已提交</span>'
            : urgent ? '<span class="badge badge-red">紧急</span>' : '<span class="badge badge-amber">建议</span>'}</td>
          <td><b>${esc(s.material_name)}</b><div class="tiny muted">${esc(s.supplier)} · ${esc(s.category)}</div></td>
          <td class="num"><b>${s.suggest_qty}</b> ${esc(s.unit)}</td>
          <td class="num">${s.current_stock}</td>
          <td class="num small muted">${s.basis.forecast_demand ?? 0} / ${s.basis.in_transit ?? 0}</td>
          <td class="actions">
            ${submitted ? '<span class="muted small">已计入在途</span>' : `
            <input class="input input-sm input-inline" type="number" min="0" step="0.1" value="${s.suggest_qty}" data-qty="${s.id}" />
            <button class="btn btn-ghost btn-sm" data-submit="${s.id}">提交</button>`}
          </td>
        </tr>`;
        }).join('')}</tbody>
      </table></div>
      <p class="tiny muted mt-12">${esc(data.note || '')} ${sorted[0]?.basis?.forecast_days?.length ? `预测覆盖：${esc(sorted[0].basis.forecast_days.join('、'))}` : ''}</p>`
      : emptyState('暂无采购建议', '先运行预测并确认备餐计划，系统将计算未来三日原料需求。', '购');
    box.querySelectorAll('[data-submit]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const id = Number(btn.dataset.submit);
        const qty = Number(box.querySelector(`[data-qty="${id}"]`).value || 0);
        setBusy(btn, true, '提交中…');
        try {
          await api.post(`/api/purchase-suggestions/${id}/submit`, { qty });
          toast('采购建议已提交，计入在途数量', 'success');
          await loadSuggestions();
          await loadAlerts();
        } catch (err) {
          toast(err.message, 'error');
          setBusy(btn, false);
        }
      });
    });
  } catch (err) {
    box.innerHTML = emptyState('采购建议加载失败', err.message, '!');
  }
}

async function loadBatches() {
  const box = document.getElementById('in-batches');
  try {
    const data = await api.get('/api/inventory/batches');
    st.batches = data.batches || [];
    box.innerHTML = st.batches.length ? `<div class="table-wrap"><table class="table">
      <thead><tr><th>原料</th><th>批次</th><th class="num">数量</th><th>入库时间</th><th>到期时间</th><th>效期</th></tr></thead>
      <tbody>${st.batches.map((b) => {
        const days = expiryDays(b.expire_at);
        const cls = b.qty <= 0 ? 'row-danger' : (days < 7 ? 'row-warn' : '');
        return `<tr class="${cls}">
        <td>${esc(b.material_name)}</td><td class="mono small">${esc(b.batch_no)}</td>
        <td class="num ${b.qty <= 0 ? 'muted' : ''}">${b.qty} ${esc(b.unit)}</td>
        <td class="small muted">${esc(fmtDateTime(b.inbound_at))}</td>
        <td class="small muted">${esc(fmtDateTime(b.expire_at))}</td>
        <td>${expiryBadge(b.expire_at)}</td>
      </tr>`;
      }).join('')}</tbody>
    </table></div>` : emptyState('暂无库存批次', '入库后批次会显示在这里。', '库');
  } catch (err) { box.innerHTML = emptyState('库存加载失败', err.message, '!'); }
}

async function outbound(e) {
  const menuId = Number(document.getElementById('in-menu').value);
  if (!menuId) { toast('请选择备餐单', 'warn'); return; }
  const menu = st.menus.find((m) => m.id === menuId);
  const ok = await confirmDialog({
    title: '领料出库',
    message: `将按 ${menu.serve_date} ${mealLabel(menu.meal_type)} 的已确认备餐计划展开原料需求，并按批次先进先出扣减库存。是否继续？`,
    confirmText: '确认出库',
  });
  if (!ok) return;
  setBusy(e.target, true, '出库中…');
  try {
    const data = await api.post('/api/inventory/outbound', { menu_id: menuId }, { idempotent: true });
    st.outboundResult = data;
    document.getElementById('in-out-result').innerHTML = `
      <div class="verify-result ${data.shortages?.length ? 'dup' : 'ok'}">
        <h4>${data.shortages?.length ? '出库完成，部分原料不足' : '出库完成'}</h4>
        <div class="small">已扣减 ${data.deducted.length} 种原料${data.shortages.length ? `，${data.shortages.length} 种存在缺口` : ''}。</div>
        ${data.shortages?.length ? `<div class="small mt-8">${data.shortages.map((s) => `${esc(s.name)} 缺 ${s.shortage} ${esc(s.unit)}`).join('；')}</div>` : ''}
        ${data.alerts?.length ? `<div class="tiny muted mt-8">库存预警：${data.alerts.map((a) => esc(a.name)).join('、')}</div>` : ''}
      </div>`;
    toast('领料出库完成', 'success');
    await loadAll();
  } catch (err) {
    toast(err.message, 'error');
    document.getElementById('in-out-result').innerHTML = `<div class="verify-result fail"><h4>出库失败</h4><div class="small">${esc(err.message)}</div></div>`;
  } finally {
    setBusy(e.target, false);
  }
}
