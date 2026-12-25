import { api } from '../api.js';
import {
  icon,
  esc, money, fmtDateTime, statusBadge, toast, openModal, confirmDialog,
  setBusy, emptyState, renderPager,
} from '../ui.js';

const st = { root: null, ctx: null, page: 1, size: 20, status: '', list: [], total: 0 };

const STATUS_TABS = [
  ['', '全部'], ['UNPAID', '待支付'], ['PAID', '已支付'], ['PREPARING', '备餐中'],
  ['READY', '待取餐'], ['COMPLETED', '已完成'], ['REFUNDED', '已退款'], ['NO_SHOW', '未取餐'],
];
const PENDING = ['UNPAID', 'PAID', 'PREPARING', 'READY'];
const UNPAID_TIMEOUT_MS = 15 * 60 * 1000;

export async function renderAdminOrders(root, ctx) {
  st.root = root;
  st.ctx = ctx;
  root.innerHTML = `
    <div class="page-head">
      <div><h1>订单管理</h1><div class="desc">本食堂订单查询与异常处理。退款按原支付渠道退回，已核销订单原则不退款。</div></div>
      <div class="page-actions">
        <button class="btn btn-ghost" id="ao-refresh">${icon('refresh')}刷新</button>
      </div>
    </div>
    <div class="tabs mb-16" id="ao-tabs">
      ${STATUS_TABS.map(([v, l]) => `<button class="tab ${v === st.status ? 'active' : ''}" data-status="${v}">${l}</button>`).join('')}
    </div>
    <div class="card">
      <div class="card-body" id="ao-table"><div class="skeleton" style="height:176px"></div></div>
      <div class="pagination" id="ao-pager"></div>
    </div>`;
  document.getElementById('ao-refresh').addEventListener('click', () => load(1));
  document.getElementById('ao-tabs').addEventListener('click', (e) => {
    const t = e.target.closest('[data-status]');
    if (!t || t.dataset.status === st.status) return;
    st.status = t.dataset.status;
    document.querySelectorAll('#ao-tabs .tab').forEach((x) => x.classList.toggle('active', x === t));
    load(1);
  });
  await load(1);
}

async function load(page = st.page) {
  st.page = page;
  const box = document.getElementById('ao-table');
  try {
    const data = await api.get('/api/orders', {
      scope: 'canteen', page, size: st.size, status: st.status || undefined,
    });
    st.list = data.list || [];
    st.total = data.total || 0;
    render();
  } catch (err) {
    box.innerHTML = emptyState('加载失败', err.message, '!');
  }
}

function render() {
  const box = document.getElementById('ao-table');
  if (!st.list.length) {
    box.innerHTML = emptyState('暂无订单', '当前筛选条件下没有订单。', '单');
  } else {
    // 待处理订单排前（仅当前页内排序，不改变分页语义）
    const list = [...st.list].sort((a, b) => (PENDING.includes(b.status) ? 1 : 0) - (PENDING.includes(a.status) ? 1 : 0));
    const now = Date.now();
    box.innerHTML = `<div class="table-wrap"><table class="table">
      <thead><tr><th>订单号</th><th>餐次 / 取餐</th><th class="num">金额</th><th>状态</th><th>下单时间</th><th class="actions">操作</th></tr></thead>
      <tbody>${list.map((o) => {
        const overdue = o.status === 'UNPAID' && (now - new Date(o.created_at).getTime()) > UNPAID_TIMEOUT_MS;
        return `<tr class="${overdue ? 'row-warn' : ''}">
        <td><span class="mono small">${esc(o.order_no)}</span><div class="tiny muted">用户 #${o.user_id}</div></td>
        <td>${esc(o.meal_label)} ${esc(o.pickup_slot)}<div class="tiny muted">${esc(o.serve_date)}</div></td>
        <td class="num">${money(o.amount)}</td>
        <td>${statusBadge(o.status, o.status_label)}${overdue ? ' <span class="badge badge-amber">支付超时</span>' : ''}</td>
        <td class="small muted">${esc(fmtDateTime(o.created_at))}</td>
        <td class="actions">
          <button class="btn btn-ghost btn-sm" data-view="${o.id}">详情</button>
          ${PENDING.includes(o.status) ? `<button class="btn btn-ghost btn-sm" data-cancel="${o.id}">${o.status === 'UNPAID' ? '取消' : '退款'}</button>` : ''}
        </td>
      </tr>`;
      }).join('')}</tbody>
    </table></div>`;
    box.querySelectorAll('[data-view]').forEach((b) => b.addEventListener('click', () => viewOrder(Number(b.dataset.view))));
    box.querySelectorAll('[data-cancel]').forEach((b) => b.addEventListener('click', () => cancelOrder(Number(b.dataset.cancel), b)));
  }
  renderPager(document.getElementById('ao-pager'), st.page, st.total, st.size, load);
}

async function viewOrder(id) {
  try {
    const o = (await api.get(`/api/orders/${id}`)).order;
    const modal = openModal({
      title: `订单详情 · ${o.order_no}`,
      wide: true,
      body: `
        <div class="row row-wrap mb-16">${statusBadge(o.status, o.status_label)}
          <span class="small muted">${esc(o.serve_date)} ${esc(o.pickup_slot)} · ${esc(o.meal_label)}</span>
          <span class="spacer"></span><b class="price">${money(o.amount)}</b></div>
        <div class="table-wrap"><table class="table">
          <thead><tr><th>菜品</th><th class="num">数量</th><th class="num">单价</th><th class="num">小计</th></tr></thead>
          <tbody>${o.items.map((i) => `<tr><td>${esc(i.dish_name)}</td><td class="num">${i.qty}</td>
            <td class="num">${money(i.unit_price)}</td><td class="num">${money(i.amount)}</td></tr>`).join('')}</tbody>
        </table></div>
        <div class="grid grid-2 mt-16">
          <div class="small"><b>取餐窗口：</b>${esc((o.pickup_windows || []).join('、') || '—')}<br />
            <b>取餐码：</b><span class="mono">${esc(o.pickup_code || '未生成')}</span><br />
            <b>支付渠道：</b>${esc(o.pay_channel_label || '—')}</div>
          <div class="small"><b>备注：</b>${esc(o.note || '—')}<br />
            <b>下单时间：</b>${esc(fmtDateTime(o.created_at))}<br />
            <b>核销时间：</b>${esc(fmtDateTime(o.pickup_verified_at))}</div>
        </div>
        ${o.notice ? `<p class="small muted mt-12">${esc(o.notice)}</p>` : ''}`,
      footer: '<button class="btn btn-ghost" data-act="close">关闭</button>',
    });
    modal.root.querySelector('[data-act="close"]').addEventListener('click', modal.close);
  } catch (err) { toast(err.message, 'error'); }
}

async function cancelOrder(id, btn) {
  const ok = await confirmDialog({
    title: '取消 / 退款',
    message: '已支付订单将整单原路退款并释放份数；未支付订单直接关闭。此操作会记录审计日志，是否继续？',
    confirmText: '确认处理', danger: true,
  });
  if (!ok) return;
  setBusy(btn, true, '处理中…');
  try {
    const res = await api.post(`/api/orders/${id}/cancel`, {}, { idempotent: true });
    toast(res.refund_amount > 0 ? `已退款 ${money(res.refund_amount)}` : '订单已关闭', 'success');
    await load();
  } catch (err) {
    toast(err.message, 'error');
    setBusy(btn, false);
  }
}
