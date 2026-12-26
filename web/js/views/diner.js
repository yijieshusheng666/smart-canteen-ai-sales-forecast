import { desk, photo, message, panel, bar, line, total } from '../layout.js';
import { saveTicket, offlineView } from '../offline.js';
import { api } from '../api.js';
import { state, clearCart } from '../state.js';
import {
  icon,
  esc,
  money,
  num,
  fmtDateTime,
  mealLabel,
  byMeal,
  statusBadge,
  toast,
  openModal,
  confirmDialog,
  setBusy,
  emptyState,
  catClass,
  catGlyph,
  orderSteps,
  stepper,
} from '../ui.js';

const local = {
  canteenId: null,
  meal: null,
  slot: '',
  menus: [],
  note: '',
  root: null,
  ctx: null,
};
let ordersFilter = 'ALL';
let ordersPage = 1;
let railObserver = null;
let payTimer = null;

/* ================================================================== */
/* 今日点餐                                                            */
/* ================================================================== */
export async function renderMenu(root, ctx) {
  local.root = root;
  local.ctx = ctx;
  local.canteenId = ctx.state.canteenId;
  local.meal = state.meal;
  local.slot = '';
  local.note = '';
  root.innerHTML = '<div id="diner-stage"></div>';
  bindStageEvents();
  await loadMenus();
}

function bindStageEvents() {
  const stage = document.getElementById('diner-stage');
  if (!stage || stage.dataset.bound) return;
  stage.dataset.bound = '1';
  stage.addEventListener('click', (e) => {
    const block = currentBlock();
    if (!block) return;
    const detail = e.target.closest('[data-act="dish-detail"]');
    if (detail) {
      const item = block.stalls.flatMap((s) => s.items).find((i) => i.id === Number(detail.dataset.dish));
      if (item) openDishDetail(item);
      return;
    }
    const btn = e.target.closest('[data-cart-act]');
    if (!btn) return;
    const item = block.stalls.flatMap((s) => s.items).find((i) => i.id === Number(btn.dataset.dish));
    if (!item || block.menu.status !== 'ORDERING') return;
    addToCart(block.menu, item, btn.dataset.cartAct === 'plus' ? 1 : -1);
  });
}

async function loadMenus(showToast = false) {
  const stage = document.getElementById('diner-stage');
  if (!stage) return;
  stage.innerHTML = `<div class="grid grid-3">${'<div class="skeleton" style="height:160px"></div>'.repeat(3)}</div>`;
  try {
    const params = { canteen_id: local.canteenId, serve_date: state.date };
    if (local.meal) params.meal_type = local.meal;
    if (local.slot) params.slot = local.slot;
    const data = await api.get('/api/menus/today', params);
    local.menus = (data.menus || []).sort(byMeal);
    if (!local.meal) {
      const open = local.menus.find((m) => m.menu.status === 'ORDERING');
      local.meal = (open || local.menus[0])?.menu.meal_type || null;
    }
    renderMenuStage();
    if (showToast) toast('菜单已刷新', 'success', 1600);
  } catch (err) {
    stage.innerHTML = emptyState('菜单加载失败', err.message, '!');
    toast(err.message, 'error');
  }
}

function currentBlock() {
  return local.menus.find((m) => m.menu.meal_type === local.meal) || local.menus[0] || null;
}

