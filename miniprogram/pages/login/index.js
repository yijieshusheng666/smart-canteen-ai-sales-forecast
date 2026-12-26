const { api, setTokens } = require('../../utils/api.js');
const store = require('../../utils/store.js');
const { getBaseUrl, setBaseUrl, DEFAULT_BASE, isDev } = require('../../config.js');

const DEMO_ACCOUNTS = [
  { uid: 'diner01', label: '就餐者 · 张同学' },
  { uid: 'prep01', label: '备餐员 · 王师傅' },
  { uid: 'manager01', label: '食堂管理员' },
  { uid: 'store01', label: '库管采购员' },
  { uid: 'nutri01', label: '营养师' },
  { uid: 'sys01', label: '系统管理员' },
];

function statusBarHeight() {
  try {
    const info = wx.getWindowInfo ? wx.getWindowInfo() : wx.getSystemInfoSync();
    return info.statusBarHeight || 20;
  } catch (err) {
    return 20;
  }
}

Page({
  data: {
    statusBarHeight: 20,
    mode: 'loading',
    uid: '',
    password: '',
    phone: '',
    busy: false,
    message: '',
    demo: [],
    nickname: '',
    isDev,
    showServer: false,
    baseUrl: '',
    serverInput: '',
  },

  async onLoad() {
    this.setData({
      statusBarHeight: statusBarHeight(),
      baseUrl: getBaseUrl(),
      serverInput: getBaseUrl(),
    });
    try {
      const health = await api.get('/api/health');
      if (health.demo_mode) this.setData({ demo: DEMO_ACCOUNTS });
    } catch (err) {
      this.setData({ message: err.message });
    }
    const user = await getApp().ensureSession();
    if (user) {
      this.enter();
      return;
    }
    this.setData({ mode: 'login' });
  },

  enter() {
    wx.switchTab({ url: store.defaultTab() });
  },

  onUid(e) {
    this.setData({ uid: e.detail.value });
  },
  onPassword(e) {
    this.setData({ password: e.detail.value });
  },
  onPhone(e) {
    this.setData({ phone: e.detail.value });
  },

  onDemo(e) {
    const { uid } = e.currentTarget.dataset;
    this.setData({ uid, password: '123456' });
  },

  async onLogin() {
    if (this.data.busy) return;
    const campusUid = this.data.uid.trim();
    if (!campusUid || !this.data.password) {
      wx.showToast({ title: '请输入校园账号与密码', icon: 'none' });
      return;
    }
    this.setData({ busy: true, message: '' });
    try {
      const data = await api.post('/api/auth/login', {
        campus_uid: campusUid,
        password: this.data.password,
      });
      setTokens(data.access_token, data.refresh_token);
      if (data.must_bind_phone) {
        this.setData({
          mode: 'bind',
          nickname: (data.user && (data.user.nickname || data.user.campus_uid)) || '',
        });
        return;
      }
      store.setUser(data.user);
      await getApp().loadCanteens();
      this.enter();
    } catch (err) {
      this.setData({ message: err.message || '登录失败' });
    } finally {
      this.setData({ busy: false });
    }
  },

  async onBind() {
    if (this.data.busy) return;
    const phone = this.data.phone.trim();
    if (!/^1\d{10}$/.test(phone)) {
      wx.showToast({ title: '请输入 11 位手机号', icon: 'none' });
      return;
    }
    this.setData({ busy: true });
    try {
      const data = await api.post('/api/auth/bind-phone', { phone });
      store.setUser(data.user);
      await getApp().loadCanteens();
      wx.showToast({ title: '手机号绑定成功', icon: 'success' });
      this.enter();
    } catch (err) {
      this.setData({ message: err.message || '绑定失败' });
    } finally {
      this.setData({ busy: false });
    }
  },

  backToLogin() {
    getApp().resetSession();
    this.setData({ mode: 'login', message: '', phone: '' });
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
});
