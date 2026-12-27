/** 全局前端状态。 */
export const state = {
  user: null,
  canteens: [],
  canteenId: null,
  dishes: [],
  stalls: [],
  cart: [],
  cartMenuId: null,
  route: '',
};

export function clearCart() {
  state.cart = [];
  state.cartMenuId = null;
}

export function cartTotal() {
  return state.cart.reduce((s, i) => s + i.price * i.qty, 0);
}

export function cartCount() {
  return state.cart.reduce((s, i) => s + i.qty, 0);
}

/** 按菜单条目区分档口，按菜品合并限购；Web 共享业务状态。 */
export function changeCart(menu, item, delta) {
  if (state.cartMenuId !== menu.id) clearCart();
  state.cartMenuId = menu.id;
  const row = state.cart.find((r) => r.id === item.id);
  const qty = (row?.qty || 0) + delta;
  const all = state.cart
    .filter((r) => r.dishId === item.dish_id)
    .reduce((sum, r) => sum + r.qty, 0);
  if (delta > 0 && all + delta > menu.max_qty)
    return { ok: false, message: `单品限购 ${menu.max_qty} 份` };
  if (qty > item.remaining) return { ok: false, message: '超过剩余份数' };
  if (qty <= 0) state.cart = state.cart.filter((r) => r !== row);
  else if (row) row.qty = qty;
  else state.cart.push({ ...item, menuId: menu.id, dishId: item.dish_id, qty });
  return { ok: true };
}