function renderMenuStage() {
  const stage = local.root.querySelector('#diner-stage');
  if (!stage) return;
  const block = currentBlock();
  if (!block) {
    stage.innerHTML = panel('就餐点餐', message('该餐次暂无菜单。请切换顶部的日期或餐次。'));
    return;
  }
  const { menu, slots } = block;
  const items = block.stalls.flatMap((s) => s.items).sort((a, b) => a.dish_id - b.dish_id);
  const available = items.filter((i) => i.remaining > 0 && i.status === 'SELLING');
  if (!slots.some((s) => s.enabled && s.value === local.slot))
    local.slot = slots.find((s) => s.enabled)?.value || '';
  const tags = ['全部', '高蛋白', '低卡轻食', '今日特惠'];
  const active = local.filter || '全部';
  const shown = items.filter(
    (i) =>
      active === '全部' ||
      (active === '高蛋白' && i.nutrition?.protein >= 20) ||
      (active === '低卡轻食' && i.category === '轻食') ||
      (active === '今日特惠' && i.promo_price),
  );
  const cart = state.cart.filter((i) => i.menuId === menu.id);
  const count = total(cart, (i) => i.qty);
  const sum = total(cart, (i) => Math.round(i.price * 100) * i.qty) / 100;
  const cutoff = menu.cutoff_at.slice(11, 16);
  const body = `<div class="spread"><h3>推荐${esc(menu.meal_label)} · 招牌单品</h3><div class="chips">${tags.map((t) => `<button data-filter="${t}" aria-pressed="${active === t}">${t}</button>`).join('')}</div></div>
  <div class="food-grid">${shown
    .map((i) => {
      const qty = cart.find((c) => c.id === i.id)?.qty || 0;
      return `<article class="panel"><button class="dish-link" data-act="dish-detail" data-dish="${i.id}">
      ${photo(i, 'wide')}<span class="spread"><span>${esc(i.name)}</span><span>${money(i.price)}</span></span></button>
      <div class="tags">${[
        ...(i.promo_price ? ['特惠'] : []),
        ...(i.nutrition?.allergens || []).map((a) => '含' + a),
        ...i.taste_tags,
      ]
        .slice(0, 2)
        .map((t) => `<span class="tag-sm">${esc(t)}</span>`)
        .join('')}</div>
      <div class="stock"><div>${bar((100 * i.remaining) / Math.max(1, i.planned_qty))}余 ${i.remaining} 份</div>
      ${available.includes(i) && menu.status === 'ORDERING' ? stepper(i.id, qty, { max: Math.min(menu.max_qty, i.remaining) }) : `<small>${esc(menu.status === 'ORDERING' ? i.status_label : menu.status_label)}</small>`}</div></article>`;
    })
    .join('')}</div>${shown.length ? '' : message('当前筛选条件下暂无菜品') || ''}`;
  const side = `<select class="select" id="slot" aria-label="取餐时间">${slots.map((s) => `<option value="${s.value}" ${s.value === local.slot ? 'selected' : ''} ${s.enabled ? '' : 'disabled'}>取餐时间　${s.value} ${s.enabled ? '' : '· 不可选'}</option>`).join('')}</select>
  ${cart.map((i) => `<div class="food-line">${photo(i)}<div><b>${esc(i.name)}</b>${stepper(i.id, i.qty, { max: Math.min(menu.max_qty, i.remaining) })}</div><b>${money(i.price * i.qty)}</b></div>`).join('') || message('选择菜品加入预订车')}
  ${count ? `<input class="input mt-16" id="note" maxlength="128" placeholder="订单备注（选填）" value="${esc(local.note)}">` : ''}`;
  const foot = `${line('小计', money(sum))}${line('打包费', money(0))}<hr class="rule">
    <div class="spread money-total">合计 <b>${money(sum)}</b></div><button class="btn btn-block" id="checkout-btn" ${count && local.slot ? '' : 'disabled'}>确认预订并支付　${money(sum)}</button>
    <small>${state.environment.demo_mode ? '演示支付 · 不会真实扣款' : '请在截单前完成支付'}</small>`;
  stage.innerHTML =
    desk(
      [
        ['可订菜品', available.length, `已选 ${count} 份 · 共 ${items.length} 道菜`],
        ['距截单剩余', '<span id="time-left">—</span>', `${menu.meal_label}预订截止 ${cutoff}`],
        ['单品限购', menu.max_qty + '份', '同一餐次跨档口合计'],
      ],
      body,
      `${icon('cart')}我的预订车　(${count})`,
      side,
      foot,
    ) + (count ? `<button class="btn floating-cart">查看预订车 · ${count} 份　${money(sum)}</button>` : '');
  stage
    .querySelector('.floating-cart')
    ?.addEventListener('click', () =>
      stage.querySelector('.work-side').scrollIntoView({ behavior: 'smooth', block: 'center' }),
    );
  stage.querySelectorAll('[data-filter]').forEach(
    (b) =>
      (b.onclick = () => {
        local.filter = b.dataset.filter;
        renderMenuStage();
      }),
  );
  stage.querySelector('#slot').onchange = (e) => {
    local.slot = e.target.value;
  };
  stage.querySelector('#note')?.addEventListener('input', (e) => {
    local.note = e.target.value;
  });
  stage.querySelector('#checkout-btn').onclick = () => checkout(block);
  const el = stage.querySelector('#time-left');
  const tick = () => {
    if (!el.isConnected) return;
    const min = Math.ceil((Date.parse(menu.cutoff_at) - Date.now()) / 60000);
    el.textContent =
      min > 0 ? [Math.floor(min / 60), min % 60].map((n) => String(n).padStart(2, '0')).join(':') : '已截单';
    if (min > 0) setTimeout(tick, 15000);
  };
  tick();
}

