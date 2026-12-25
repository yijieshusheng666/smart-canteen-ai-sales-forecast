import { api, download } from '../api.js';
import {
  icon,
  esc, money, num, pct, todayISO, toast, confirmDialog,
  emptyState, chartBars, mealLabel, delta,
} from '../ui.js';

const st = { root: null, ctx: null, canteenId: null, date: todayISO(), report: null, prev: null };

function shiftDate(iso, days) {
  const d = new Date(`${iso}T00:00:00`);
  d.setDate(d.getDate() + days);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

/* 环比：基期为 0 时不展示，避免出现 +100% 之类的噪声 */
function ratio(cur, prev) {
  const a = Number(cur), b = Number(prev);
  if (!Number.isFinite(a) || !Number.isFinite(b) || b === 0) return null;
  return (a - b) / b;
}

export async function renderAdminReport(root, ctx) {
  st.root = root;
  st.ctx = ctx;
  st.canteenId = ctx.state.user.canteen_id || ctx.state.canteenId;
  root.innerHTML = `
    <div class="page-head">
      <div><h1>经营报表</h1><div class="desc">销量、销售额、剩餐率、预测偏差与准时取餐率五项核心指标，按日期与餐次汇总。</div></div>
      <div class="page-actions">
        <button class="btn btn-ghost btn-sm" id="report-prev" title="前一天">${icon('chevronLeft')}前一天</button>
        <input class="input w-160" type="date" id="report-date" value="${st.date}" max="${todayISO()}" />
        <button class="btn btn-ghost btn-sm" id="report-next" title="后一天">后一天${icon('chevronRight')}</button>
        <button class="btn btn-ghost" id="report-refresh">${icon('refresh')}刷新</button>
        <button class="btn btn-ghost" id="report-export">${icon('download')}导出表格</button>
        <button class="btn btn-ghost" id="report-close">完成复盘</button>
      </div>
    </div>
    <div id="report-stage"><div class="skeleton" style="height:224px"></div></div>`;
  document.getElementById('report-date').addEventListener('change', (e) => { st.date = e.target.value; load(); });
  document.getElementById('report-prev').addEventListener('click', () => {
    st.date = shiftDate(st.date, -1);
    document.getElementById('report-date').value = st.date;
    load();
  });
  document.getElementById('report-next').addEventListener('click', () => {
    const next = shiftDate(st.date, 1);
    if (next > todayISO()) { toast('已经是最新一天', 'info'); return; }
    st.date = next;
    document.getElementById('report-date').value = st.date;
    load();
  });
  document.getElementById('report-refresh').addEventListener('click', load);
  document.getElementById('report-export').addEventListener('click', exportCsv);
  document.getElementById('report-close').addEventListener('click', closeDaily);
  await load();
}

async function load() {
  const stage = document.getElementById('report-stage');
  if (!stage) return;
  stage.innerHTML = '<div class="skeleton" style="height:224px"></div>';
  try {
    const [cur, prev] = await Promise.all([
      api.get('/api/reports/daily', { canteen_id: st.canteenId, date: st.date }),
      api.get('/api/reports/daily', { canteen_id: st.canteenId, date: shiftDate(st.date, -1) }).catch(() => null),
    ]);
    st.report = cur;
    st.prev = prev;
    renderReport();
  } catch (err) {
    stage.innerHTML = `<div class="card">${emptyState('报表加载失败', err.message, '!')}</div>`;
  }
}

function renderReport() {
  const r = st.report;
  const s = r.summary;
  const p = st.prev?.summary || null;
  const stage = document.getElementById('report-stage');
  const dSales = p ? delta(ratio(s.sales_qty, p.sales_qty), '较前一日') : '';
  const dAmount = p ? delta(ratio(s.sales_amount, p.sales_amount), '较前一日') : '';
  const dWaste = p ? delta(ratio(s.waste_rate, p.waste_rate), '较前一日', true) : '';
  const dPickup = p ? delta(ratio(s.on_time_pickup_rate, p.on_time_pickup_rate), '较前一日') : '';
  stage.innerHTML = `
    <div class="summary-grid mb-16">
      <div class="stat"><div class="label">销量</div><div class="value">${num(s.sales_qty)}<small>份</small></div><div class="foot">${num(s.orders)} 笔订单 ${dSales}</div></div>
      <div class="stat blue"><div class="label">销售额</div><div class="value">${money(s.sales_amount)}</div><div class="foot">已支付/已完成订单 ${dAmount}</div></div>
      <div class="stat amber"><div class="label">剩餐率</div><div class="value">${pct(s.waste_rate)}</div><div class="foot">剩余 ${s.leftover_qty} 份 / ${s.leftover_weight} kg ${dWaste}</div></div>
      <div class="stat ${s.forecast_wmape === null ? 'amber' : (s.forecast_wmape <= 0.2 ? 'green' : 'red')}"><div class="label">预测偏差 WMAPE</div><div class="value">${s.data_complete ? (s.forecast_wmape === null ? '—' : pct(s.forecast_wmape)) : '<span class="value-text">统计中</span>'}</div><div class="foot">${s.data_complete ? '目标 ≤ 20%' : '当日销量未完整，暂不结论'}</div></div>
      <div class="stat"><div class="label">准时取餐率</div><div class="value">${s.on_time_pickup_rate === null ? '—' : pct(s.on_time_pickup_rate)}</div><div class="foot">${s.pickup_count} 笔已核销 ${dPickup}</div></div>
    </div>

    <div class="grid grid-asym-wide mb-16">
      <div class="card">
        <div class="card-head"><h3>近七日销售额趋势</h3><span class="hint">${esc(r.date)}</span></div>
        <div class="card-body">${chartBars(r.daily_trend, 'amount', 'date', r.date)}</div>
      </div>
      <div class="card">
        <div class="card-head"><h3>餐次与用户</h3></div>
        <div class="card-body">
          ${r.meals.length ? r.meals.map((m) => `<div class="rank-row"><span class="rank-no">${esc(mealLabel(m.meal_type).slice(0, 1))}</span>
            <span class="rank-name">${esc(mealLabel(m.meal_type))}</span>
            <span class="small muted">${m.orders} 单</span><b>${money(m.amount)}</b></div>`).join('') : '<p class="muted small">当日无餐次数据</p>'}
          <div class="section-title mt-16 mb-8">用户复购与流失</div>
          <div class="nutrition-preview cols-2">
            <div class="nutrition-cell"><b>${r.users.active_users}</b><span>活跃用户</span></div>
            <div class="nutrition-cell"><b>${r.users.repeat_users}</b><span>复购用户</span></div>
            <div class="nutrition-cell"><b>${r.users.new_users}</b><span>新客</span></div>
            <div class="nutrition-cell"><b>${r.users.churn_users_7d}</b><span>7 日流失</span></div>
          </div>
        </div>
      </div>
    </div>

    <div class="card mb-16">
      <div class="card-head"><h3>菜品销量排名与剩餐率</h3><span class="hint">共 ${r.dish_ranking.length} 道菜 · 剩餐率 >30% 标红、预测偏差 >20% 标黄</span></div>
      <div class="card-body">
        ${r.dish_ranking.length ? `<div class="table-wrap"><table class="table">
          <thead><tr><th>#</th><th>菜品</th><th class="num">销量</th><th class="num">销售额</th><th class="num">剩余</th><th>剩餐率</th><th class="num">预测建议</th><th class="num">偏差</th></tr></thead>
          <tbody>${r.dish_ranking.map((d, i) => {
            const dev = (d.deviation === null || !s.data_complete) ? null : d.deviation;
            const rowCls = d.waste_rate > 0.3 ? 'row-danger' : (dev !== null && dev > 0.2 ? 'row-warn' : '');
            const devBadge = dev === null ? '—'
              : `<span class="badge ${dev <= 0.2 ? 'badge-green' : dev <= 0.35 ? 'badge-amber' : 'badge-red'}">${pct(dev)}</span>`;
            return `<tr class="${rowCls}">
            <td class="muted">${i + 1}</td><td><b>${esc(d.name)}</b></td>
            <td class="num">${num(d.sold_qty)}</td><td class="num">${money(d.amount)}</td>
            <td class="num">${num(d.leftover_qty)}</td>
            <td><span class="badge ${d.waste_rate > 0.3 ? 'badge-red' : d.waste_rate > 0 ? 'badge-amber' : 'badge-gray'}">${pct(d.waste_rate)}</span></td>
            <td class="num">${d.pred_qty === null ? '—' : d.pred_qty}</td>
            <td class="num">${devBadge}</td>
          </tr>`;
          }).join('')}</tbody>
        </table></div>` : '<p class="muted small">当日暂无销量与剩餐数据。</p>'}
      </div>
    </div>

    <div class="grid grid-2">
      <div class="card">
        <div class="card-head"><h3>档口出餐效率与准时取餐率</h3></div>
        <div class="card-body">
          ${r.stalls.length ? `<div class="table-wrap"><table class="table">
            <thead><tr><th>档口</th><th class="num">核销单</th><th class="num">份数</th><th class="num">平均等待</th><th class="num">准时率</th></tr></thead>
            <tbody>${r.stalls.map((x) => `<tr><td>${esc(x.name)}</td><td class="num">${x.pickup_orders}</td>
              <td class="num">${x.pickup_qty}</td><td class="num">${x.avg_wait_minutes} 分</td><td class="num">${pct(x.on_time_rate)}</td></tr>`).join('')}</tbody>
          </table></div>` : '<p class="muted small">当日暂无核销记录。</p>'}
        </div>
      </div>
      <div class="card">
        <div class="card-head"><h3>时段客流分布</h3></div>
        <div class="card-body">
          ${r.slots.length ? `<div class="table-wrap"><table class="table">
            <thead><tr><th>取餐时段</th><th class="num">订单数</th><th class="num">金额</th></tr></thead>
            <tbody>${r.slots.map((x) => `<tr><td>${esc(x.slot)}</td><td class="num">${x.orders}</td><td class="num">${money(x.amount)}</td></tr>`).join('')}</tbody>
          </table></div>` : '<p class="muted small">当日暂无时段数据。</p>'}
        </div>
      </div>
    </div>

    ${r.waste_alerts?.length ? `
      <div class="card mt-16 alarm">
        <div class="card-head"><h3>剩餐异常提醒</h3><span class="hint">单菜品剩餐率超过 30%</span></div>
        <div class="card-body">${r.waste_alerts.map((d) => `<div class="rank-row">
          <span class="badge badge-red">${pct(d.waste_rate)}</span>
          <span class="rank-name">${esc(d.name)}</span>
          <span class="rank-bar"><span class="meter red"><i style="width:${Math.min(100, Math.round(d.waste_rate * 100))}%"></i></span></span>
          <span class="small muted">剩余 ${d.leftover_qty} 份</span>
          <span class="small muted">建议减少排期或下架</span>
        </div>`).join('')}</div>
      </div>` : ''}`;
}

async function exportCsv() {
  const ok = await confirmDialog({
    title: '导出报表',
    message: `将导出 ${st.date} 的菜品销量与剩餐明细（CSV，单次上限 10000 条），并记录审计日志。是否继续？`,
    confirmText: '确认导出',
  });
  if (!ok) return;
  try {
    await download(`/api/reports/daily/export?canteen_id=${st.canteenId}&date=${st.date}&confirm=true`,
      `daily_report_${st.canteenId}_${st.date}.csv`);
    toast('报表已导出', 'success');
  } catch (err) {
    toast(err.message, 'error');
  }
}

async function closeDaily() {
  const ok = await confirmDialog({
    title: '完成复盘',
    message: `将 ${st.date} 的菜单状态标记为「已复盘」，请确认剩餐登记与日报核对已完成。`,
    confirmText: '完成复盘',
  });
  if (!ok) return;
  try {
    await api.post('/api/reports/daily/close', { canteen_id: st.canteenId, date: st.date });
    toast('已标记复盘完成', 'success');
    await load();
  } catch (err) {
    toast(err.message, 'error');
  }
}
