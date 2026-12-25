import { api } from '../api.js';
import { state, clearCart } from '../state.js';
import {
  icon,
  esc, money, num, fmtDateTime, mealLabel, byMeal, statusBadge, toast, openModal,
  confirmDialog, setBusy, emptyState, catClass, catGlyph, orderSteps, stepper,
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
  root.innerHTML = `
    <div class="page-head">
      <div>
        <h1>今天，想吃点什么？</h1>
        <div class="desc">先选食堂与取餐时段，再把想吃的加入购物车。下单后可随时查看取餐码，到点即取。</div>
      </div>
      <div class="page-actions">
        <select class="select min-w-200" id="canteen-select">
          ${(ctx.state.canteens || []).map((c) => `<option value="${c.id}" ${c.id === local.canteenId ? 'selected' : ''}>${esc(c.name)}</option>`).join('')}
        </select>
        <button class="btn btn-ghost" id="refresh-menu">${icon('refresh')}刷新菜单</button>
      </div>
    </div>
    <div id="diner-stage"></div>
    <div class="cart-backdrop" id="cart-backdrop"></div>
    <div class="cartbar" id="cartbar"></div>`;

  document.getElementById('refresh-menu').addEventListener('click', () => loadMenus(true));
  document.getElementById('canteen-select')?.addEventListener('change', async (e) => {
    const newId = Number(e.target.value);
    if (state.cart.length) {
      const ok = await confirmDialog({
        title: '切换食堂', message: '切换食堂会清空当前购物车，是否继续？', confirmText: '切换',
      });
      if (!ok) { e.target.value = String(local.canteenId); return; }
      clearCart();
    }
    local.canteenId = newId;
    ctx.state.canteenId = newId;
    localStorage.setItem('sc_canteen', String(newId));
    local.meal = null;
    local.slot = '';
    loadMenus(true);
  });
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
      const item = block.stalls.flatMap((s) => s.items).find((i) => i.dish_id === Number(detail.dataset.dish));
      if (item) openDishDetail(item);
      return;
    }
    const btn = e.target.closest('[data-cart-act]');
    if (!btn) return;
    const item = block.stalls.flatMap((s) => s.items).find((i) => i.dish_id === Number(btn.dataset.dish));
    if (!item || block.menu.status !== 'ORDERING') return;
    addToCart(block.menu, item, btn.dataset.cartAct === 'plus' ? 1 : -1);
  });
}

