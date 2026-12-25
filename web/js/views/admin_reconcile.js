import { api } from '../api.js';
import {
  icon,
  esc, money, todayISO, statusBadge, toast, confirmDialog, setBusy, emptyState,
} from '../ui.js';

const st = { root: null, ctx: null, canteenId: null, date: todayISO(), diffs: [] };

const TYPE_LABEL = { AMOUNT: '金额差异', STATUS: '状态差异', TIME: '时间差异' };

export async function renderAdminReconcile(root, ctx) {
  st.root = root;
  st.ctx = ctx;
  st.canteenId = ctx.state.user.canteen_id || ctx.state.canteenId;
  root.innerHTML = `
    <div class="page-head">
      <div><h1>对账</h1><div class="desc">以支付渠道流水与系统订单双向比对。差异分为金额、状态、时间三类，进入待处理列表并告警。</div></div>
      <div class="page-actions">
        <input class="input w-160" type="date" id="rc-date" value="${st.date}" />
        <button class="btn btn-ghost" id="rc-refresh">${icon('search')}查询差异</button>
        <button class="btn" id="rc-run">运行对账</button>
      </div>
    </div>
    <div id="rc-stage"><div class="skeleton" style="height:200px"></div></div>`;
  document.getElementById('rc-date').addEventListener('change', (e) => { st.date = e.target.value; load(); });
  document.getElementById('rc-refresh').addEventListener('click', load);
  document.getElementById('rc-run').addEventListener('click', runReconcile);
  await load();
}

async function load() {
  const stage = document.getElementById('rc-stage');
  try {
    const data = await api.get('/api/reconciliation/differences', { canteen_id: st.canteenId, date: st.date });
    st.diffs = data.differences || [];
    render(data);
  } catch (err) {
    stage.innerHTML = `<div class="card">${emptyState('查询失败', err.message, '!')}</div>`;
  }
}

function render(data) {
  const stage = document.getElementById('rc-stage');
  const pending = data.pending || [];
  const gapAmount = st.diffs.reduce((s, d) => {
    if (d.order_amount === undefined || d.payment_amount === undefined) return s;
    return s + Math.abs(Number(d.order_amount) - Number(d.payment_amount));
  }, 0);
  stage.innerHTML = `
    <div class="grid grid-4 mb-16">
      <div class="stat"><div class="label">差异笔数</div><div class="value">${st.diffs.length}</div><div class="foot">待确认 ${pending.length} 笔</div></div>
      <div class="stat ${gapAmount > 0 ? 'red' : ''}"><div class="label">差异金额</div><div class="value">${money(gapAmount)}</div><div class="foot">订单与渠道金额差绝对值合计</div></div>
      <div class="stat ${pending.length ? 'red' : 'green'}"><div class="label">对账状态</div><div class="value value-text">${pending.length ? '存在差异' : '账实一致'}</div><div class="foot">${esc(st.date)}</div></div>
      <div class="stat blue"><div class="label">核对范围</div><div class="value value-text">渠道流水 × 订单</div><div class="foot">系统内支付流水</div></div>
    </div>
    ${pending.length ? `<div class="verify-result fail mb-16"><h4>${icon('alert')}存在待处理差异</h4><div class="small">差异订单需逐笔确认，确认结果留痕。请核对渠道流水后处理。</div></div>` : ''}
    <div class="card">
      <div class="card-head"><h3>差异明细</h3><span class="hint">未确认的差异行标红</span></div>
      <div class="card-body">
        ${st.diffs.length ? `<div class="table-wrap"><table class="table">
          <thead><tr><th>类型</th><th>订单号</th><th>订单状态</th><th class="num">订单金额</th><th class="num">渠道金额</th><th>说明</th><th class="actions">操作</th></tr></thead>
          <tbody>${st.diffs.map((d) => `<tr class="${d.confirmed ? '' : 'row-danger'}">
            <td><span class="badge badge-red">${esc(TYPE_LABEL[d.type] || d.type)}</span></td>
            <td class="mono small">${esc(d.order_no)}</td>
            <td>${statusBadge(d.order_status, d.order_status)}</td>
            <td class="num">${d.order_amount !== undefined ? money(d.order_amount) : '—'}</td>
            <td class="num">${d.payment_amount !== undefined ? money(d.payment_amount) : '—'}</td>
            <td class="small">${esc(d.detail || '')}${d.gap_minutes ? `（相差 ${d.gap_minutes} 分钟）` : ''}</td>
            <td class="actions">${d.confirmed
              ? '<span class="badge badge-green">已确认</span>'
              : `<button class="btn btn-ghost btn-sm" data-confirm="${esc(d.order_no)}">确认差异</button>`}</td>
          </tr>`).join('')}</tbody>
        </table></div>` : emptyState('未发现对账差异', '当前日期渠道流水与系统订单一致。', '✓')}
      </div>
    </div>`;
  stage.querySelectorAll('[data-confirm]').forEach((btn) => {
    btn.addEventListener('click', () => confirmDiff(btn.dataset.confirm, btn));
  });
}

async function runReconcile(e) {
  const ok = await confirmDialog({
    title: '运行对账',
    message: `将拉取 ${st.date} 的渠道流水与订单逐笔比对，差异进入待处理列表并告警。是否继续？`,
    confirmText: '运行对账',
  });
  if (!ok) return;
  setBusy(e.target, true, '对账中…');
  try {
    const data = await api.post('/api/reconciliation/run', { canteen_id: st.canteenId, serve_date: st.date });
    toast(`对账完成：${data.differences_count} 笔差异`, data.differences_count ? 'warn' : 'success');
    await load();
  } catch (err) {
    toast(err.message, 'error');
  } finally {
    setBusy(e.target, false);
  }
}

async function confirmDiff(orderNo, btn) {
  const ok = await confirmDialog({
    title: '确认对账差异',
    message: `确认订单 ${orderNo} 的差异已核对？确认结果将记录审计日志。`,
    confirmText: '确认',
  });
  if (!ok) return;
  setBusy(btn, true, '确认中…');
  try {
    await api.post('/api/reconciliation/confirm', {
      canteen_id: st.canteenId, serve_date: st.date, order_no: orderNo, note: '财务/管理员核对确认',
    });
    toast('差异已确认', 'success');
    await load();
  } catch (err) {
    toast(err.message, 'error');
    setBusy(btn, false);
  }
}
