const { api } = require('../../utils/api.js');
const store = require('../../utils/store.js');
const { getBaseUrl, setBaseUrl, DEFAULT_BASE, isDev } = require('../../config.js');
const { icon } = require('../../utils/util.js');

Page({
  data: {
    user: null,
    entries: [],
    baseUrl: '',
    serverInput: '',
    isDev,
    showServer: false,
  },

  onShow() {
    const tabBar = this.getTabBar();
    if (tabBar) tabBar.refresh('mine');
    if (!store.user()) {
      wx.reLaunch({ url: '/pages/login/index' });
      return;
    }
    this.apply(store.user());
    this.refreshMe();
  },

  async refreshMe() {
    try {
      const data = await api.get('/api/auth/me');
      store.setUser(data.user);
      this.apply(data.user);
    } catch (err) {
      /* 保持本地会话 */
    }
  },

  apply(u) {
    const entries = [];
    if (store.hasRole('DINER')) {
      entries.push({
        key: 'orders',
        label: '我的订单',
        desc: '取餐码、退款与评价',
        iconPath: icon('orders', '-on'),
        path: '/pages/orders/index',
      });
    }
    if (store.hasRole('PREP')) {
      entries.push({
        key: 'board',
        label: '备餐看板',
        desc: '大字备餐单 · 上架与剩餐登记',
        iconPath: icon('board', '-on'),
        path: '/pages/prep/board',
      });
    }
    if (store.hasRole('PREP') || store.hasRole('CANTEEN_ADMIN')) {
      entries.push({
        key: 'verify',
        label: '取餐核销',
        desc: '扫码或输入八位取餐码',
        iconPath: icon('scan', '-on'),
        path: '/pages/prep/verify',
      });
    }
    this.setData({
      user: {
        initial: String(u.nickname || u.campus_uid || '?').slice(0, 1),
        name: u.nickname || u.campus_uid,
        roleText: (u.role_labels || []).join(' / ') || '—',
        meta: `${u.campus_uid} · ${u.phone_masked || '未绑定手机号'}`,
        scope: u.canteen_id ? `${store.canteenName()}数据范围` : '平台数据范围',
        credit: u.credit_score,
      },
      entries,
      baseUrl: getBaseUrl(),
      serverInput: getBaseUrl(),
    });
  },

  onEntry(e) {
    wx.switchTab({ url: e.currentTarget.dataset.path });
  },

  toggleServer() {
    this.setData({ showServer: !this.data.showServer });
  },

  onServerInput(e) {
    this.setData({ serverInput: e.detail.value });
  },

  saveServer() {
    const url = this.data.serverInput.trim();
    if (!/^https?:\/\//.test(url)) {
      wx.showToast({ title: '地址需以 http:// 或 https:// 开头', icon: 'none' });
      return;
    }
    getApp().resetSession();
    setBaseUrl(url);
    this.setData({ baseUrl: getBaseUrl(), showServer: false });
    wx.reLaunch({ url: '/pages/login/index' });
  },

  resetServer() {
    getApp().resetSession();
    setBaseUrl(DEFAULT_BASE);
    this.setData({ baseUrl: getBaseUrl(), serverInput: getBaseUrl() });
    wx.reLaunch({ url: '/pages/login/index' });
  },

  async onLogout() {
    const res = await wx.showModal({
      title: '退出登录',
      content: '退出后需要重新使用校园账号登录。',
      confirmText: '退出',
    });
    if (!res.confirm) return;
    getApp().logout();
  },
});