function openDishDetail(item) {
  const n = item.nutrition;
  const modal = openModal({
    title: item.name,
    body: `
      <div class="row detail-head">
        <div class="dish-thumb detail-thumb ${catClass(item.category)}">${catGlyph(item.category)}</div>
        <div class="flex-1">
          <div class="price price-lg">${money(item.price)}</div>
          <div class="dish-tags mt-8">${(item.taste_tags || []).map((t) => `<span class="tag">${esc(t)}</span>`).join('')}</div>
          <div class="small muted mt-8">${esc(item.category)} · 本餐次余 ${item.remaining} 份</div>
          <div class="small muted">预计等待 ${item.estimated_wait_minutes ?? 0} 分钟</div>
        </div>
      </div>
      <div class="section-title mt-24 mb-8">营养标签（每份）</div>
      ${
        n
          ? `
        <div class="nutrition-preview">
          <div class="nutrition-cell"><b>${Math.round(n.calories)}</b><span>千卡</span></div>
          <div class="nutrition-cell"><b>${n.protein}g</b><span>蛋白质</span></div>
          <div class="nutrition-cell"><b>${n.fat}g</b><span>脂肪</span></div>
          <div class="nutrition-cell"><b>${n.carb}g</b><span>碳水</span></div>
          <div class="nutrition-cell"><b>${Math.round(n.sodium)}mg</b><span>钠</span></div>
        </div>
        <div class="mt-12 small"><b>过敏原：</b>${n.allergens?.length ? n.allergens.map((a) => `<span class="badge badge-red">${esc(a)}</span>`).join(' ') : '<span class="muted">未标注常见过敏原</span>'}</div>
      `
          : '<p class="muted small mt-8">营养师尚未维护该菜品配方。</p>'
      }
    `,
    footer: '<button class="btn btn-ghost" data-act="close">关闭</button>',
  });
  modal.root.querySelector('[data-act="close"]').addEventListener('click', modal.close);
}

function addToCart(menu, item, delta) {
  if (state.cartMenuId !== menu.id) clearCart();
  state.cartMenuId = menu.id;
  const row = state.cart.find((r) => r.id === item.id);
  const qty = (row?.qty || 0) + delta;
  const all = total(
    state.cart.filter((r) => r.dishId === item.dish_id),
    (i) => i.qty,
  );
  if (delta > 0 && all >= menu.max_qty) return toast(`单品限购 ${menu.max_qty} 份`, 'warn');
  if (qty > item.remaining) return toast('超过剩余份数', 'warn');
  if (qty <= 0) state.cart = state.cart.filter((r) => r !== row);
  else if (row) row.qty = qty;
  else state.cart.push({ ...item, menuId: menu.id, dishId: item.dish_id, qty });
  renderMenuStage();
}

async function checkout(menuBlock) {
  const menu = menuBlock.menu;
  if (menu.status !== 'ORDERING') {
    toast('当前菜单不可下单', 'warn');
    return;
  }
  if (!local.slot) {
    toast('请先选择取餐时段', 'warn');
    return;
  }
  if (!state.cart.length) {
    toast('购物车为空', 'warn');
    return;
  }
  const total = state.cart.reduce((s, i) => s + i.price * i.qty, 0);
  const ok = await confirmDialog({
    title: '确认订单',
    message: `取餐时间：${menu.serve_date} ${local.slot}\n菜品：${state.cart.map((i) => `${i.name}×${i.qty}`).join('、')}\n合计：${money(total)}\n\n下单后请在倒计时结束前完成支付。`,
    confirmText: '提交订单',
  });
  if (!ok) return;
  try {
    const data = await api.post(
      '/api/orders',
      {
        menu_id: menu.id,
        pickup_slot: local.slot,
        note: local.note,
        items: state.cart.map((i) => ({ dish_id: i.dishId, stall_id: i.stall_id, qty: i.qty })),
      },
      { idempotent: true },
    );
    clearCart();
    local.note = '';
    await loadMenus();
    await openPaymentModal(data.order, local.ctx, () => loadMenus());
  } catch (err) {
    toast(err.message, 'error');
    if (err.code === 42201 || err.code === 42203 || err.code === 42207) loadMenus();
  }
}