async function loadMenus(showToast = false) {
  const stage = document.getElementById('diner-stage');
  if (!stage) return;
  stage.innerHTML = `<div class="grid grid-3">${'<div class="skeleton" style="height:160px"></div>'.repeat(3)}</div>`;
  try {
    const params = { canteen_id: local.canteenId };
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
  const stage = document.getElementById('diner-stage');
  if (!stage) return;
  if (!local.menus.length) {
    stage.innerHTML = `<div class="card">${emptyState('今天还没有可预订的菜单', '菜单由食堂管理员编排发布后才会出现在这里。', '空')}</div>`;
    renderCartBar(null);
    return;
  }
  const block = currentBlock();
  if (!block) return;
  if (!local.slot || !block.slots.some((s) => s.value === local.slot)) {
    local.slot = block.slots.find((s) => s.enabled)?.value || block.slots[0]?.value || '';
  }
  const menu = block.menu;
  const closed = menu.status !== 'ORDERING';
  const items = block.stalls.flatMap((s) => s.items);
  const cartQty = (dishId) => state.cart.filter((i) => i.menuId === menu.id && i.dishId === dishId).reduce((s, i) => s + i.qty, 0);

  stage.innerHTML = `
    <div class="diner-layout">
      <aside class="cat-rail" id="cat-rail">
        <div class="cat-rail-title">档口</div>
        <div class="cat-rail-list">
          ${block.stalls.map((stall, i) => `
            <button class="cat-rail-item ${i === 0 ? 'active' : ''}" data-stall-target="stall-${stall.id}">
              ${icon('store')}<span>${esc(stall.name)}</span><span class="n">${stall.items.length}</span>
            </button>`).join('')}
        </div>
      </aside>
      <div class="diner-main">
        <div class="tabs meal-tabs" id="meal-tabs">
          ${local.menus.map((m) => `<button class="tab ${m.menu.meal_type === menu.meal_type ? 'active' : ''}" data-meal="${esc(m.menu.meal_type)}">${esc(mealLabel(m.menu.meal_type))}</button>`).join('')}
        </div>
        <div class="menu-hero">
          <div>
            <h2>${esc(menu.status_label)} · ${esc(mealLabel(menu.meal_type))}</h2>
            <p>${esc(menu.serve_date)} · 预计等待 ${block.stalls[0]?.items?.[0]?.estimated_wait_minutes ?? 0} 分钟 · ${block.stalls.length} 个档口 ${items.length} 道菜</p>
          </div>
          <div class="cutoff">
            ${closed ? '当前状态' : '截单时间'}
            <b>${closed ? esc(menu.status_label) : esc(String(menu.cutoff_at).slice(11, 16))}</b>
            ${closed ? '' : `<span>距截单 ${countdown(menu.cutoff_at)}</span>`}
          </div>
        </div>
        ${closed ? `<div class="verify-result fail mb-16"><h4>${icon('info')}当前菜单${esc(menu.status_label)}</h4><div>截单后仍可查看菜单，但不能继续下单。请选择其他餐次或等待管理员发布新菜单。</div></div>` : ''}
        <div class="slot-section">
          <div class="label">① 选择取餐时段 <span class="tiny muted">（每个时段容量有限，余量实时更新）</span></div>
          <div class="chipbar" id="slot-bar">
            ${block.slots.map((s) => `<button class="slot-chip ${s.value === local.slot ? 'active' : ''} ${s.enabled && s.remaining <= 10 ? 'low' : ''} ${s.remaining <= 0 ? 'full' : ''}" data-slot="${esc(s.value)}" ${s.enabled ? '' : 'disabled'}>
              <b>${esc(s.value)}</b>
              <span>${s.enabled ? `余 ${s.remaining} 位` : (s.remaining <= 0 ? '已满' : '不可选')}</span>
            </button>`).join('')}
          </div>
        </div>
        ${block.stalls.map((stall) => `
          <div class="stall-head" id="stall-${stall.id}">
            <span class="dot"></span>
            <h3>${esc(stall.name)}</h3>
            <span class="meta">出餐能力 ${stall.capacity_per_hour} 份/小时 · ${stall.items.length} 道菜</span>
          </div>
          <div class="dish-grid">
            ${stall.items.map((item) => dishCard(item, cartQty(item.dish_id))).join('')}
          </div>
        `).join('')}
      </div>
      <aside class="cart-panel card" id="cart-panel">${cartPanel(menu)}</aside>
    </div>`;

  document.getElementById('meal-tabs').addEventListener('click', async (e) => {
    const tab = e.target.closest('[data-meal]');
    if (!tab || tab.dataset.meal === local.meal) return;
    if (state.cart.length) {
      const ok = await confirmDialog({
        title: '切换餐次', message: '切换餐次会清空当前购物车，是否继续？', confirmText: '切换',
      });
      if (!ok) return;
      clearCart();
    }
    local.meal = tab.dataset.meal;
    local.slot = '';
    loadMenus();
  });
  document.getElementById('slot-bar').addEventListener('click', (e) => {
    const chip = e.target.closest('[data-slot]');
    if (!chip || chip.disabled) return;
    local.slot = chip.dataset.slot;
    loadMenus();
  });
  bindRail();
  bindCartPanel(block);
  renderCartBar(menu);
}

function bindRail() {
  const rail = document.getElementById('cat-rail');
  if (!rail) return;
  rail.querySelectorAll('[data-stall-target]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const target = document.getElementById(btn.dataset.stallTarget);
      if (target) target.scrollIntoView({ behavior: 'smooth', block: 'start' });
    });
  });
  if (railObserver) railObserver.disconnect();
  const heads = [...document.querySelectorAll('.stall-head')];
  if (!heads.length) return;
  railObserver = new IntersectionObserver((entries) => {
    const visible = entries.filter((x) => x.isIntersecting)
      .sort((a, b) => a.boundingClientRect.top - b.boundingClientRect.top)[0];
    if (!visible) return;
    rail.querySelectorAll('[data-stall-target]').forEach((b) => {
      b.classList.toggle('active', b.dataset.stallTarget === visible.target.id);
    });
  }, { rootMargin: '-96px 0px -60% 0px', threshold: 0 });
  heads.forEach((h) => railObserver.observe(h));
}

