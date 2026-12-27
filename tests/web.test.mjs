import test from 'node:test';
import assert from 'node:assert/strict';

const data = new Map();
Object.defineProperty(globalThis, 'sessionStorage', {
  value: {
    getItem(key) { return data.get(key) ?? null; },
    setItem(key, value) { data.set(key, String(value)); },
    removeItem(key) { data.delete(key); },
  },
  configurable: true,
});

const { api, setTokens, clearTokens } = await import('../web/js/api.js');
const { state, changeCart, clearCart } = await import('../web/js/state.js');

test('Web cart keeps stall identity and shares the limit across stalls', () => {
  clearCart();
  const menu = { id: 9, max_qty: 2 };
  const a = { id: 5, dish_id: 1, stall_id: 1, remaining: 6, price: 11 };
  const b = { ...a, id: 7, stall_id: 2 };
  assert.equal(changeCart(menu, a, 1).ok, true);
  assert.equal(changeCart(menu, b, 1).ok, true);
  assert.equal(changeCart(menu, b, 1).ok, false);
  assert.deepEqual(state.cart.map((i) => i.stall_id), [1, 2]);
  assert.equal(changeCart(menu, b, -1).ok, true);
  assert.deepEqual(state.cart.map((i) => i.stall_id), [1]);
  assert.equal(changeCart({ ...menu, id: 10 }, b, 1).ok, true);
  assert.deepEqual(state.cart.map((i) => [i.menuId, i.stall_id]), [[10, 2]]);
  assert.equal(changeCart({ ...menu, id: 10 }, { ...a, remaining: 0 }, 1).ok, false);
});

test('Web order API uses the same origin, bearer and idempotency headers, and stall identity', async () => {
  setTokens('access', 'refresh');
  globalThis.fetch = async (path, opts) => {
    assert.equal(path, '/api/orders');
    assert.equal(opts.headers.Authorization, 'Bearer access');
    assert.ok(opts.headers['Idempotency-Key']);
    assert.equal(opts.headers['Content-Type'], 'application/json');
    assert.equal(JSON.parse(opts.body).items[0].stall_id, 2);
    return new Response(JSON.stringify({ code: 0, data: { order: { id: 33 } } }), { status: 200 });
  };
  const res = await api.post('/api/orders', { items: [{ dish_id: 1, stall_id: 2, qty: 1 }] }, { idempotent: true });
  assert.equal(res.order.id, 33);
  clearTokens();
});