/* ================================================================== */
/* 支付 / 取餐码 / 评价                                                */
/* ================================================================== */
export function openPaymentModal(order, ctx, onDone) {
  const channels = [
    ['CAMPUS_CARD', '校园卡余额', '校园卡支付'],
    ['WECHAT', '微信支付', '渠道支付'],
    ['ALIPAY', '支付宝', '渠道支付'],
  ];
  const modal = openModal({
    title: '订单支付',
    body: `
      <div class="verify-result ok mt-0 mb-16">
        <h4>${icon('checkCircle')}订单已创建</h4>
        <div class="small">${esc(order.order_no)}</div>
        <div class="row mt-8"><span class="muted">应付金额</span><b class="price price-lg">${money(order.amount)}</b></div>
        <div class="tiny muted mt-8">取餐时段 ${esc(order.serve_date)} ${esc(order.pickup_slot)} · 请于 <b class="mono" id="pay-countdown">--:--</b> 内支付</div>
      </div>
      <div class="section-title mb-8">选择支付方式</div>
      <div class="stack stack-tight">
        ${channels
          .map(
            ([code, name, desc]) => `
          <button class="task-item w-full" data-channel="${code}">
            <span class="pay-glyph">${code === 'CAMPUS_CARD' ? '卡' : code === 'WECHAT' ? '微' : '支'}</span>
            <span class="flex-1 text-left"><b>${esc(name)}</b><br /><span class="tiny muted">${esc(desc)}</span></span>
            ${icon('chevronRight')}
          </button>`,
          )
          .join('')}
      </div>
      <p class="tiny muted mt-16">${state.environment.demo_mode ? '演示环境 · 模拟支付与校园卡，不会真实扣款。' : '付款后请回到订单页确认支付状态。'}</p>`,
    footer: `<button class="btn btn-ghost" data-act="later">稍后支付</button>`,
    onClose: () => {
      if (payTimer) {
        clearInterval(payTimer);
        payTimer = null;
      }
    },
  });

  startPayCountdown(order.expires_at);

  modal.root.querySelector('[data-act="later"]').addEventListener('click', () => {
    modal.close();
    if (onDone) onDone();
  });
  modal.root.querySelectorAll('[data-channel]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      modal.root.querySelectorAll('[data-channel]').forEach((b) => {
        b.disabled = true;
      });
      setBusy(btn, true, '支付中…');
      try {
        const pay = await api.post(
          `/api/orders/${order.id}/pay`,
          { channel: btn.dataset.channel },
          { idempotent: true },
        );
        if (!pay.mock_callback) {
          modal.close();
          if (pay.checkout_url) location.assign(pay.checkout_url);
          else toast('支付单待确认，请在我的订单中查看状态', 'info');
          return;
        }
        await api.post('/api/payments/callback', pay.mock_callback);
        const detail = (await api.get(`/api/orders/${order.id}`)).order;
        if (!detail.pickup_code) throw new Error('尚未确认到账');
        saveTicket(detail);
        showPickupSuccess(modal, detail, onDone);
        toast('支付成功，取餐码已生成', 'success');
      } catch (err) {
        toast(err.message, 'error');
        modal.root.querySelectorAll('[data-channel]').forEach((b) => {
          b.disabled = false;
        });
        setBusy(btn, false);
      }
    });
  });
}

function startPayCountdown(expiresAt) {
  const el = document.getElementById('pay-countdown');
  if (!el) return;
  const deadline = Date.parse(expiresAt);
  const tick = () => {
    const left = Math.max(0, deadline - Date.now());
    const m = String(Math.floor(left / 60000)).padStart(2, '0');
    const s = String(Math.floor((left % 60000) / 1000)).padStart(2, '0');
    el.textContent = `${m}:${s}`;
    if (left <= 0 && payTimer) {
      clearInterval(payTimer);
      payTimer = null;
      toast('支付超时，订单已自动关闭', 'warn');
    }
  };
  tick();
  payTimer = setInterval(tick, 1000);
}

