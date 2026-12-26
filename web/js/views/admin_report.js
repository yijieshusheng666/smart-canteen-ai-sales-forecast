import { desk, line, panel, table, bar, dateKey, currentCanteen, action } from '../layout.js';
import { chart } from '../charts.js';
import { api, download } from '../api.js';
import {
  icon,
  esc,
  money,
  num,
  pct,
  todayISO,
  toast,
  confirmDialog,
  emptyState,
  chartBars,
  mealLabel,
  delta,
} from '../ui.js';

const st = { root: null, ctx: null, canteenId: null, date: todayISO(), report: null, prev: null };

function shiftDate(iso, days) {
  const d = new Date(`${iso}T00:00:00`);
  d.setDate(d.getDate() + days);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

/* 环比：基期为 0 时不展示，避免出现 +100% 之类的噪声 */
function ratio(cur, prev) {
  const a = Number(cur),
    b = Number(prev);
  if (!Number.isFinite(a) || !Number.isFinite(b) || b === 0) return null;
  return (a - b) / b;
}

export async function renderAdminReport(root, ctx) {
  st.root = root;
  st.ctx = ctx;
  st.canteenId = ctx.state.user.canteen_id || ctx.state.canteenId;
  st.date = dateKey();
  root.innerHTML = '<div id="report-stage"></div>';
  await load();
}

async function load() {
  const stage = document.getElementById('report-stage');
  if (!stage) return;
  stage.innerHTML = '<div class="skeleton" style="height:224px"></div>';
  try {
    const [cur, prev] = await Promise.all([
      api.get('/api/reports/daily', { canteen_id: st.canteenId, date: st.date }),
      api
        .get('/api/reports/daily', { canteen_id: st.canteenId, date: shiftDate(st.date, -1) })
        .catch(() => null),
    ]);
    st.report = cur;
    st.prev = prev;
    await renderReport();
  } catch (err) {
    stage.innerHTML = `<div class="card">${emptyState('报表加载失败', err.message, '!')}</div>`;
  }
}

async function renderReport() {
  const r = st.report;
  const s = r.summary;
  const p = st.prev?.summary || null;
  const stage = document.getElementById('report-stage');
  const dSales = p ? delta(ratio(s.sales_qty, p.sales_qty), '较前一日') : '';
  const dAmount = p ? delta(ratio(s.sales_amount, p.sales_amount), '较前一日') : '';
  const dWaste = p ? delta(ratio(s.waste_rate, p.waste_rate), '较前一日', true) : '';
  const dPickup = p ? delta(ratio(s.on_time_pickup_rate, p.on_time_pickup_rate), '较前一日') : '';
  const admin = st.ctx.state.user.roles.includes('CANTEEN_ADMIN');
  const prev = await api.get('/api/reports/daily', {
    canteen_id: st.canteenId,
    date: shiftDate(st.date, -7),
  });
  const diffs = admin
    ? await api.get('/api/reconciliation/differences', { canteen_id: st.canteenId, date: st.date })
    : null;
  const rows = r.daily_trend.map((day, i) => ({
    ...day,
    actual: day.amount,
    pred: prev.daily_trend[i].amount,
  }));
  const trend = panel(
    '近七日营业额趋势',
    chart(rows, true),
    '<span class="small muted"><b class="accent">■</b> 本周　■ 上周同期（元）</span>',
  );
  const stalls = panel(
    '档口经营明细',
    table(
      ['档口名称', '实收金额', '销售份数', '核销率', '损耗率'],
      r.stall_sales
        .map(
          (i) =>
            `<tr><td>${esc(i.name)}</td><td>${money(i.amount)}</td><td>${i.qty} 份</td><td>${pct(i.pickup_rate)}</td><td>${pct(i.waste_rate)}</td></tr>`,
        )
        .join(''),
    ),
  );
  const ranking = panel(
    '菜品经营与损耗明细',
    table(
      ['菜品名称', '实收金额', '销售份数', '剩餐份数', '损耗率'],
      r.dish_ranking
        .slice(0, 6)
        .map(
          (i) =>
            `<tr><td>${esc(i.name)}</td><td>${money(i.amount)}</td><td>${i.sold_qty}</td><td>${i.leftover_qty}</td><td>${pct(i.waste_rate)}</td></tr>`,
        )
        .join(''),
    ),
  );
  const side = `<div class="inset"><b>${esc(st.ctx.state.environment.settle_time)} 自动对账 · ${currentCanteen().rules.auto_settle ? '已开启' : '已关闭'}</b>
    <div class="mt-12">${line('交易笔数', s.orders + ' 笔')}${admin ? line('待核对差异', diffs.pending.length + ' 笔') : ''}${line('实付总额', money(s.sales_amount))}</div></div>
    <div class="inset mt-16">${line('准时取餐率', pct(s.on_time_pickup_rate))}${bar(s.on_time_pickup_rate * 100)}</div>
    <div class="mt-16">${line('活跃用户', r.users.active_users)}${line('复购用户', r.users.repeat_users)}${line('预测偏差 WMAPE', pct(s.forecast_wmape))}</div>`;
  stage.innerHTML = desk(
    [
      ['当日总营收', money(s.sales_amount), s.sales_qty + ' 份 · ' + s.orders + ' 笔订单'],
      ['核销完成率', s.orders ? pct(s.pickup_count / s.orders) : '—', s.pickup_count + ' 笔已核销'],
      ['剩餐率', pct(s.waste_rate), '剩余 ' + s.leftover_qty + ' 份'],
    ],
    trend + `<div class="dense">${stalls}</div><div class="dense">${ranking}</div>`,
    icon('orders') + '自动对账与导出',
    side,
    action('report-export', '导出当日复盘报表', true) +
      (admin ? '<button class="btn btn-ghost btn-block mt-8" id="report-close">完成复盘</button>' : ''),
  );
  stage.querySelector('#report-export').onclick = exportCsv;
  if (admin) stage.querySelector('#report-close').onclick = closeDaily;
  stage.insertAdjacentHTML(
    'beforeend',
    `<details class="panel pad mt-16"><summary>查看完整经营明细</summary>
    <div class="grid grid-asym-wide mb-16">
      <div class="card">
        <div class="card-head"><h3>近七日销售额趋势</h3><span class="hint">${esc(r.date)}</span></div>
        <div class="card-body">${chartBars(r.daily_trend, 'amount', 'date', r.date)}</div>
      </div>
      <div class="card">
        <div class="card-head"><h3>餐次与用户</h3></div>
        <div class="card-body">
          ${
            r.meals.length
              ? r.meals
                  .map(
                    (
                      m,
                    ) => `<div class="rank-row"><span class="rank-no">${esc(mealLabel(m.meal_type).slice(0, 1))}</span>
            <span class="rank-name">${esc(mealLabel(m.meal_type))}</span>
            <span class="small muted">${m.orders} 单</span><b>${money(m.amount)}</b></div>`,
                  )
                  .join('')
              : '<p class="muted small">当日无餐次数据</p>'
          }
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
        ${
          r.dish_ranking.length
            ? `<div class="table-wrap"><table class="table">
          <thead><tr><th>#</th><th>菜品</th><th class="num">销量</th><th class="num">销售额</th><th class="num">剩余</th><th>剩餐率</th><th class="num">预测建议</th><th class="num">偏差</th></tr></thead>
          <tbody>${r.dish_ranking
            .map((d, i) => {
              const dev = d.deviation === null || !s.data_complete ? null : d.deviation;
              const rowCls = d.waste_rate > 0.3 ? 'row-danger' : dev !== null && dev > 0.2 ? 'row-warn' : '';
              const devBadge =
                dev === null
                  ? '—'
                  : `<span class="badge ${dev <= 0.2 ? 'badge-green' : dev <= 0.35 ? 'badge-amber' : 'badge-red'}">${pct(dev)}</span>`;
              return `<tr class="${rowCls}">
            <td class="muted">${i + 1}</td><td><b>${esc(d.name)}</b></td>
            <td class="num">${num(d.sold_qty)}</td><td class="num">${money(d.amount)}</td>
            <td class="num">${num(d.leftover_qty)}</td>
            <td><span class="badge ${d.waste_rate > 0.3 ? 'badge-red' : d.waste_rate > 0 ? 'badge-amber' : 'badge-gray'}">${pct(d.waste_rate)}</span></td>
            <td class="num">${d.pred_qty === null ? '—' : d.pred_qty}</td>
            <td class="num">${devBadge}</td>
          </tr>`;
            })
            .join('')}</tbody>
        </table></div>`
            : '<p class="muted small">当日暂无销量与剩餐数据。</p>'
        }
      </div>
    </div>

    <div class="grid grid-2">
      <div class="card">
        <div class="card-head"><h3>档口出餐效率与准时取餐率</h3></div>
        <div class="card-body">
          ${
            r.stalls.length
              ? `<div class="table-wrap"><table class="table">
            <thead><tr><th>档口</th><th class="num">核销单</th><th class="num">份数</th><th class="num">平均等待</th><th class="num">准时率</th></tr></thead>
            <tbody>${r.stalls
              .map(
                (x) => `<tr><td>${esc(x.name)}</td><td class="num">${x.pickup_orders}</td>
              <td class="num">${x.pickup_qty}</td><td class="num">${x.avg_wait_minutes} 分</td><td class="num">${pct(x.on_time_rate)}</td></tr>`,
              )
              .join('')}</tbody>
          </table></div>`
              : '<p class="muted small">当日暂无核销记录。</p>'
          }
        </div>
      </div>
      <div class="card">
        <div class="card-head"><h3>时段客流分布</h3></div>
        <div class="card-body">
          ${
            r.slots.length
              ? `<div class="table-wrap"><table class="table">
            <thead><tr><th>取餐时段</th><th class="num">订单数</th><th class="num">金额</th></tr></thead>
            <tbody>${r.slots.map((x) => `<tr><td>${esc(x.slot)}</td><td class="num">${x.orders}</td><td class="num">${money(x.amount)}</td></tr>`).join('')}</tbody>
          </table></div>`
              : '<p class="muted small">当日暂无时段数据。</p>'
          }
        </div>
      </div>
    </div>

    ${
      r.waste_alerts?.length
        ? `
      <div class="card mt-16 alarm">
        <div class="card-head"><h3>剩餐异常提醒</h3><span class="hint">单菜品剩餐率超过 30%</span></div>
        <div class="card-body">${r.waste_alerts
          .map(
            (d) => `<div class="rank-row">
          <span class="badge badge-red">${pct(d.waste_rate)}</span>
          <span class="rank-name">${esc(d.name)}</span>
          <span class="rank-bar"><span class="meter red"><i style="width:${Math.min(100, Math.round(d.waste_rate * 100))}%"></i></span></span>
          <span class="small muted">剩余 ${d.leftover_qty} 份</span>
          <span class="small muted">建议减少排期或下架</span>
        </div>`,
          )
          .join('')}</div>
      </div>`
        : ''
    }</details>`,
  );
}

async function exportCsv() {
  const ok = await confirmDialog({
    title: '导出报表',
    message: `将导出 ${st.date} 的菜品销量与剩餐明细（CSV，单次上限 10000 条），并记录审计日志。是否继续？`,
    confirmText: '确认导出',
  });
  if (!ok) return;
  try {
    await download(
      `/api/reports/daily/export?canteen_id=${st.canteenId}&date=${st.date}&confirm=true`,
      `daily_report_${st.canteenId}_${st.date}.csv`,
    );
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
