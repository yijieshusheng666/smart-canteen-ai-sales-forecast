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