function showPickupSuccess(modal, order, onDone) {
  if (payTimer) {
    clearInterval(payTimer);
    payTimer = null;
  }
  modal.body.innerHTML = `
    <div class="text-center">
      <div class="badge badge-green badge-lg">支付成功 · ${esc(order.status_label)}</div>
      <p class="muted small mt-12">请按取餐时段到档口出示取餐码</p>
      <div class="pickup-code mt-16">${esc(order.pickup_code)}</div>
      <div class="row mt-16 justify-center">
        ${order.pickup_qr ? `<div class="qr-box"><img src="${order.pickup_qr}" alt="取餐二维码" /><div class="tiny muted text-center">扫码核销</div></div>` : ''}
      </div>
      <div class="small mt-16">
        <div><b>取餐时段：</b>${esc(order.serve_date)} ${esc(order.pickup_slot)}</div>
        <div><b>取餐窗口：</b>${esc((order.pickup_windows || []).join('、') || '见档口指引')}</div>
        <div class="muted mt-8">${esc(order.notice || '')}</div>
      </div>
    </div>`;
  modal.root.querySelector('.modal-foot').innerHTML = `
    <button class="btn btn-ghost" data-act="orders">查看我的订单</button>
    <button class="btn" data-act="done">继续点餐</button>`;
  modal.root.querySelector('[data-act="done"]').addEventListener('click', () => {
    modal.close();
    if (onDone) onDone();
  });
  modal.root.querySelector('[data-act="orders"]').addEventListener('click', () => {
    modal.close();
    if (onDone) onDone();
    location.hash = '#/orders';
  });
}

async function openPickup(orderId) {
  try {
    const detail = (await api.get(`/api/orders/${orderId}`)).order;
    saveTicket(detail);
    const modal = openModal({
      title: '取餐凭证',
      body: `
        <div class="text-center">
          <div class="pickup-code">${esc(detail.pickup_code || '—')}</div>
          ${detail.pickup_qr ? `<div class="qr-box mt-16 mx-auto"><img src="${detail.pickup_qr}" alt="取餐二维码" /></div>` : ''}
          <div class="small mt-16"><b>${esc(detail.serve_date)} ${esc(detail.pickup_slot)}</b> · ${esc((detail.pickup_windows || []).join('、'))}</div>
          <div class="muted small mt-8">${esc(detail.notice || '')}</div>
          ${detail.pickup_verified_at ? `<div class="badge badge-green mt-12">已于 ${esc(fmtDateTime(detail.pickup_verified_at))} 核销</div>` : ''}
        </div>`,
      footer: '<button class="btn btn-ghost" data-act="close">关闭</button>',
    });
    modal.root.querySelector('[data-act="close"]').addEventListener('click', modal.close);
  } catch (err) {
    toast(err.message, 'error');
  }
}

