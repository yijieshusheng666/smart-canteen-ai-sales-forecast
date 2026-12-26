import {
  desk,
  panel,
  table,
  action,
  line,
  message,
  currentCanteen,
  dateKey,
  selectRows,
  total,
} from '../layout.js';
import { debounce } from '../ui.js';
import { api } from '../api.js';
import {
  icon,
  esc,
  money,
  fmtDateTime,
  statusBadge,
  toast,
  openModal,
  confirmDialog,
  setBusy,
  emptyState,
  renderPager,
} from '../ui.js';

const st = { root: null, ctx: null, page: 1, size: 20, status: '', list: [], total: 0 };

const STATUS_TABS = [
  ['', '全部'],
  ['UNPAID', '待支付'],
  ['PAID', '已支付'],
  ['PREPARING', '备餐中'],
  ['READY', '待取餐'],
  ['COMPLETED', '已完成'],
  ['REFUNDED', '已退款'],
  ['NO_SHOW', '未取餐'],
];
const PENDING = ['UNPAID', 'PAID', 'PREPARING', 'READY'];
export async function renderAdminOrders(root, ctx) {
  Object.assign(st, { root, ctx, page: 1, status: '', keyword: '', size: 7 });
  root.innerHTML = desk(
    [
      ['订单总数', '—', '本餐次'],
      ['退款与异常', '—', '本餐次'],
      ['未取餐标记', '—', '本餐次'],
    ],
    panel(
      '订单实时明细',
      `<div class="spread pad"><div class="chips" id="filters">${[...STATUS_TABS, ['CLOSED', '已关闭']].map(([key, t]) => `<button data-key="${key}" aria-pressed="${!key}">${t}</button>`).join('')}</div>
    <input class="compact" id="lookup" placeholder="搜索订单号 / 就餐者 / 菜品" aria-label="搜索订单"></div><div id="order-rows"></div><div class="pagination" id="pager"></div>`,
      action('refresh', '刷新'),
    ),
    icon('orders') + '订单详情与处置',
    message('请选择订单'),
  );
  root.querySelectorAll('#filters button').forEach(
    (b) =>
      (b.onclick = () => {
        st.status = b.dataset.key;
        root
          .querySelectorAll('#filters button')
          .forEach((x) => x.setAttribute('aria-pressed', String(x === b)));
        load(1);
      }),
  );
  root.querySelector('#lookup').oninput = debounce((e) => {
    st.keyword = e.target.value.trim();
    load(1);
  }, 300);
  root.querySelector('#refresh').onclick = () => load();
  await load();
}

async function load(page = st.page) {
  const { root, size, status, keyword } = st;
  const request = (st.request = Symbol());
  try {
    const data = await api.get('/api/orders', {
      scope: 'canteen',
      serve_date: dateKey(),
      meal_type: st.ctx.state.meal,
      status,
      keyword,
      page,
      size,
    });
    if (request !== st.request || !root.isConnected) return;
    st.page = page;
    const c = data.counts;
    const stats = root.querySelectorAll('.metrics section');
    const rules = currentCanteen().rules;
    [
      [
        total(Object.values(c), (x) => x) + '单',
        `待支付 ${c.UNPAID || 0} 单 · 已完成 ${c.COMPLETED || 0} 单`,
      ],
      [(c.REFUNDED || 0) + (c.CLOSED || 0) + '单', `退款 ${c.REFUNDED || 0} 单 · 关闭 ${c.CLOSED || 0} 单`],
      [(c.NO_SHOW || 0) + '单', `近 ${rules.block_days} 日满 ${rules.no_show_limit} 次限订`],
    ].forEach(([v, t], i) => {
      stats[i].querySelector('strong').textContent = v;
      stats[i].querySelector('small').textContent = t;
    });
    const items = (o) => o.items.map((i) => esc(i.dish_name) + ' ×' + i.qty).join('、');
    root.querySelector('#order-rows').innerHTML = table(
      ['订单号', '就餐者', '菜品摘要', '取餐码', '金额', '状态'],
      data.list
        .map(
          (o) => `<tr data-select="${o.id}">
    <td title="${esc(o.order_no)}">#${esc(o.order_no.slice(-8))}</td><td>${esc(o.account)}</td><td style="white-space:normal;max-width:145px">${items(o) || '—'}</td>
    <td>${esc(o.pickup_code || '—')}</td><td>${money(o.amount)}</td><td>${statusBadge(o.status, o.status_label)}</td></tr>`,
        )
        .join(''),
      '没有符合条件的订单',
    );
    renderPager(root.querySelector('#pager'), page, data.total, size, load);
    root.querySelector('.side-foot')?.remove();
    const side = root.querySelector('.side-body');
    side.innerHTML = message('请选择一笔订单');
    selectRows(root, (id) => {
      const o = data.list.find((x) => x.id === id);
      side.innerHTML = `<div class="spread"><b>#${esc(o.order_no)}</b><b>${money(o.amount)}</b></div>
      <p class="inset mt-16">${items(o) || '明细已退回'}</p><hr class="rule">
      ${line('●　下单', fmtDateTime(o.created_at))}${o.paid_at ? line('●　支付成功', fmtDateTime(o.paid_at)) : ''}
      ${line('◉　' + esc(o.status_label), fmtDateTime(o.pickup_verified_at))}
      <div class="inset mt-16"><b>${icon('clock')} 取餐时间　${esc(o.pickup_slot)}</b><hr class="rule">${line('就餐者', esc(o.account))}${line('手机', esc(o.phone || '未绑定'))}${line('取餐码', esc(o.pickup_code || '—'))}</div>
      <p class="small muted mt-16">${esc(o.note || o.notice)}</p>`;
      root.querySelector('.side-foot')?.remove();
      side.insertAdjacentHTML(
        'afterend',
        `<div class="side-foot">${action('order-action', PENDING.includes(o.status) ? '发起取消 / 退款' : '查看完整订单', true)}</div>`,
      );
      root.querySelector('#order-action').onclick = (e) =>
        PENDING.includes(o.status) ? cancelOrder(id, e.target) : viewOrder(id);
      side.querySelector('.inset').onclick = () => viewOrder(id);
    });
    root.querySelector('[data-select]')?.click();
  } catch (e) {
    toast(e.message, 'error');
  }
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
          <tbody>${o.items
            .map(
              (i) => `<tr><td>${esc(i.dish_name)}</td><td class="num">${i.qty}</td>
            <td class="num">${money(i.unit_price)}</td><td class="num">${money(i.amount)}</td></tr>`,
            )
            .join('')}</tbody>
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
  } catch (err) {
    toast(err.message, 'error');
  }
}

async function cancelOrder(id, btn) {
  const ok = await confirmDialog({
    title: '取消 / 退款',
    message: '已支付订单将整单原路退款并释放份数；未支付订单直接关闭。此操作会记录审计日志，是否继续？',
    confirmText: '确认处理',
    danger: true,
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
