const store = require('../../utils/store.js');
const { money, catIcon, catClass } = require('../../utils/util.js');

Page({
  data: {
    dish: null,
    qty: 0,
    max: 0,
    closed: false,
    statusLabel: '',
  },

  onLoad() {
    const detail = getApp().globalData.dishDetail;
    if (!detail) {
      wx.navigateBack();
      return;
    }
    const { item, menu } = detail;
    const nutrition = item.nutrition;
    const remaining = Number(item.remaining || 0);
    this.rawItem = item;
    this.rawMenu = menu;
    this.setData({
      dish: {
        id: item.dish_id,
        name: item.name,
        priceText: money(item.price),
        image: item.image_url || '',
        thumb: catIcon(item.category),
        catCls: catClass(item.category),
        category: item.category || '',
        tags: item.taste_tags || [],
        remaining,
        wait: item.estimated_wait_minutes || 0,
        soldout: item.status !== 'SELLING' || remaining <= 0,
        nutrition: nutrition
          ? {
              calories: Math.round(nutrition.calories),
              protein: nutrition.protein,
              fat: nutrition.fat,
              carb: nutrition.carb,
              sodium: Math.round(nutrition.sodium),
              allergens: nutrition.allergens || [],
            }
          : null,
      },
      qty: store.cartQty(item.id, menu.id),
      max: Math.min(menu.max_qty || 3, remaining),
      closed: menu.status !== 'ORDERING',
      statusLabel: menu.status_label,
    });
  },

  change(delta) {
    const res = store.changeCart(this.rawMenu, this.rawItem, delta);
    if (!res.ok) {
      wx.showToast({ title: res.message, icon: 'none' });
      return;
    }
    this.setData({ qty: res.qty });
  },

  onPlus() {
    this.change(1);
  },
  onMinus() {
    this.change(-1);
  },
});
