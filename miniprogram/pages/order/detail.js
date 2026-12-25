const { api } = require('../../utils/api.js');
const { money, fmtDateTime, statusClass, orderSteps } = require('../../utils/util.js');

Page({
  data: {
    orderId: 0,
    loading: true,
    error: '',
    order: null,
    busy: false,
  },

  onLoad(options) {
    const id = Number(options.id || 0);
    if (!id) {
      wx.navigateBack();
      return;
    }
    this.setData({ orderId: id });
  },

  onShow() {
    this.load();
  },

  async load() {
    this.setData({ loading: true, error: '' });
    try {
      const data = await api.get(`/api/orders/${this.data.orderId}`);
      this.apply(data.order);
    } catch (err) {
      this.setData({ loading: false, error: err.message || '订单加载失败' });
    }
  },

  apply(o) {
    const active = ['PAID', 'PREPARING', 'READY'].includes(o.status);
    this.setData({
      loading: false,
      order: {
        id: o.id,
        orderNo: o.order_no,
        status: o.status,
        statusLabel: o.status_label,
        statusCls: statusClass(o.status),
        steps: orderSteps(o.status),
        serveDate: o.serve_date,
        mealLabel: o.meal_label,
        slot: o.pickup_slot,
        windows: (o.pickup_windows || []).join('、') || '见档口指引',
        note: o.note || '',
        amount: money(o.amount),
        channel: o.pay_channel_label || '—',
        createdAt: fmtDateTime(o.created_at),
        paidAt: fmtDateTime(o.paid_at),
        verifiedAt: o.pickup_verified_at ? fmtDateTime(o.pickup_verified_at) : '',
        notice: o.notice || '',
        code: o.pickup_code || '',
        qr: o.pickup_qr || '',
        showCode: Boolean(o.pickup_code) && o.status !== 'UNPAID',
        active,
        canPay: o.status === 'UNPAID',
        canReview: o.status === 'COMPLETED',
        canCancel: ['UNPAID', 'PAID', 'PREPARING', 'READY'].includes(o.status),
        items: (o.items || []).map((i) => ({
          name: i.dish_name,
          qty: i.qty,
          price: money(i.unit_price),
          amount: money(i.amount),
        })),
      },
    });
  },

  onPay() {
    wx.navigateTo({ url: `/pages/pay/index?id=${this.data.orderId}` });
  },

  onReview() {
    wx.navigateTo({ url: `/pages/review/index?orderId=${this.data.orderId}` });
  },

  async onCancel() {
    const o = this.data.order;
    if (!o || this.data.busy) return;
    const res = await wx.showModal({
      title: o.status === 'UNPAID' ? '取消订单' : '申请退款',
      content: o.status === 'UNPAID'
        ? '未支付订单将直接关闭，份数立即释放。是否继续？'
        : '已支付订单将按原支付渠道退款，份数立即释放。是否继续？',
      confirmText: o.status === 'UNPAID' ? '确认取消' : '确认退款',
    });
    if (!res.confirm) return;
    this.setData({ busy: true });
    try {
      const data = await api.post(`/api/orders/${this.data.orderId}/cancel`, {}, { idempotent: true });
      wx.showToast({
        title: data.refund_amount > 0 ? `已退款 ¥${money(data.refund_amount)}` : '订单已关闭',
        icon: 'none',
      });
      await this.load();
    } catch (err) {
      wx.showToast({ title: err.message || '操作失败', icon: 'none' });
    } finally {
      this.setData({ busy: false });
    }
  },
});