async function openReview(orderId, dishId = null) {
  try {
    const detail = (await api.get(`/api/orders/${orderId}`)).order;
    saveTicket(detail);
    if (detail.status !== 'COMPLETED') {
      toast('取餐完成后才可评价', 'warn');
      return;
    }
    const items = detail.items;
    const dims = ['口味', '分量', '温度', '性价比'];
    const modal = openModal({
      title: '评价菜品',
      body: `
        <div class="field">
          <label for="review-dish">选择菜品</label>
          <select class="select" id="review-dish">
            ${items.map((i) => `<option value="${i.dish_id}" ${i.dish_id === dishId ? 'selected' : ''}>${esc(i.dish_name)}</option>`).join('')}
          </select>
        </div>
        <div class="score-dims">
          ${dims
            .map(
              (d) => `<div class="score-dim"><span>${esc(d)}</span>
            <span class="rate" data-dim="${esc(d)}" role="radiogroup" aria-label="${esc(d)}评分">
              ${[1, 2, 3, 4, 5].map((v) => `<button type="button" data-v="${v}" class="${v <= 5 ? 'on' : ''}" aria-label="${v} 分">${icon('star')}</button>`).join('')}
            </span></div>`,
            )
            .join('')}
        </div>
        <div class="field mt-16">
          <label for="review-content">留言（选填，敏感词需审核后展示）</label>
          <textarea class="textarea" id="review-content" maxlength="500" placeholder="说说这道菜怎么样…"></textarea>
        </div>`,
      footer: `<button class="btn btn-ghost" data-act="cancel">取消</button><button class="btn" id="review-submit">提交评价</button>`,
    });
    modal.root.querySelectorAll('.rate').forEach((rate) => {
      const paint = (v) =>
        rate.querySelectorAll('button').forEach((b) => b.classList.toggle('on', Number(b.dataset.v) <= v));
      rate.addEventListener('click', (e) => {
        const btn = e.target.closest('button[data-v]');
        if (!btn) return;
        rate.dataset.value = btn.dataset.v;
        paint(Number(btn.dataset.v));
      });
      rate.addEventListener('mouseover', (e) => {
        const btn = e.target.closest('button[data-v]');
        if (btn) paint(Number(btn.dataset.v));
      });
      rate.addEventListener('mouseleave', () => paint(Number(rate.dataset.value || 5)));
    });
    modal.root.querySelector('[data-act="cancel"]').addEventListener('click', modal.close);
    modal.root.querySelector('#review-submit').addEventListener('click', async (e) => {
      const score = {};
      modal.root.querySelectorAll('.rate').forEach((r) => {
        score[r.dataset.dim] = Number(r.dataset.value || 5);
      });
      setBusy(e.target, true, '提交中…');
      try {
        const res = await api.post('/api/reviews', {
          order_id: orderId,
          dish_id: Number(modal.root.querySelector('#review-dish').value),
          score,
          content: modal.root.querySelector('#review-content').value,
        });
        toast(
          res.review.status === 'APPROVED' ? '评价已发布' : '评价含敏感词，待管理员审核后展示',
          'success',
        );
        modal.close();
        if (local.root && local.ctx) renderOrders(local.root, local.ctx);
      } catch (err) {
        toast(err.message, 'error');
        setBusy(e.target, false);
      }
    });
  } catch (err) {
    toast(err.message, 'error');
  }
}

/* ================================================================== */
/* 我的订单                                                            */
/* ================================================================== */
export async function renderOrders(root, ctx) {
  local.root = root;
  local.ctx = ctx;
  root.innerHTML = `
    <div class="page-head">
      <div><h1>我的订单</h1><div class="desc">支付后生成八位取餐码；截单前可取消或部分退款，已核销订单原则不退款。</div></div>
      <div class="page-actions"><button class="btn btn-ghost" id="orders-refresh">${icon('refresh')}刷新</button></div>
    </div>
    <div class="tabs mb-16" id="order-tabs">
      ${[
        ['ALL', '全部'],
        ['UNPAID', '待支付'],
        ['ACTIVE', '进行中'],
        ['COMPLETED', '已完成'],
        ['ENDED', '已结束'],
      ]
        .map(
          ([k, l]) =>
            `<button class="tab ${ordersFilter === k ? 'active' : ''}" data-filter="${k}">${l}</button>`,
        )
        .join('')}
    </div>
    <div id="orders-list"><div class="skeleton" style="height:128px"></div></div>`;
  document.getElementById('orders-refresh').addEventListener('click', () => loadOrders());
  document.getElementById('order-tabs').addEventListener('click', (e) => {
    const t = e.target.closest('[data-filter]');
    if (!t) return;
    ordersFilter = t.dataset.filter;
    ordersPage = 1;
    document.querySelectorAll('#order-tabs .tab').forEach((x) => x.classList.toggle('active', x === t));
    loadOrders();
  });
  await loadOrders();
}

function filterOrders(list) {
  if (ordersFilter === 'ALL') return list;
  if (ordersFilter === 'UNPAID') return list.filter((o) => o.status === 'UNPAID');
  if (ordersFilter === 'ACTIVE') return list.filter((o) => ['PAID', 'PREPARING', 'READY'].includes(o.status));
  if (ordersFilter === 'COMPLETED') return list.filter((o) => o.status === 'COMPLETED');
  return list.filter((o) => ['REFUNDED', 'CLOSED', 'NO_SHOW'].includes(o.status));
}

