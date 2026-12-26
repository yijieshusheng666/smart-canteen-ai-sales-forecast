const test = require('node:test');
const assert = require('node:assert/strict');
const data = new Map();
let env = 'develop';
global.wx = {
  getStorageSync: (k) => data.get(k),
  setStorageSync: (k, v) => data.set(k, v),
  removeStorageSync: (k) => data.delete(k),
  getAccountInfoSync: () => ({ miniProgram: { envVersion: env } }),
};
const cfg = '../miniprogram/config.js';
const app = { globalData: { cart: [] } };
global.getApp = () => app;

test('only develop can change the endpoint', () => {
  const dev = require(cfg);
  dev.setBaseUrl('http://localhost:9000/');
  assert.equal(dev.getBaseUrl(), 'http://localhost:9000');
  for (env of ['trial', 'release', 'unknown']) {
    delete require.cache[require.resolve(cfg)];
    const conf = require(cfg);
    conf.setBaseUrl('http://localhost:3000');
    assert.match(conf.getBaseUrl(), /^https:\/\//);
  }
  env = 'develop';
  delete require.cache[require.resolve(cfg)];
});
test('cart uses menu item identity and shares the dish limit across stalls', () => {
  const store = require('../miniprogram/utils/store.js');
  const menu = { id: 9, status: 'ORDERING', max_qty: 2 };
  const a = { id: 5, dish_id: 1, stall_id: 1, remaining: 6, price: 11 };
  const b = { ...a, id: 7, stall_id: 2 };
  assert.ok(store.changeCart(menu, a, 1).ok);
  assert.ok(store.changeCart(menu, b, 1).ok);
  assert.equal(store.changeCart(menu, b, 1).ok, false);
  assert.deepEqual(
    store.cart().map((i) => i.stallId),
    [1, 2],
  );
});
test('order API sends bearer, idempotency header, and stall id', async () => {
  const { api, setTokens } = require('../miniprogram/utils/api.js');
  setTokens('access', 'refresh');
  wx.request = (opts) => {
    assert.equal(opts.url, 'http://localhost:9000/api/orders');
    assert.equal(opts.header.Authorization, 'Bearer access');
    assert.ok(opts.header['Idempotency-Key']);
    assert.equal(opts.data.items[0].stall_id, 2);
    opts.success({ statusCode: 200, data: { code: 0, data: { order: { id: 33 } } } });
  };
  const res = await api.post(
    '/api/orders',
    { items: [{ dish_id: 1, stall_id: 2, qty: 1 }] },
    { idempotent: true },
  );
  assert.equal(res.order.id, 33);
});
