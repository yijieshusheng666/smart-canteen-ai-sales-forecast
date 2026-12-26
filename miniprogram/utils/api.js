/** 统一 API 客户端：令牌、401 自动刷新、业务错误、幂等键。基于 wx.request。 */

const { getBaseUrl } = require('../config.js');

const ACCESS_KEY = 'sc_access_token';
const REFRESH_KEY = 'sc_refresh_token';

class ApiError extends Error {
  constructor(code, message, data = null, status = 0) {
    super(message || '请求失败');
    this.name = 'ApiError';
    this.code = code;
    this.data = data;
    this.status = status;
  }
}

function getToken(key) {
  try {
    return wx.getStorageSync(key) || '';
  } catch (err) {
    return '';
  }
}

function setTokens(access, refresh) {
  if (access) wx.setStorageSync(ACCESS_KEY, access);
  else wx.removeStorageSync(ACCESS_KEY);
  if (refresh) wx.setStorageSync(REFRESH_KEY, refresh);
  else wx.removeStorageSync(REFRESH_KEY);
}

function clearTokens() {
  wx.removeStorageSync(ACCESS_KEY);
  wx.removeStorageSync(REFRESH_KEY);
}

function hasSession() {
  return Boolean(getToken(ACCESS_KEY));
}

let unauthorizedHandler = () => {};

function onUnauthorized(fn) {
  unauthorizedHandler = fn;
}

function newIdempotencyKey(prefix = 'mp') {
  const rand = Math.random().toString(16).slice(2, 10);
  return `${prefix}-${Date.now()}-${rand}`;
}

function buildQuery(params) {
  const parts = [];
  Object.entries(params || {}).forEach(([key, value]) => {
    if (value === undefined || value === null || value === '') return;
    parts.push(`${encodeURIComponent(key)}=${encodeURIComponent(value)}`);
  });
  return parts.length ? `?${parts.join('&')}` : '';
}

function send(method, path, body, headers) {
  return new Promise((resolve, reject) => {
    const base = getBaseUrl();
    if (/\.invalid(\/|$)/.test(base) || (!require('../config.js').isDev && !base.startsWith('https://'))) {
      reject(new ApiError(0, '请先配置本版本的 HTTPS 服务域名', null, 0));
      return;
    }
    wx.request({
      url: base + path,
      method,
      data: body,
      header: { Accept: 'application/json', ...headers },
      timeout: 15000,
      success: (res) => resolve(res),
      fail: () => reject(new ApiError(0, '网络异常，请检查服务地址与网络连接', null, 0)),
    });
  });
}

let refreshing = null;

async function refreshSession() {
  const refresh = getToken(REFRESH_KEY);
  if (!refresh) throw new ApiError(40102, '登录已过期', null, 401);
  if (!refreshing) {
    const task = (async () => {
      const res = await send('POST', '/api/auth/refresh', { refresh_token: refresh }, {});
      const payload = res.data;
      if (!payload || payload.code !== 0) {
        throw new ApiError(
          payload ? payload.code : -1,
          payload ? payload.message : '刷新令牌失败',
          null,
          res.statusCode,
        );
      }
      setTokens(payload.data.access_token, payload.data.refresh_token);
      return payload.data;
    })();
    refreshing = task;
    const clear = () => {
      if (refreshing === task) refreshing = null;
    };
    task.then(clear, clear);
  }
  return refreshing;
}

async function oneShot(method, path, body, headers) {
  const finalHeaders = { ...headers };
  const access = getToken(ACCESS_KEY);
  if (access) finalHeaders.Authorization = `Bearer ${access}`;
  const res = await send(method, path, body, finalHeaders);
  const payload = res.data && typeof res.data === 'object' ? res.data : null;
  const status = res.statusCode;
  if (!payload) {
    throw new ApiError(-1, `服务响应异常（HTTP ${status}）`, null, status);
  }
  if (status === 401 || [40101, 40102, 40103].includes(payload.code)) {
    throw new ApiError(payload.code, payload.message || '登录已过期', payload.data ?? null, 401);
  }
  if (payload.code !== 0) {
    throw new ApiError(payload.code, payload.message || '业务处理失败', payload.data ?? null, status);
  }
  return payload.data;
}

async function request(method, path, { body, params, idempotent = false, headers = {} } = {}) {
  const finalHeaders = { ...headers };
  if (idempotent) finalHeaders['Idempotency-Key'] = newIdempotencyKey();
  const fullPath = path + buildQuery(params);
  try {
    return await oneShot(method, fullPath, body, finalHeaders);
  } catch (err) {
    if (!path.startsWith('/api/auth/log') && err instanceof ApiError && err.status === 401) {
      try {
        await refreshSession();
        return await oneShot(method, fullPath, body, finalHeaders);
      } catch (refreshErr) {
        clearTokens();
        unauthorizedHandler();
        throw new ApiError(40102, '登录已过期，请重新登录', null, 401);
      }
    }
    throw err;
  }
}

const api = {
  get: (path, params) => request('GET', path, { params }),
  post: (path, body, opts = {}) => request('POST', path, { ...opts, body }),
  put: (path, body, opts = {}) => request('PUT', path, { ...opts, body }),
  patch: (path, body, opts = {}) => request('PATCH', path, { ...opts, body }),
  del: (path, opts = {}) => request('DELETE', path, opts),
};

module.exports = {
  api,
  request,
  ApiError,
  setTokens,
  clearTokens,
  hasSession,
  onUnauthorized,
  newIdempotencyKey,
};
