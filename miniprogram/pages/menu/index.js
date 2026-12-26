const { api } = require('../../utils/api.js');
const store = require('../../utils/store.js');
const {
  money,
  mealLabel,
  mealRank,
  byMeal,
  countdown,
  catIcon,
  catClass,
  statusClass,
  todayISO,
} = require('../../utils/util.js');

function buildItem(menu, item) {
  const remaining = Number(item.remaining || 0);
  const soldout = item.status !== 'SELLING' || remaining <= 0;
  const nutrition = item.nutrition || null;
  return {
    dishId: item.id,
    name: item.name,
    priceText: money(item.price),
    image: item.image_url || '',
    thumb: catIcon(item.category),
    catCls: catClass(item.category),
    tags: (item.taste_tags || []).slice(0, 3),
    remaining,
    ordered: Number(item.sold_qty || 0) + Number(item.reserved_qty || 0),
    wait: item.estimated_wait_minutes || 0,
    kcal: nutrition ? Math.round(nutrition.calories) : 0,
    allergens: (nutrition && nutrition.allergens) || [],
    soldout,
    low: !soldout && remaining <= 5,
    qty: store.cartQty(item.id, menu.id),
    max: Math.min(menu.max_qty || 3, remaining),
  };
}

function buildBlock(block) {
  const menu = block.menu;
  const stalls = (block.stalls || []).map((s) => ({
    id: s.id,
    name: s.name,
    capacity: s.capacity_per_hour,
    count: (s.items || []).length,
    items: (s.items || []).map((item) => buildItem(menu, item)),
  }));
  const slots = (block.slots || []).map((s) => ({
    value: s.value,
    remaining: s.remaining,
    enabled: s.enabled,
    full: s.remaining <= 0,
    low: s.enabled && s.remaining <= 10 && s.remaining > 0,
    text: s.enabled ? `余 ${s.remaining} 位` : s.remaining <= 0 ? '已满' : '不可选',
  }));
  const dishCount = stalls.reduce((sum, s) => sum + s.count, 0);
  const firstItem = (block.stalls || [])[0] && block.stalls[0].items[0];
  return {
    menuId: menu.id,
    status: menu.status,
    statusLabel: menu.status_label,
    statusCls: statusClass(menu.status),
    mealLabel: mealLabel(menu.meal_type),
    closed: menu.status !== 'ORDERING',
    serveDate: menu.serve_date,
    cutoffTime: String(menu.cutoff_at || '').slice(11, 16),
    cutoffLeft: countdown(menu.cutoff_at),
    wait: firstItem ? firstItem.estimated_wait_minutes || 0 : 0,
    stallCount: stalls.length,
    dishCount,
    stalls,
    slots,
  };
}

