const { api, onUnauthorized, clearTokens, hasSession } = require('./utils/api.js');
const store = require('./utils/store.js');

App({
  globalData: {
    user: null,
    canteens: [],
    canteenId: null,
    cart: [],
    cartMenuId: null,
    dishDetail: null,
  },

  onLaunch() {
    store.loadCart();
    onUnauthorized(() => {
      wx.showToast({ title: '登录已过期，请重新登录', icon: 'none' });
      this.resetSession();
      wx.reLaunch({ url: '/pages/login/index' });
    });
  },

  /** 拉取食堂列表并确定当前食堂。 */
  async loadCanteens() {
    const data = await api.get('/api/canteens');
    const list = data.canteens || [];
    this.globalData.canteens = list;
    let saved = 0;
    try {
      saved = Number(wx.getStorageSync('sc_canteen') || 0);
    } catch (err) {
      saved = 0;
    }
    const user = store.user();
    const id =
      (user && user.canteen_id) || (list.find((c) => c.id === saved) || {}).id || (list[0] || {}).id || null;
    store.setCanteenId(id);
    return list;
  },

  /** 已有令牌时恢复会话；失败返回 null，由调用方跳转登录页。 */
  async ensureSession() {
    if (!hasSession()) return null;
    try {
      const data = await api.get('/api/auth/me');
      store.setUser(data.user);
      await this.loadCanteens();
      return data.user;
    } catch (err) {
      this.resetSession();
      return null;
    }
  },

  resetSession() {
    clearTokens();
    store.setUser(null);
    store.clearCart();
  },

  async logout() {
    try {
      await api.post('/api/auth/logout');
    } catch (err) {
      /* 离线时也清除本机令牌 */
    }
    this.resetSession();
    wx.reLaunch({ url: '/pages/login/index' });
  },
});
