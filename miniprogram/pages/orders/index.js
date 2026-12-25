const { api } = require('../../utils/api.js');
const store = require('../../utils/store.js');
const { money, fmtDateTime, statusClass, orderSteps } = require('../../utils/util.js');

const FILTERS = [
  { key: 'ALL', label: '全部' },
  { key: 'UNPAID', label: '待支付' },
  { key: 'ACTIVE', label: '进行中' },
  { key: 'COMPLETED', label: '已完成' },
  { key: 'ENDED', label: '已结束' },
];

const ACTIVE = ['PAID', 'PREPARING', 'READY'];
const ENDED = ['REFUNDED', 'CLOSED', 'NO_SHOW'];

function matches(order, filter) {
  if (filter === 'ALL') return true;
  if (filter === 'UNPAID') return order.status === 'UNPAID';
  if (filter === 'ACTIVE') return ACTIVE.includes(order.status);
  if (filter === 'COMPLETED') return order.status === 'COMPLETED';
  return ENDED.includes(order.status);
}

function buildOrder(o) {
  const active = ACTIVE.includes(o.status);
  return {
    id: o.id,
    orderNo: o.order_no,
    status: o.status,
    statusLabel: o.status_label,
    statusCls: statusClass(o.status),
    serveDate: o.serve_date,
    slot: o.pickup_slot,
    mealLabel: o.meal_label,
    amount: money(o.amount),
    itemsText: (o.items || []).map((i) => `${i.dish_name} × ${i.qty}`).join('、'),
    steps: orderSteps(o.status),
    windows: (o.pickup_windows || []).join('、') || '见档口指引',
    createdAt: fmtDateTime(o.created_at),
    note: o.note || '',
    notice: o.notice || '',
    code: o.pickup_code || '',
    showCode: Boolean(o.pickup_code) && ['PAID', 'PREPARING', 'READY', 'COMPLETED'].includes(o.status),
    active,
    canPay: o.status === 'UNPAID',
    canReview: o.status === 'COMPLETED',
    canCancel: ['UNPAID', 'PAID', 'PREPARING', 'READY'].includes(o.status),
  };
}

Page({
  data: {
    filters: FILTERS,
    filter: 'ALL',
    list: [],
    loading: true,
    error: '',
    busyId: 0,
  },

  onShow() {
    const tabBar = this.getTabBar();
    if (tabBar) tabBar.refresh('orders');
    if (!store.user()) {
      wx.reLaunch({ url: '/pages/login/index' });
      return;
    }
    this.load();
  },

  onPullDownRefresh() {
    this.load().then(() => wx.stopPullDownRefresh());
  },

  async load() {
    this.setData({ loading: true, error: '' });
    try {
      const data = await api.get('/api/orders', { page: 1, size: 100 });
      const all = data.list || [];
      this.all = all;
      this.render();
    } catch (err) {
      this.setData({ loading: false, error: err.message || '订单加载失败' });
    }
  },

  render() {
    const list = (this.all || []).filter((o) => matches(o, this.data.filter)).map(buildOrder);
    this.setData({ list, loading: false });
  },

  onFilter(e) {
    this.setData({ filter: e.currentTarget.dataset.key });
    this.render();
  },

  goDetail(e) {
    wx.navigateTo({ url: `/pages/order/detail?id=${e.currentTarget.dataset.id}` });
  },

  onPay(e) {
    wx.navigateTo({ url: `/pages/pay/index?id=${e.currentTarget.dataset.id}` });
  },

  onCode(e) {
    wx.navigateTo({ url: `/pages/order/detail?id=${e.currentTarget.dataset.id}` });
  },

  onReview(e) {
    wx.navigateTo({ url: `/pages/review/index?orderId=${e.currentTarget.dataset.id}` });
  },

  async onCancel(e) {
    const id = Number(e.currentTarget.dataset.id);
    const order = (this.all || []).find((o) => o.id === id);
    if (!order) return;
    const res = await wx.showModal({
      title: order.status === 'UNPAID' ? '取消订单' : '申请退款',
      content: order.status === 'UNPAID'
        ? '未支付订单将直接关闭，份数立即释放。是否继续？'
        : '已支付订单将按原支付渠道退款，份数立即释放。是否继续？',
      confirmText: order.status === 'UNPAID' ? '确认取消' : '确认退款',
    });
    if (!res.confirm) return;
    this.setData({ busyId: id });
    try {
      const data = await api.post(`/api/orders/${id}/cancel`, {}, { idempotent: true });
      wx.showToast({
        title: data.refund_amount > 0 ? `已退款 ¥${money(data.refund_amount)}` : '订单已关闭',
        icon: 'none',
      });
      await this.load();
    } catch (err) {
      wx.showToast({ title: err.message || '操作失败', icon: 'none' });
    } finally {
      this.setData({ busyId: 0 });
    }
  },

  goMenu() {
    wx.switchTab({ url: '/pages/menu/index' });
  },

  noop() {},
});