function countdown(iso) {
  const target = new Date(iso);
  const diff = target - new Date();
  if (diff <= 0) return '已结束';
  const h = Math.floor(diff / 3600000);
  const m = Math.floor((diff % 3600000) / 60000);
  return h > 0 ? `${h} 小时 ${m} 分` : `${m} 分钟`;
}

function dishCard(item, qty) {
  const soldout = item.status !== 'SELLING' || item.remaining <= 0;
  const allergens = item.nutrition?.allergens || [];
  const ordered = Number(item.sold_qty || 0) + Number(item.reserved_qty || 0);
  const low = !soldout && item.remaining <= 5;
  const meta2 = [
    item.estimated_wait_minutes > 0 ? `约 ${item.estimated_wait_minutes} 分钟` : '',
    item.nutrition ? `${Math.round(item.nutrition.calories)} kcal` : '',
  ].filter(Boolean).join(' · ');
  return `<article class="dish-card ${soldout ? 'soldout' : ''}" data-dish-card="${item.dish_id}">
    <div class="dish-thumb ${catClass(item.category)}">
      ${item.image_url ? `<img class="cover" src="${esc(item.image_url)}" alt="${esc(item.name)}" />` : catGlyph(item.category)}
      ${soldout ? '<span class="corner">已售罄</span>' : ''}
      ${allergens.length ? '<span class="allergen-flag">含过敏原</span>' : ''}
    </div>
    <div class="dish-body">
      <h4><button class="btn-link inherit" data-act="dish-detail" data-dish="${item.dish_id}">${esc(item.name)}</button></h4>
      <div class="dish-tags">${(item.taste_tags || []).slice(0, 3).map((t) => `<span class="tag">${esc(t)}</span>`).join('')}</div>
      <div class="dish-meta">
        <div class="dm-line">
          ${ordered > 0 ? `<span class="hot">已订 ${num(ordered)} 份</span>` : ''}
          <span class="${low ? 'low' : ''}">${soldout ? '本餐次已售罄' : `剩 ${num(item.remaining)} 份`}</span>
        </div>
        ${meta2 ? `<div class="dm-line muted">${meta2}</div>` : ''}
      </div>
      <div class="dish-foot">
        <div class="price"><small>¥</small>${Number(item.price).toFixed(2)}</div>
        ${soldout ? '<span class="badge badge-gray">不可选</span>' : stepper(item.dish_id, qty, { max: Math.min(3, item.remaining) })}
      </div>
    </div>
  </article>`;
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
      ${n ? `
        <div class="nutrition-preview">
          <div class="nutrition-cell"><b>${Math.round(n.calories)}</b><span>千卡</span></div>
          <div class="nutrition-cell"><b>${n.protein}g</b><span>蛋白质</span></div>
          <div class="nutrition-cell"><b>${n.fat}g</b><span>脂肪</span></div>
          <div class="nutrition-cell"><b>${n.carb}g</b><span>碳水</span></div>
          <div class="nutrition-cell"><b>${Math.round(n.sodium)}mg</b><span>钠</span></div>
        </div>
        <div class="mt-12 small"><b>过敏原：</b>${n.allergens?.length ? n.allergens.map((a) => `<span class="badge badge-red">${esc(a)}</span>`).join(' ') : '<span class="muted">未标注常见过敏原</span>'}</div>
      ` : '<p class="muted small mt-8">营养师尚未维护该菜品配方。</p>'}
    `,
    footer: '<button class="btn btn-ghost" data-act="close">关闭</button>',
  });
  modal.root.querySelector('[data-act="close"]').addEventListener('click', modal.close);
}

function cartItems(menu) {
  return state.cart.filter((i) => i.menuId === menu.id);
}

function cartPanel(menu) {
  const items = cartItems(menu);
  const total = items.reduce((s, i) => s + i.price * i.qty, 0);
  const count = items.reduce((s, i) => s + i.qty, 0);
  const canOrder = menu.status === 'ORDERING';
  return `
    <div class="card-head">
      <h3>② 已选菜品</h3>
      <span class="badge badge-gray">${count} 份</span>
      <span class="spacer"></span>
      ${items.length ? '<button class="btn-link danger" id="cart-clear">清空</button>' : ''}
      <button class="btn-icon mobile-only" id="cart-close" aria-label="收起购物车">${icon('close')}</button>
    </div>
    <div class="card-body">
      <div class="cart-items">
        ${items.length ? items.map((i) => `
          <div class="cart-item">
            <div class="ci-name">${esc(i.name)}<small>${esc(i.stallName)} · ${money(i.price)}</small></div>
            ${stepper(i.dishId, i.qty, { max: Math.min(3, i.remaining) })}
          </div>`).join('') : '<div class="cart-empty">还没有选菜<br /><span class="tiny">从菜单里挑几样吧</span></div>'}
      </div>
      <div class="cart-total"><span>合计</span><b>${money(total)}</b></div>
      <div class="field cart-note">
        <label for="order-note">口味备注（选填）</label>
        <textarea class="textarea" id="order-note" maxlength="128" placeholder="例如：少辣、不要香菜">${esc(local.note)}</textarea>
      </div>
      ${items.length ? `<button class="btn btn-lg btn-block" id="checkout-btn" ${canOrder ? '' : 'disabled'}>去结算 · ${money(total)}</button>` : `<button class="btn btn-lg btn-block" disabled>请先选择菜品</button>`}
      <p class="tiny muted mt-12">③ 下单后 15 分钟内完成支付；未支付订单自动关闭并释放份数。截单后不可退改。</p>
    </div>`;
}

function renderCartBar(menu) {
  const bar = document.getElementById('cartbar');
  if (!bar) return;
  if (!menu) { bar.innerHTML = ''; return; }
  const items = cartItems(menu);
  const total = items.reduce((s, i) => s + i.price * i.qty, 0);
  const count = items.reduce((s, i) => s + i.qty, 0);
  const canOrder = menu.status === 'ORDERING';
  bar.innerHTML = `
    <button class="cb-badge" id="cart-open" aria-label="查看购物车">${icon('cart')}${count ? `<span class="cb-count">${count}</span>` : ''}</button>
    <div class="cb-info">
      <div class="cb-amt"><small>¥</small>${total.toFixed(2)}</div>
      <div class="cb-sub">${count ? `${count} 份 · ${esc(mealLabel(menu.meal_type))} ${esc(local.slot)}` : '还没有选菜'}</div>
    </div>
    <button class="btn" id="cart-checkout" ${canOrder && count ? '' : 'disabled'}>去结算</button>`;
  document.getElementById('cart-open')?.addEventListener('click', () => toggleCartSheet(true));
  document.getElementById('cart-checkout')?.addEventListener('click', () => {
    const block = currentBlock();
    if (block) checkout(block);
  });
}

function toggleCartSheet(open) {
  const panel = document.getElementById('cart-panel');
  const backdrop = document.getElementById('cart-backdrop');
  if (!panel || !backdrop) return;
  panel.classList.toggle('open', open);
  backdrop.classList.toggle('open', open);
}

function bindCartPanel(block) {
  const note = document.getElementById('order-note');
  if (note) note.addEventListener('input', () => { local.note = note.value; });
  const btn = document.getElementById('checkout-btn');
  if (btn) btn.addEventListener('click', () => checkout(block));
  const panel = document.getElementById('cart-panel');
  if (panel) {
    panel.addEventListener('click', (e) => {
      if (e.target.closest('#cart-close')) { toggleCartSheet(false); return; }
      if (e.target.closest('#cart-clear')) { clearCart(); syncCart(block); return; }
      const act = e.target.closest('[data-cart-act]');
      if (!act) return;
      const item = findItem(block.menu.id, Number(act.dataset.dish));
      if (item) addToCart(block.menu, item, act.dataset.cartAct === 'plus' ? 1 : -1);
    });
  }
  const backdrop = document.getElementById('cart-backdrop');
  if (backdrop && !backdrop.dataset.bound) {
    backdrop.dataset.bound = '1';
    backdrop.addEventListener('click', () => toggleCartSheet(false));
  }
}

function findItem(menuId, dishId) {
  const block = local.menus.find((m) => m.menu.id === menuId);
  return block?.stalls.flatMap((s) => s.items).find((i) => i.dish_id === dishId) || null;
}

function addToCart(menu, item, delta) {
  if (!menu || menu.status !== 'ORDERING') return;
  if (state.cart.length && state.cartMenuId && state.cartMenuId !== menu.id) {
    toast('购物车属于另一个菜单，请先结算或切换餐次', 'warn');
    return;
  }
  state.cartMenuId = menu.id;
  const existing = state.cart.find((i) => i.dishId === item.dish_id);
  const current = existing?.qty || 0;
  const next = current + delta;
  if (next <= 0) {
    state.cart = state.cart.filter((i) => i.dishId !== item.dish_id);
    syncCart(currentBlock(), item.dish_id);
    return;
  }
  if (next > 3) { toast('单菜品限购 3 份，避免囤单', 'warn'); return; }
  if (next > item.remaining) { toast('已超过该菜品剩余份数', 'warn'); return; }
  if (existing) existing.qty = next;
  else state.cart.push({
    menuId: menu.id, dishId: item.dish_id, name: item.name, price: item.price,
    qty: 1, stallName: item.stall_name, remaining: item.remaining,
  });
  syncCart(currentBlock(), item.dish_id);
}

/* 局部刷新：只更新购物车、结算条与受影响的一张菜品卡，避免整页重绘导致滚动跳动 */
function syncCart(block, dishId = null) {
  if (!block) return;
  const panel = document.getElementById('cart-panel');
  if (panel) {
    panel.innerHTML = cartPanel(block.menu);
    const note = document.getElementById('order-note');
    if (note) note.addEventListener('input', () => { local.note = note.value; });
    document.getElementById('checkout-btn')?.addEventListener('click', () => checkout(block));
  }
  renderCartBar(block.menu);
  const ids = dishId === null
    ? block.stalls.flatMap((s) => s.items).map((i) => i.dish_id)
    : [dishId];
  ids.forEach((id) => {
    const item = findItem(block.menu.id, id);
    const card = document.querySelector(`[data-dish-card="${id}"]`);
    if (!item || !card) return;
    const qty = state.cart.filter((i) => i.menuId === block.menu.id && i.dishId === id).reduce((s, i) => s + i.qty, 0);
    const holder = document.createElement('div');
    holder.innerHTML = dishCard(item, qty);
    card.replaceWith(holder.firstElementChild);
    const qtyEl = card.querySelector('.qty span') || document.querySelector(`[data-dish-card="${id}"] .qty span`);
    if (qtyEl) {
      const box = qtyEl.closest('.qty');
      box.classList.add('bump');
      setTimeout(() => box.classList.remove('bump'), 260);
    }
  });
}

async function checkout(menuBlock) {
  const menu = menuBlock.menu;
  if (menu.status !== 'ORDERING') { toast('当前菜单不可下单', 'warn'); return; }
  if (!local.slot) { toast('请先选择取餐时段', 'warn'); return; }
  if (!state.cart.length) { toast('购物车为空', 'warn'); return; }
  const total = state.cart.reduce((s, i) => s + i.price * i.qty, 0);
  const ok = await confirmDialog({
    title: '确认订单',
    message: `取餐时间：${menu.serve_date} ${local.slot}\n菜品：${state.cart.map((i) => `${i.name}×${i.qty}`).join('、')}\n合计：${money(total)}\n\n下单后请在 15 分钟内完成支付。`,
    confirmText: '提交订单',
  });
  if (!ok) return;
  try {
    const data = await api.post('/api/orders', {
      menu_id: menu.id,
      pickup_slot: local.slot,
      note: local.note,
      items: state.cart.map((i) => ({ dish_id: i.dishId, qty: i.qty })),
    }, { idempotent: true });
    clearCart();
    local.note = '';
    toggleCartSheet(false);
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
    ['CAMPUS_CARD', '校园卡余额', '余额支付，退款原路退回'],
    ['WECHAT', '微信支付', '聚合支付渠道（演示）'],
    ['ALIPAY', '支付宝', '聚合支付渠道（演示）'],
  ];
  const modal = openModal({
    title: '订单支付',
    body: `
      <div class="verify-result ok mt-0 mb-16">
        <h4>${icon('checkCircle')}订单已创建</h4>
        <div class="small">${esc(order.order_no)}</div>
        <div class="row mt-8"><span class="muted">应付金额</span><b class="price price-lg">${money(order.amount)}</b></div>
        <div class="tiny muted mt-8">取餐时段 ${esc(order.serve_date)} ${esc(order.pickup_slot)} · 请于 <b class="mono" id="pay-countdown">15:00</b> 内支付</div>
      </div>
      <div class="section-title mb-8">选择支付方式</div>
      <div class="stack stack-tight">
        ${channels.map(([code, name, desc]) => `
          <button class="task-item w-full" data-channel="${code}">
            <span class="pay-glyph">${code === 'CAMPUS_CARD' ? '卡' : code === 'WECHAT' ? '微' : '支'}</span>
            <span class="flex-1 text-left"><b>${esc(name)}</b><br /><span class="tiny muted">${esc(desc)}</span></span>
            ${icon('chevronRight')}
          </button>`).join('')}
      </div>
      <p class="tiny muted mt-16">演示环境：支付成功后系统自动模拟渠道异步回调，完成订单状态变更并生成取餐码。</p>`,
    footer: `<button class="btn btn-ghost" data-act="later">稍后支付</button>`,
    onClose: () => { if (payTimer) { clearInterval(payTimer); payTimer = null; } },
  });

  startPayCountdown(order.created_at);

  modal.root.querySelector('[data-act="later"]').addEventListener('click', () => { modal.close(); if (onDone) onDone(); });
  modal.root.querySelectorAll('[data-channel]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      modal.root.querySelectorAll('[data-channel]').forEach((b) => { b.disabled = true; });
      setBusy(btn, true, '支付中…');
      try {
        const pay = await api.post(`/api/orders/${order.id}/pay`, { channel: btn.dataset.channel }, { idempotent: true });
        await api.post('/api/payments/callback', pay.mock_callback);
        const detail = (await api.get(`/api/orders/${order.id}`)).order;
        showPickupSuccess(modal, detail, onDone);
        toast('支付成功，取餐码已生成', 'success');
      } catch (err) {
        toast(err.message, 'error');
        modal.root.querySelectorAll('[data-channel]').forEach((b) => { b.disabled = false; });
        setBusy(btn, false);
      }
    });
  });
}

function startPayCountdown(createdAt) {
  const el = document.getElementById('pay-countdown');
  if (!el) return;
  const deadline = new Date(createdAt || Date.now()).getTime() + 15 * 60 * 1000;
  const tick = () => {
    const left = Math.max(0, deadline - Date.now());
    const m = String(Math.floor(left / 60000)).padStart(2, '0');
    const s = String(Math.floor((left % 60000) / 1000)).padStart(2, '0');
    el.textContent = `${m}:${s}`;
    if (left <= 0 && payTimer) { clearInterval(payTimer); payTimer = null; toast('支付超时，订单已自动关闭', 'warn'); }
  };
  tick();
  payTimer = setInterval(tick, 1000);
}

function showPickupSuccess(modal, order, onDone) {
  if (payTimer) { clearInterval(payTimer); payTimer = null; }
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
  modal.root.querySelector('[data-act="done"]').addEventListener('click', () => { modal.close(); if (onDone) onDone(); });
  modal.root.querySelector('[data-act="orders"]').addEventListener('click', () => {
    modal.close();
    if (onDone) onDone();
    location.hash = '#/orders';
  });
}

async function openPickup(orderId) {
  try {
    const detail = (await api.get(`/api/orders/${orderId}`)).order;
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
  } catch (err) { toast(err.message, 'error'); }
}

async function openReview(orderId, dishId = null) {
  try {
    const detail = (await api.get(`/api/orders/${orderId}`)).order;
    if (detail.status !== 'COMPLETED') { toast('取餐完成后才可评价', 'warn'); return; }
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
          ${dims.map((d) => `<div class="score-dim"><span>${esc(d)}</span>
            <span class="rate" data-dim="${esc(d)}" role="radiogroup" aria-label="${esc(d)}评分">
              ${[1, 2, 3, 4, 5].map((v) => `<button type="button" data-v="${v}" class="${v <= 5 ? 'on' : ''}" aria-label="${v} 分">${icon('star')}</button>`).join('')}
            </span></div>`).join('')}
        </div>
        <div class="field mt-16">
          <label for="review-content">留言（选填，敏感词需审核后展示）</label>
          <textarea class="textarea" id="review-content" maxlength="500" placeholder="说说这道菜怎么样…"></textarea>
        </div>`,
      footer: `<button class="btn btn-ghost" data-act="cancel">取消</button><button class="btn" id="review-submit">提交评价</button>`,
    });
    modal.root.querySelectorAll('.rate').forEach((rate) => {
      const paint = (v) => rate.querySelectorAll('button').forEach((b) => b.classList.toggle('on', Number(b.dataset.v) <= v));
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
      modal.root.querySelectorAll('.rate').forEach((r) => { score[r.dataset.dim] = Number(r.dataset.value || 5); });
      setBusy(e.target, true, '提交中…');
      try {
        const res = await api.post('/api/reviews', {
          order_id: orderId,
          dish_id: Number(modal.root.querySelector('#review-dish').value),
          score,
          content: modal.root.querySelector('#review-content').value,
        });
        toast(res.review.status === 'APPROVED' ? '评价已发布' : '评价含敏感词，待管理员审核后展示', 'success');
        modal.close();
        if (local.root && local.ctx) renderOrders(local.root, local.ctx);
      } catch (err) {
        toast(err.message, 'error');
        setBusy(e.target, false);
      }
    });
  } catch (err) { toast(err.message, 'error'); }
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
      ${[['ALL', '全部'], ['UNPAID', '待支付'], ['ACTIVE', '进行中'], ['COMPLETED', '已完成'], ['ENDED', '已结束']].map(([k, l]) => `<button class="tab ${ordersFilter === k ? 'active' : ''}" data-filter="${k}">${l}</button>`).join('')}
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
    const list = filterOrders(data.list || []);
    if (!list.length) {
      box.innerHTML = `<div class="card">${emptyState('还没有相关订单', '去「今日点餐」看看今天有什么好吃的。', '单')}</div>`;
      return;
    }
    box.innerHTML = list.map(orderCard).join('');
    bindOrderActions();
  } catch (err) {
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
      } catch (err) { toast(err.message, 'error'); }
      return;
    }
    if (act === 'cancel') {
      const ok = await confirmDialog({
        title: '取消订单',
        message: '未支付订单将直接关闭；已支付订单将按原支付渠道退款，份数立即释放。是否继续？',
        confirmText: '确认取消', danger: true,
      });
      if (!ok) return;
      setBusy(btn, true, '处理中…');
      try {
        const res = await api.post(`/api/orders/${id}/cancel`, {}, { idempotent: true });
        toast(res.refund_amount > 0 ? `已退款 ${money(res.refund_amount)}` : '订单已关闭', 'success');
        loadOrders();
      } catch (err) {
        toast(err.message, 'error');
        setBusy(btn, false);
      }
    }
  });
}
