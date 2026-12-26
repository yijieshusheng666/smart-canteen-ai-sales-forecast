import {
  desk,
  table,
  currentCanteen,
  action,
  bar,
  panel,
  dateKey,
  line,
  message,
  selectRows,
} from '../layout.js';
import { pct, fmtDateTime } from '../ui.js';
import { api } from '../api.js';
import { icon, esc, money, todayISO, statusBadge, toast, confirmDialog, setBusy, emptyState } from '../ui.js';

const st = { root: null, ctx: null, canteenId: null, date: todayISO(), diffs: [] };

const TYPE_LABEL = { AMOUNT: '金额差异', STATUS: '状态差异', TIME: '时间差异' };

export async function renderAdminReconcile(root, ctx) {
  st.root = root;
  st.ctx = ctx;
  st.canteenId = ctx.state.user.canteen_id || ctx.state.canteenId;
  st.date = dateKey();
  await load();
}

async function load() {
  const root = st.root;
  const query = { canteen_id: st.canteenId, date: st.date };
  const [data, summary] = await Promise.all([
    api.get('/api/reconciliation/differences', query),
    api.get('/api/reconciliation/summary', { date: st.date }),
  ]);
  if (!root.isConnected) return;
  st.diffs = data.differences;
  const r = summary.rows[0];
  const rules = currentCanteen().rules;
  const side = `<div class="inset"><b>每日 ${esc(st.ctx.state.environment.settle_time)} 自动对账</b>
    ${line('开启', '<input aria-label="自动对账" type="checkbox" id="auto" class="switch" ' + (rules.auto_settle ? 'checked' : '') + '>')}</div>
    <hr class="rule"><h3>渠道对账分布</h3>
    ${
      Object.entries(summary.channels)
        .map(
          ([k, v]) => `<div class="mt-16">${line(esc(k), pct(v / r.paid))}${bar((100 * v) / r.paid)}</div>`,
        )
        .join('') || message('当日无成功支付流水')
    }
    <hr class="rule"><h3>对账信息</h3>
    ${line('操作人', summary.last ? (summary.operator ? '用户 #' + summary.operator : '系统调度器') : '—')}
    ${line('最后对账时间', fmtDateTime(summary.last))}<p class="muted tiny mt-16">仅统计本系统有菜单归属的支付和退款。</p>`;
  const rows = summary.rows
    .map(
      (day, i) =>
        `<tr data-select="${i}"><td>${day.date}</td><td>${day.count} 笔</td><td>${money(day.system)}</td><td>${money(day.paid)}</td><td>${money(day.gap)}</td><td>${day.gap ? '<span class="badge badge-amber">待复核</span>' : day.count ? '<span class="badge badge-green">总额一致</span>' : '—'}</td></tr>`,
    )
    .join('');
  root.innerHTML = desk(
    [
      ['系统应收总额', money(r.system), '当日净额'],
      ['渠道实收总额', money(r.paid), '对账差异 ' + money(r.gap)],
      ['待处理差异单', data.pending.length + '笔', '逐笔核对支付记录'],
    ],
    panel(
      '每日对账批次与流水明细',
      table(['对账日期', '支付笔数', '系统金额', '渠道金额', '差额', '金额核对'], rows),
      `<div class="tools">${action('rc-refresh', '刷新') + action('rc-export', icon('download') + ' 导出')}</div>`,
    ) + '<div id="rc-stage"></div>',
    '对账策略与操作',
    side,
    action('rc-run', '立即执行人工对账', true),
  );
  root.querySelector('#rc-run').onclick = runReconcile;
  root.querySelector('#rc-refresh').onclick = load;
  root.querySelector('#auto').onchange = async (e) => {
    const el = e.target;
    try {
      currentCanteen().rules = await api.put('/api/canteen-rules', { ...rules, auto_settle: el.checked });
      toast('对账策略已保存', 'success');
    } catch (err) {
      el.checked = !el.checked;
      toast(err.message, 'error');
    }
  };
  root.querySelector('#rc-export').onclick = () => {
    const csv =
      '日期,支付笔数,系统金额,渠道金额,差额\n' +
      summary.rows.map((d) => [d.date, d.count, d.system, d.paid, d.gap].join(',')).join('\n');
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob(['\ufeff' + csv], { type: 'text/csv;charset=utf-8' }));
    a.download = '对账-' + st.date + '.csv';
    a.click();
    URL.revokeObjectURL(a.href);
  };
  selectRows(root, (i) => {
    st.date = summary.rows[i].date;
    st.ctx.state.date = st.date;
    document.getElementById('day').value = st.date;
    load();
  });
  if (st.diffs.length) render(data);
}

function render(data) {
  const stage = document.getElementById('rc-stage');
  stage.innerHTML = `
    <div class="card">
      <div class="card-head"><h3>差异明细</h3><span class="hint">未确认的差异行标红</span></div>
      <div class="card-body">
        ${
          st.diffs.length
            ? `<div class="table-wrap"><table class="table">
          <thead><tr><th>类型</th><th>订单号</th><th>订单状态</th><th class="num">订单金额</th><th class="num">渠道金额</th><th>说明</th><th class="actions">操作</th></tr></thead>
          <tbody>${st.diffs
            .map(
              (d) => `<tr class="${d.confirmed ? '' : 'row-danger'}">
            <td><span class="badge badge-red">${esc(TYPE_LABEL[d.type] || d.type)}</span></td>
            <td class="mono small">${esc(d.order_no)}</td>
            <td>${statusBadge(d.order_status, d.order_status)}</td>
            <td class="num">${d.order_amount !== undefined ? money(d.order_amount) : '—'}</td>
            <td class="num">${d.payment_amount !== undefined ? money(d.payment_amount) : '—'}</td>
            <td class="small">${esc(d.detail || '')}${d.gap_minutes ? `（相差 ${d.gap_minutes} 分钟）` : ''}</td>
            <td class="actions">${
              d.confirmed
                ? '<span class="badge badge-green">已确认</span>'
                : `<button class="btn btn-ghost btn-sm" data-confirm="${esc(d.order_no)}">确认差异</button>`
            }</td>
          </tr>`,
            )
            .join('')}</tbody>
        </table></div>`
            : emptyState('未发现对账差异', '当前日期渠道流水与系统订单一致。', '✓')
        }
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
      canteen_id: st.canteenId,
      serve_date: st.date,
      order_no: orderNo,
      note: '财务/管理员核对确认',
    });
    toast('差异已确认', 'success');
    await load();
  } catch (err) {
    toast(err.message, 'error');
    setBusy(btn, false);
  }
}
