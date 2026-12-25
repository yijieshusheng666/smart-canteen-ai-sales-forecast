const { api } = require('../../utils/api.js');

const DIMS = [
  { key: '口味', label: '口味', value: 5 },
  { key: '分量', label: '分量', value: 5 },
  { key: '温度', label: '温度', value: 5 },
  { key: '性价比', label: '性价比', value: 5 },
];

Page({
  data: {
    orderId: 0,
    items: [],
    dishId: 0,
    dims: DIMS,
    content: '',
    loading: true,
    error: '',
    busy: false,
    starFill: '/assets/icons/star-fill.svg',
    starEmpty: '/assets/icons/star.svg',
  },

  onLoad(options) {
    const orderId = Number(options.orderId || 0);
    const dishId = Number(options.dishId || 0);
    if (!orderId) {
      wx.navigateBack();
      return;
    }
    this.setData({ orderId, dishId });
    this.load();
  },

  async load() {
    this.setData({ loading: true, error: '' });
    try {
      const data = await api.get(`/api/orders/${this.data.orderId}`);
      const order = data.order;
      if (order.status !== 'COMPLETED') {
        this.setData({ loading: false, error: '取餐完成后才可评价' });
        return;
      }
      const items = (order.items || []).map((i) => ({ dishId: i.dish_id, name: i.dish_name }));
      const dishId = this.data.dishId && items.some((i) => i.dishId === this.data.dishId)
        ? this.data.dishId
        : (items[0] ? items[0].dishId : 0);
      this.setData({ loading: false, items, dishId });
    } catch (err) {
      this.setData({ loading: false, error: err.message || '订单加载失败' });
    }
  },

  onDish(e) {
    this.setData({ dishId: Number(e.currentTarget.dataset.id) });
  },

  onScore(e) {
    const { dim, v } = e.currentTarget.dataset;
    const idx = this.data.dims.findIndex((d) => d.key === dim);
    if (idx < 0) return;
    this.setData({ [`dims[${idx}].value`]: Number(v) });
  },

  onContent(e) {
    this.setData({ content: e.detail.value });
  },

  async submit() {
    if (this.data.busy) return;
    if (!this.data.dishId) {
      wx.showToast({ title: '请选择要评价的菜品', icon: 'none' });
      return;
    }
    const score = {};
    this.data.dims.forEach((d) => { score[d.key] = d.value; });
    this.setData({ busy: true });
    try {
      const res = await api.post('/api/reviews', {
        order_id: this.data.orderId,
        dish_id: this.data.dishId,
        score,
        content: this.data.content,
      });
      const approved = res.review && res.review.status === 'APPROVED';
      wx.showToast({
        title: approved ? '评价已发布' : '含敏感词，待审核后展示',
        icon: 'none',
      });
      setTimeout(() => wx.navigateBack(), 900);
    } catch (err) {
      wx.showToast({ title: err.message || '提交失败', icon: 'none' });
    } finally {
      this.setData({ busy: false });
    }
  },
});
