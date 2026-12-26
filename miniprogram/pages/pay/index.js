const { api } = require('../../utils/api.js');
const { money, mmss, fmtDateTime, statusClass } = require('../../utils/util.js');

const CHANNELS = [
  { code: 'CAMPUS_CARD', name: '校园卡余额', desc: '余额支付，退款原路退回', glyph: '卡' },
  { code: 'WECHAT', name: '微信支付', desc: '聚合支付渠道', glyph: '微' },
  { code: 'ALIPAY', name: '支付宝', desc: '聚合支付渠道', glyph: '支' },
];

Page({
  data: {
    orderId: 0,
    loading: true,
    error: '',
    order: null,
    channels: CHANNELS,
    paying: '',
    countdown: '--:--',
    demo: false,
    success: false,
  },

  onLoad(options) {
    const id = Number(options.id || 0);
    if (!id) {
      wx.navigateBack();
      return;
    }
    this.setData({ orderId: id });
    this.load();
  },

  onUnload() {
    this.stopTimer();
  },

  stopTimer() {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  },

  async load() {
    this.setData({ loading: true, error: '' });
    try {
      const health = await api.get('/api/health');
      this.setData({
        demo: health.demo_mode,
        channels: health.demo_mode ? CHANNELS : CHANNELS.filter((c) => c.code === 'WECHAT'),
      });
      const data = await api.get(`/api/orders/${this.data.orderId}`);
      this.applyOrder(data.order);
    } catch (err) {
      this.setData({ loading: false, error: err.message || '订单加载失败' });
    }
  },

  applyOrder(order) {
    const unpaid = order.status === 'UNPAID';
    this.setData({
      loading: false,
      success: ['PAID', 'PREPARING', 'READY'].includes(order.status),
      order: {
        id: order.id,
        orderNo: order.order_no,
        amount: money(order.amount),
        status: order.status,
        statusLabel: order.status_label,
        statusCls: statusClass(order.status),
        serveDate: order.serve_date,
        slot: order.pickup_slot,
        windows: (order.pickup_windows || []).join('、') || '见档口指引',
        notice: order.notice || '',
        code: order.pickup_code || '',
        qr: order.pickup_qr || '',
        createdAt: fmtDateTime(order.created_at),
        items: (order.items || []).map((i) => ({
          name: i.dish_name,
          qty: i.qty,
          amount: money(i.amount),
        })),
      },
    });
    if (unpaid) this.startTimer(order.expires_at);
    else this.stopTimer();
  },

  startTimer(expiresAt) {
    this.stopTimer();
    const deadline = Date.parse(expiresAt);
    const tick = () => {
      const left = deadline - Date.now();
      this.setData({ countdown: mmss(left) });
      if (left <= 0) {
        this.stopTimer();
        wx.showToast({ title: '支付超时，订单将自动关闭', icon: 'none' });
      }
    };
    tick();
    this.timer = setInterval(tick, 1000);
  },

  async onPay(e) {
    const channel = e.currentTarget.dataset.code;
    if (this.data.paying) return;
    this.setData({ paying: channel });
    try {
      const pay = await api.post(`/api/orders/${this.data.orderId}/pay`, { channel }, { idempotent: true });
      if (this.data.demo && pay.mock_callback) {
        await api.post('/api/payments/callback', pay.mock_callback);
      } else if (pay.wx_payment) {
        await new Promise((success, fail) => wx.requestPayment({ ...pay.wx_payment, success, fail }));
      } else if (!pay.paid) {
        throw new Error('未收到微信支付参数，请先核对订单状态');
      }
      const detail = await api.get(`/api/orders/${this.data.orderId}`);
      this.applyOrder(detail.order);
      wx.showToast(
        this.data.success
          ? { title: '支付成功', icon: 'success' }
          : { title: '请在订单页确认支付状态', icon: 'none' },
      );
    } catch (err) {
      wx.showToast({ title: err.message || '支付失败', icon: 'none' });
    } finally {
      this.setData({ paying: '' });
    }
  },

  later() {
    wx.navigateBack();
  },

  goOrders() {
    wx.switchTab({ url: '/pages/orders/index' });
  },

  goMenu() {
    wx.switchTab({ url: '/pages/menu/index' });
  },

  retry() {
    this.load();
  },
});
