const { api } = require('../../utils/api.js');
const store = require('../../utils/store.js');
const { num, mealLabel, todayISO, fmtDateTime, statusClass } = require('../../utils/util.js');

const STATUS_RANK = {
  MENU_PUBLISHED: -1,
  ORDERING: 0,
  CUTOFF: 1,
  FORECASTING: 2,
  PREPARING: 3,
  SERVING: 4,
  SETTLED: 8,
  REVIEWED: 9,
};
const ACTIVE_STATUS = ['PREPARING', 'SERVING', 'FORECASTING', 'CUTOFF', 'ORDERING'];

function meterClass(pct) {
  if (pct >= 90) return 'green';
  if (pct >= 50) return 'amber';
  return 'red';
}

Page({
  data: {
    menuLabels: [],
    menus: [],
    menuIdx: 0,
    menuId: 0,
    menu: null,
    rows: [],
    summary: null,
    materials: [],
    noRecipe: [],
    loading: true,
    error: '',
    sheetShow: false,
    wasteItemId: 0,
    wasteName: '',
    wasteQty: '0',
    wasteWeight: '0',
    busy: false,
  },

  onShow() {
    const tabBar = this.getTabBar();
    if (tabBar) tabBar.refresh('board');
    if (!store.user()) {
      wx.reLaunch({ url: '/pages/login/index' });
      return;
    }
    this.load();
  },

  onPullDownRefresh() {
    this.load().then(() => wx.stopPullDownRefresh());
  },

  async fetchMenus() {
    const user = store.user();
    const canteenId = (user && user.canteen_id) || store.canteenId();
    const data = await api.get('/api/menus', { canteen_id: canteenId });
    const today = todayISO();
    return (data.menus || []).sort((a, b) => {
      const da = a.serve_date === today ? -1 : 0;
      const db = b.serve_date === today ? -1 : 0;
      if (da !== db) return da - db;
      if (a.serve_date !== b.serve_date) return b.serve_date.localeCompare(a.serve_date);
      return (
        (STATUS_RANK[a.status] === undefined ? 5 : STATUS_RANK[a.status]) -
        (STATUS_RANK[b.status] === undefined ? 5 : STATUS_RANK[b.status])
      );
    });
  },

  async load() {
    this.setData({ loading: true, error: '' });
    try {
      const menus = await this.fetchMenus();
      if (!menus.length) {
        this.setData({ loading: false, menus: [], menuLabels: [], rows: [], summary: null });
        return;
      }
      let menu = menus.find((m) => m.id === this.data.menuId);
      if (!menu) menu = menus.find((m) => ACTIVE_STATUS.includes(m.status)) || menus[0];
      this.setData({
        menus,
        menuLabels: menus.map((m) => `${m.serve_date} ${mealLabel(m.meal_type)} · ${m.status_label}`),
        menuId: menu.id,
        menuIdx: menus.findIndex((m) => m.id === menu.id),
        menu: {
          id: menu.id,
          serveDate: menu.serve_date,
          meal: mealLabel(menu.meal_type),
          status: menu.status,
          statusLabel: menu.status_label,
          statusCls: statusClass(menu.status),
          cutoff: fmtDateTime(menu.cutoff_at),
          canServe: ['PREPARING', 'SERVING'].includes(menu.status),
          serving: menu.status === 'SERVING',
        },
      });
      await this.loadPlans(menu);
    } catch (err) {
      this.setData({ loading: false, error: err.message || '加载失败' });
    }
  },

  async loadPlans(menu) {
    try {
      const [planData, viewData] = await Promise.all([
        api.get('/api/prep-plans', { menu_id: menu.id }),
        api
          .get('/api/menus/today', {
            canteen_id: menu.canteen_id,
            serve_date: menu.serve_date,
            meal_type: menu.meal_type,
          })
          .catch(() => ({ menus: [] })),
      ]);
      const view = (viewData.menus || [])[0];
      const itemMap = {};
      ((view && view.stalls) || []).forEach((s) => {
        s.items.forEach((i) => {
          itemMap[`${i.stall_id}-${i.dish_id}`] = i;
        });
      });
      this.renderPlans(planData, itemMap);
    } catch (err) {
      this.setData({ loading: false, error: err.message || '备餐计划加载失败' });
    }
  },

  renderPlans(data, itemMap) {
    const plans = data.plans || [];
    const stats = plans.map((p) => {
      const item = itemMap[`${p.stall_id}-${p.dish_id}`];
      const planned = Number(item ? item.planned_qty : p.plan_qty) || 0;
      const remaining = item ? Number(item.remaining || 0) : null;
      const done = remaining === null ? 0 : Math.max(0, planned - remaining);
      return { p, item, planned, remaining, done };
    });
    const rows = stats.map(({ p, item, planned, remaining, done }) => {
      const pct = planned > 0 ? Math.round((done / planned) * 100) : 0;
      const state = remaining === 0 ? 'soldout' : planned > 0 && remaining / planned <= 0.1 ? 'warn' : '';
      return {
        key: `${p.stall_id}-${p.dish_id}`,
        dishName: p.dish_name,
        stallName: p.stall_name,
        planned: num(planned),
        done: num(done),
        remaining: remaining === null ? '—' : num(remaining),
        pct,
        meterCls: meterClass(pct),
        state,
        itemId: item ? item.id : 0,
        soldout: item ? item.status === 'SOLD_OUT' : false,
        statusLabel: item ? item.status_label : '未上架',
        statusCls: item ? statusClass(item.status) : 'gray',
        confirmed: p.confirmed_qty === null ? '未确认' : num(p.confirmed_qty),
      };
    });
    const ordered = rows.slice().sort((a, b) => (b.state ? 1 : 0) - (a.state ? 1 : 0));
    const totalPlanned = stats.reduce((s, r) => s + r.planned, 0);
    const totalRemaining = stats.reduce((s, r) => s + (r.remaining === null ? 0 : r.remaining), 0);
    const totalDone = stats.reduce((s, r) => s + r.done, 0);
    const overall = totalPlanned > 0 ? Math.round((totalDone / totalPlanned) * 100) : 0;
    const confirmed = plans.filter((p) => p.confirmed_qty !== null).length;
    this.setData({
      loading: false,
      rows: ordered,
      summary: {
        planned: num(totalPlanned),
        dishCount: plans.length,
        confirmed,
        remaining: num(totalRemaining),
        overall,
        meterCls: meterClass(overall),
      },
      materials: (data.material_requirements || []).map((r) => ({
        name: r.name,
        required: `${r.required_qty} ${r.unit}`,
        stock: `${r.stock} ${r.unit}`,
        shortage: r.shortage,
      })),
      noRecipe: data.dishes_without_recipe || [],
    });
  },

  onMenu(e) {
    const idx = Number(e.detail.value);
    const menu = this.data.menus[idx];
    if (!menu) return;
    this.setData({
      menuIdx: idx,
      menuId: menu.id,
      menu: {
        id: menu.id,
        serveDate: menu.serve_date,
        meal: mealLabel(menu.meal_type),
        status: menu.status,
        statusLabel: menu.status_label,
        statusCls: statusClass(menu.status),
        cutoff: fmtDateTime(menu.cutoff_at),
        canServe: ['PREPARING', 'SERVING'].includes(menu.status),
        serving: menu.status === 'SERVING',
      },
      loading: true,
    });
    this.loadPlans(menu);
  },

  async onStatus(e) {
    const { id, status } = e.currentTarget.dataset;
    if (this.data.busy) return;
    this.setData({ busy: true });
    try {
      await api.patch(`/api/menu-items/${id}/status`, { status });
      wx.showToast({ title: status === 'SOLD_OUT' ? '已登记售罄' : '已恢复可售', icon: 'none' });
      await this.load();
    } catch (err) {
      wx.showToast({ title: err.message || '操作失败', icon: 'none' });
    } finally {
      this.setData({ busy: false });
    }
  },

  openWaste(e) {
    const { id, name } = e.currentTarget.dataset;
    this.setData({
      sheetShow: true,
      wasteItemId: Number(id),
      wasteName: name,
      wasteQty: '0',
      wasteWeight: '0',
    });
  },

  closeWaste() {
    this.setData({ sheetShow: false });
  },

  onWasteQty(e) {
    this.setData({ wasteQty: e.detail.value });
  },
  onWasteWeight(e) {
    this.setData({ wasteWeight: e.detail.value });
  },

  async submitWaste() {
    if (this.data.busy) return;
    this.setData({ busy: true });
    try {
      const res = await api.post('/api/waste-records', {
        menu_item_id: this.data.wasteItemId,
        leftover_qty: Number(this.data.wasteQty || 0),
        leftover_weight: Number(this.data.wasteWeight || 0),
      });
      this.setData({ sheetShow: false });
      const alert = (res.alerts || [])[0];
      wx.showToast({ title: alert ? alert.message : '剩餐已登记，日报已更新', icon: 'none', duration: 2500 });
      await this.load();
    } catch (err) {
      wx.showToast({ title: err.message || '保存失败', icon: 'none' });
    } finally {
      this.setData({ busy: false });
    }
  },

  async onServe() {
    const menu = this.data.menu;
    if (!menu || this.data.busy) return;
    const res = await wx.showModal({
      title: '开餐上架',
      content: '开餐后该菜单进入取餐核销阶段，已支付订单将转为「待取餐」。是否继续？',
      confirmText: '确认开餐',
    });
    if (!res.confirm) return;
    this.setData({ busy: true });
    try {
      await api.post(`/api/menus/${menu.id}/serve`);
      wx.showToast({ title: '已开餐', icon: 'success' });
      await this.load();
    } catch (err) {
      wx.showToast({ title: err.message || '开餐失败', icon: 'none' });
    } finally {
      this.setData({ busy: false });
    }
  },
});