async function loadOrders() {
  const box = document.getElementById('orders-list');
  if (!box) return;
  try {
    const data = await api.get('/api/orders', { page: 1, size: 100 });
    data.list.forEach(saveTicket);
    const list = filterOrders(data.list || []);
    if (!list.length) {
      box.innerHTML = `<div class="card">${emptyState('还没有相关订单', '去「今日点餐」看看今天有什么好吃的。', '单')}</div>`;
      return;
    }
    box.innerHTML = list.map(orderCard).join('');
    bindOrderActions();
  } catch (err) {
    if (err.network && offlineView(box)) return;
    box.innerHTML = emptyState('订单加载失败', err.message, '!');
  }
}

function orderCard(o) {
  const canCancel = ['UNPAID', 'PAID', 'PREPARING', 'READY'].includes(o.status);
  const showCode = o.pickup_code && ['PAID', 'PREPARING', 'READY', 'COMPLETED'].includes(o.status);
  const active = ['PAID', 'PREPARING', 'READY'].includes(o.status);
  return `<article class="order-card" data-order="${o.id}">
    <div class="order-card-head">
      ${statusBadge(o.status, o.status_label)}
      <span class="small">${esc(o.serve_date)} ${esc(o.pickup_slot)} · ${esc(o.meal_label)}</span>
      <span class="no">${esc(o.order_no)}</span>
      <span class="spacer"></span>
      <b>${money(o.amount)}</b>
    </div>
    <div class="order-card-body">
      <div>
        <div class="order-items-line">${o.items.map((i) => `<span>${esc(i.dish_name)} × ${i.qty}</span>`).join('')}</div>
        ${orderSteps(o.status)}
        <div class="order-sub">取餐窗口 ${esc(o.pickup_windows?.join('、') || '见档口指引')} ${o.note ? `· 备注：${esc(o.note)}` : ''} · 下单 ${esc(fmtDateTime(o.created_at))}</div>
        ${o.notice ? `<div class="small mt-8 ${o.status === 'READY' ? '' : 'muted'}">${esc(o.notice)}</div>` : ''}
        ${showCode ? `<div class="pickup-inline"><span class="lbl">取餐码</span><span class="code">${esc(o.pickup_code)}</span></div>` : ''}
      </div>
      <div class="order-actions">
        ${o.status === 'UNPAID' ? `<button class="btn btn-sm" data-act="pay" data-id="${o.id}">去支付</button>` : ''}
        ${showCode ? `<button class="btn ${active ? '' : 'btn-ghost'} btn-sm" data-act="code" data-id="${o.id}">取餐码</button>` : ''}
        ${o.status === 'COMPLETED' ? `<button class="btn btn-ghost btn-sm" data-act="review" data-id="${o.id}">评价</button>` : ''}
        ${canCancel ? `<button class="btn btn-ghost btn-sm" data-act="cancel" data-id="${o.id}">${o.status === 'UNPAID' ? '取消' : '退款'}</button>` : ''}
      </div>
    </div>
  </article>`;
}

function bindOrderActions() {
  const box = document.getElementById('orders-list');
  if (!box || box.dataset.bound) return;
  box.dataset.bound = '1';
  box.addEventListener('click', async (e) => {
    const btn = e.target.closest('[data-act]');
    if (!btn) return;
    const id = Number(btn.dataset.id);
    const act = btn.dataset.act;
    if (act === 'code') return openPickup(id);
    if (act === 'review') return openReview(id);
    if (act === 'pay') {
      try {
        const detail = (await api.get(`/api/orders/${id}`)).order;
        openPaymentModal(detail, local.ctx, () => loadOrders());
      } catch (err) {
        toast(err.message, 'error');
      }
      return;
    }
    if (act === 'cancel') {
      const ok = await confirmDialog({
        title: '取消订单',
        message: '未支付订单将直接关闭；已支付订单将按原支付渠道退款，份数立即释放。是否继续？',
        confirmText: '确认取消',
        danger: true,
      });
      if (!ok) return;
      setBusy(btn, true, '处理中…');
      try {
        const res = await api.post(`/api/orders/${id}/cancel`, {}, { idempotent: true });
        saveTicket({ id });
        toast(res.refund_amount > 0 ? `已退款 ${money(res.refund_amount)}` : '订单已关闭', 'success');
        loadOrders();
      } catch (err) {
        toast(err.message, 'error');
        setBusy(btn, false);
      }
    }
  });
}