Page({
  data: {
    canteenNames: [],
    canteenIdx: 0,
    canteenName: '',
    mealTabs: [],
    meal: '',
    slot: '',
    block: null,
    activeRail: 0,
    scrollTarget: '',
    loading: true,
    empty: false,
    error: '',
    cartItems: [],
    cartCount: 0,
    cartTotal: '0.00',
    sheetShow: false,
    note: '',
    activeOrder: null,
  },

  onLoad() {
    this.dishIndex = {};
    this.blocks = [];
    this.observer = null;
  },

  async onShow() {
    const tabBar = this.getTabBar();
    if (tabBar) tabBar.refresh('menu');
    const user = store.user();
    if (!user) {
      wx.reLaunch({ url: '/pages/login/index' });
      return;
    }
    if (!this.blocks.length || this.needReload) {
      this.needReload = false;
      await this.loadMenus();
    } else {
      this.refreshAllQty();
      this.syncCart();
    }
    this.loadActiveOrder();
  },

  onUnload() {
    if (this.observer) this.observer.disconnect();
  },

  /* ------------------------------ 数据 ------------------------------ */

  async loadMenus(showToast) {
    const canteens = store.canteens();
    const canteenId = store.canteenId();
    this.setData({
      loading: true,
      error: '',
      empty: false,
      canteenNames: canteens.map((c) => c.name),
      canteenIdx: Math.max(
        0,
        canteens.findIndex((c) => c.id === canteenId),
      ),
      canteenName: store.canteenName(),
    });
    try {
      let data = await api.get('/api/menus/today', { canteen_id: canteenId });
      let blocks = (data.menus || []).sort(byMeal);
      if (!blocks.length) {
        const next = await this.findNextBookable(canteenId);
        if (next) {
          data = await api.get('/api/menus/today', {
            canteen_id: canteenId,
            serve_date: next.serve_date,
            meal_type: next.meal_type,
          });
          blocks = (data.menus || []).sort(byMeal);
        }
      }
      this.blocks = blocks;
      const menuIds = this.blocks.map((b) => b.menu.id);
      if (store.cartMenuId() && !menuIds.includes(store.cartMenuId())) {
        store.clearCart();
      }
      let meal = this.data.meal;
      if (!meal || !this.blocks.some((b) => b.menu.meal_type === meal)) {
        const open = this.blocks.find((b) => b.menu.status === 'ORDERING');
        meal = (open || this.blocks[0] || { menu: {} }).menu.meal_type || '';
      }
      this.setData({
        meal,
        loading: false,
        empty: this.blocks.length === 0,
      });
      this.renderBlock();
      if (showToast) wx.showToast({ title: '菜单已刷新', icon: 'none' });
    } catch (err) {
      this.setData({ loading: false, error: err.message || '菜单加载失败' });
    }
  },

  /** 今天已截单时，退到最近一个仍可预订的餐次（预订次日是本系统的常态场景）。 */
  async findNextBookable(canteenId) {
    try {
      const data = await api.get('/api/menus', { canteen_id: canteenId });
      const list = (data.menus || []).filter((m) => m.status === 'ORDERING');
      if (!list.length) return null;
      list.sort((a, b) =>
        a.serve_date === b.serve_date
          ? mealRank(a.meal_type) - mealRank(b.meal_type)
          : a.serve_date.localeCompare(b.serve_date),
      );
      return list[0];
    } catch (err) {
      return null;
    }
  },

  renderBlock() {
    const meal = this.data.meal;
    const block = this.blocks.find((b) => b.menu.meal_type === meal) || this.blocks[0] || null;
    if (block) {
      const today = block.menu.serve_date === todayISO();
      wx.setNavigationBarTitle({
        title: today
          ? '今日点餐'
          : `预订 · ${String(block.menu.serve_date).slice(5)} ${mealLabel(block.menu.meal_type)}`,
      });
    }
    this.setData({
      mealTabs: this.blocks.map((b) => ({
        type: b.menu.meal_type,
        label: mealLabel(b.menu.meal_type),
        active: b.menu.meal_type === (block ? block.menu.meal_type : ''),
      })),
      block: block ? buildBlock(block) : null,
    });
    if (!block) return;
    const view = this.data.block;
    let slot = this.data.slot;
    if (!slot || !view.slots.some((s) => s.value === slot)) {
      const first = view.slots.find((s) => s.enabled) || view.slots[0];
      slot = first ? first.value : '';
      this.setData({ slot });
    }
    this.rebuildSlots();
    this.dishIndex = {};
    view.stalls.forEach((stall, si) => {
      stall.items.forEach((dish, di) => {
        this.dishIndex[dish.dishId] = { si, di };
      });
    });
    this.setData({ activeRail: view.stalls.length ? view.stalls[0].id : 0 });
    this.observeStalls();
    this.syncCart();
  },

  rebuildSlots() {
    const block = this.data.block;
    if (!block) return;
    const slots = block.slots.map((s) => ({ ...s, active: s.value === this.data.slot }));
    this.setData({ 'block.slots': slots });
  },

  observeStalls() {
    if (this.observer) this.observer.disconnect();
    if (!this.data.block || !this.data.block.stalls.length) return;
    this.observer = wx.createIntersectionObserver(this);
    this.observer.relativeTo('.main').observe('.stall-head', (res) => {
      if (res.intersectionRatio > 0 && res.dataset.stall) {
        const id = Number(res.dataset.stall);
        if (id !== this.data.activeRail) this.setData({ activeRail: id });
      }
    });
  },

  async loadActiveOrder() {
    try {
      const data = await api.get('/api/orders', { page: 1, size: 20 });
      const list = data.list || [];
      const hit =
        list.find((o) => ['PAID', 'PREPARING', 'READY'].includes(o.status)) ||
        list.find((o) => o.status === 'UNPAID') ||
        null;
      if (!hit) {
        this.setData({ activeOrder: null });
        return;
      }
      this.setData({
        activeOrder: {
          id: hit.id,
          status: hit.status,
          statusLabel: hit.status_label,
          statusCls: statusClass(hit.status),
          unpaid: hit.status === 'UNPAID',
          code: hit.pickup_code || '',
          slot: `${hit.serve_date} ${hit.pickup_slot}`,
          window: (hit.pickup_windows || []).join('、') || '见档口指引',
          notice: hit.notice || '',
        },
      });
    } catch (err) {
      this.setData({ activeOrder: null });
    }
  },

  /* ------------------------------ 购物车 ------------------------------ */

  syncCart() {
    const block = this.data.block;
    const menuId = block ? block.menuId : null;
    const items = store
      .cart()
      .filter((i) => i.menuId === menuId)
      .map((i) => ({ ...i, priceText: money(i.price) }));
    this.setData({
      cartItems: items,
      cartCount: store.cartCount(menuId),
      cartTotal: money(store.cartTotal(menuId)),
    });
  },

  changeDish(dishId, delta) {
    const block = this.blocks.find((b) => b.menu.id === this.data.block.menuId);
    if (!block) return;
    const item = block.stalls.flatMap((s) => s.items).find((i) => i.id === dishId);
    if (!item) return;
    const res = store.changeCart(block.menu, item, delta);
    if (!res.ok) {
      wx.showToast({ title: res.message, icon: 'none' });
      return;
    }
    const pos = this.dishIndex[dishId];
    if (pos) {
      this.setData({ [`block.stalls[${pos.si}].items[${pos.di}].qty`]: res.qty });
    }
    this.syncCart();
  },

  onPlus(e) {
    this.changeDish(Number(e.currentTarget.dataset.id), 1);
  },
  onMinus(e) {
    this.changeDish(Number(e.currentTarget.dataset.id), -1);
  },

  openSheet() {
    if (!this.data.cartCount) {
      wx.showToast({ title: '还没有选菜', icon: 'none' });
      return;
    }
    this.setData({ sheetShow: true });
  },
  closeSheet() {
    this.setData({ sheetShow: false });
  },

  onNote(e) {
    this.setData({ note: e.detail.value });
  },

  clearCart() {
    store.clearCart();
    this.refreshAllQty();
    this.syncCart();
  },

  refreshAllQty() {
    const view = this.data.block;
    if (!view) return;
    const stalls = view.stalls.map((stall) => ({
      ...stall,
      items: stall.items.map((dish) => ({ ...dish, qty: store.cartQty(dish.dishId, view.menuId) })),
    }));
    this.setData({ 'block.stalls': stalls });
  },

  /* ------------------------------ 交互 ------------------------------ */

  onRail(e) {
    const id = Number(e.currentTarget.dataset.id);
    this.setData({ activeRail: id, scrollTarget: `stall-${id}` });
  },

  async onMeal(e) {
    const type = e.currentTarget.dataset.type;
    if (type === this.data.meal) return;
    if (store.cartCount()) {
      const res = await wx.showModal({
        title: '切换餐次',
        content: '切换餐次会清空当前购物车，是否继续？',
        confirmText: '切换',
      });
      if (!res.confirm) return;
      store.clearCart();
    }
    this.setData({ meal: type, slot: '' });
    this.renderBlock();
  },

  onSlot(e) {
    const value = e.currentTarget.dataset.value;
    const slot = this.data.block.slots.find((s) => s.value === value);
    if (!slot || !slot.enabled) {
      wx.showToast({ title: slot && slot.full ? '该时段已满' : '该时段不可选', icon: 'none' });
      return;
    }
    this.setData({ slot: value });
    this.rebuildSlots();
    this.syncCart();
  },

  async onCanteen(e) {
    const idx = Number(e.detail.value);
    const target = store.canteens()[idx];
    if (!target || target.id === store.canteenId()) return;
    if (store.cartCount()) {
      const res = await wx.showModal({
        title: '切换食堂',
        content: '切换食堂会清空当前购物车，是否继续？',
        confirmText: '切换',
      });
      if (!res.confirm) return;
      store.clearCart();
    }
    store.setCanteenId(target.id);
    this.setData({ slot: '', meal: '' });
    this.loadMenus();
  },

  onDish(e) {
    const dishId = Number(e.currentTarget.dataset.id);
    const block = this.blocks.find((b) => b.menu.id === this.data.block.menuId);
    const item = block && block.stalls.flatMap((s) => s.items).find((i) => i.id === dishId);
    if (!item) return;
    getApp().globalData.dishDetail = { item, menu: block.menu, qty: store.cartQty(dishId, block.menu.id) };
    wx.navigateTo({ url: `/pages/dish/detail?id=${dishId}` });
  },

  goActiveOrder() {
    const order = this.data.activeOrder;
    if (!order) return;
    if (order.unpaid) wx.navigateTo({ url: `/pages/pay/index?id=${order.id}` });
    else wx.navigateTo({ url: `/pages/order/detail?id=${order.id}` });
  },

  async onCheckout() {
    const view = this.data.block;
    if (!view || view.closed) {
      wx.showToast({ title: '当前菜单不可下单', icon: 'none' });
      return;
    }
    if (!this.data.slot) {
      wx.showToast({ title: '请先选择取餐时段', icon: 'none' });
      return;
    }
    if (!this.data.cartCount) {
      wx.showToast({ title: '购物车为空', icon: 'none' });
      return;
    }
    const items = store.cart().filter((i) => i.menuId === view.menuId);
    const total = store.cartTotal(view.menuId);
    const res = await wx.showModal({
      title: '确认订单',
      content: `取餐时间：${view.serveDate} ${this.data.slot}\n菜品：${items.map((i) => `${i.name}×${i.qty}`).join('、')}\n合计：¥${money(total)}\n\n下单后请在倒计时结束前完成支付。`,
      confirmText: '提交订单',
    });
    if (!res.confirm) return;
    wx.showLoading({ title: '提交中…', mask: true });
    try {
      const data = await api.post(
        '/api/orders',
        {
          menu_id: view.menuId,
          pickup_slot: this.data.slot,
          note: this.data.note,
          items: items.map((i) => ({ dish_id: i.productId, stall_id: i.stallId, qty: i.qty })),
        },
        { idempotent: true },
      );
      store.clearCart();
      this.setData({ sheetShow: false, note: '' });
      this.needReload = true;
      wx.hideLoading();
      wx.navigateTo({ url: `/pages/pay/index?id=${data.order.id}` });
    } catch (err) {
      wx.hideLoading();
      wx.showToast({ title: err.message || '下单失败', icon: 'none' });
      if ([42201, 42203, 42207].includes(err.code)) this.loadMenus();
    }
  },

  noop() {},

  reload() {
    this.loadMenus();
  },
});
