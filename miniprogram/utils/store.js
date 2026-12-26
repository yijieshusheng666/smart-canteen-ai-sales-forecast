/** 全局状态：登录用户、食堂、购物车、角色可见的底部导航。全部挂在 app.globalData 上。 */

const CART_KEY = 'sc_cart_v2';
const CANTEEN_KEY = 'sc_canteen';

const TABS = [
  { key: 'menu', label: '点餐', icon: 'menu', path: '/pages/menu/index', roles: ['DINER'] },
  { key: 'orders', label: '订单', icon: 'orders', path: '/pages/orders/index', roles: ['DINER'] },
  { key: 'board', label: '备餐', icon: 'board', path: '/pages/prep/board', roles: ['PREP'] },
  {
    key: 'verify',
    label: '核销',
    icon: 'scan',
    path: '/pages/prep/verify',
    roles: ['PREP', 'CANTEEN_ADMIN'],
  },
  { key: 'mine', label: '我的', icon: 'user', path: '/pages/mine/index', roles: ['*'] },
];

const DEFAULT_TAB = [
  ['DINER', '/pages/menu/index'],
  ['PREP', '/pages/prep/board'],
  ['CANTEEN_ADMIN', '/pages/prep/verify'],
];

function gd() {
  return getApp().globalData;
}

function user() {
  return gd().user;
}

function setUser(u) {
  gd().user = u || null;
}

function roles() {
  return (user() && user().roles) || [];
}

function hasRole(role) {
  return roles().includes(role);
}

function canteens() {
  return gd().canteens || [];
}

function canteenId() {
  return gd().canteenId;
}

function setCanteenId(id) {
  gd().canteenId = id;
  if (id) wx.setStorageSync(CANTEEN_KEY, String(id));
}

function canteenName() {
  const hit = canteens().find((c) => c.id === canteenId());
  return hit ? hit.name : '未选择食堂';
}

function visibleTabs() {
  const list = TABS.filter((t) => t.roles.includes('*') || t.roles.some(hasRole));
  return list.map((t) => ({ ...t }));
}

function defaultTab() {
  for (const [role, path] of DEFAULT_TAB) {
    if (hasRole(role)) return path;
  }
  return '/pages/mine/index';
}

/* ------------------------------ 购物车 ------------------------------ */

function loadCart() {
  try {
    const saved = wx.getStorageSync(CART_KEY);
    if (saved && Array.isArray(saved.items)) {
      gd().cart = saved.items;
      gd().cartMenuId = saved.menuId || null;
    }
  } catch (err) {
    /* 忽略损坏的本地缓存 */
  }
}

function saveCart() {
  wx.setStorageSync(CART_KEY, { items: gd().cart, menuId: gd().cartMenuId });
}

function cart() {
  return gd().cart || [];
}

function cartMenuId() {
  return gd().cartMenuId || null;
}

function cartQty(dishId, menuId) {
  return cart()
    .filter((i) => i.menuId === menuId && i.dishId === dishId)
    .reduce((s, i) => s + i.qty, 0);
}

function cartCount(menuId) {
  return cart()
    .filter((i) => !menuId || i.menuId === menuId)
    .reduce((s, i) => s + i.qty, 0);
}

function cartTotal(menuId) {
  return cart()
    .filter((i) => !menuId || i.menuId === menuId)
    .reduce((s, i) => s + i.price * i.qty, 0);
}

function clearCart() {
  gd().cart = [];
  gd().cartMenuId = null;
  saveCart();
}

/**
 * 加减购物车。返回 { ok, message }，由调用方决定如何提示。
 * 规则与网页端保持一致：按菜单限购、不超过剩余份数、购物车只属于一个菜单。
 */
function changeCart(menu, item, delta) {
  if (!menu || menu.status !== 'ORDERING') return { ok: false, message: '当前菜单不可下单' };
  if (cart().length && cartMenuId() && cartMenuId() !== menu.id) {
    return { ok: false, message: '购物车属于另一个菜单，请先结算或切换餐次' };
  }
  gd().cartMenuId = menu.id;
  const existing = cart().find((i) => i.dishId === item.id);
  const next = (existing ? existing.qty : 0) + delta;
  if (next <= 0) {
    gd().cart = cart().filter((i) => i.dishId !== item.id);
    if (!gd().cart.length) gd().cartMenuId = null;
    saveCart();
    return { ok: true, qty: 0 };
  }
  const count = cart()
    .filter((i) => i.productId === item.dish_id)
    .reduce((sum, i) => sum + i.qty, 0);
  const limit = menu.max_qty || 3;
  if (delta > 0 && count + delta > limit) return { ok: false, message: `单菜品限购 ${limit} 份` };
  if (next > item.remaining) return { ok: false, message: '已超过该菜品剩余份数' };
  if (existing) existing.qty = next;
  else {
    gd().cart = cart().concat([
      {
        menuId: menu.id,
        dishId: item.id,
        productId: item.dish_id,
        stallId: item.stall_id,
        name: item.name,
        price: item.price,
        qty: next,
        stallName: item.stall_name,
        remaining: item.remaining,
      },
    ]);
  }
  saveCart();
  return { ok: true, qty: next };
}

module.exports = {
  user,
  setUser,
  roles,
  hasRole,
  canteens,
  canteenId,
  setCanteenId,
  canteenName,
  visibleTabs,
  defaultTab,
  loadCart,
  saveCart,
  cart,
  cartMenuId,
  cartQty,
  cartCount,
  cartTotal,
  clearCart,
  changeCart,
};
