/** 统一 API 客户端：令牌、刷新、业务错误、幂等键。 */

const ACCESS_KEY = 'sc_access_token';
const REFRESH_KEY = 'sc_refresh_token';

export class ApiError extends Error {
  constructor(code, message, data = null, status = 0, network = false) {
    super(message || '请求失败');
    this.name = 'ApiError';
    this.code = code;
    this.data = data;
    this.status = status;
    this.network = network;
  }
}

let accessToken = sessionStorage.getItem(ACCESS_KEY) || '';
let refreshToken = sessionStorage.getItem(REFRESH_KEY) || '';
let unauthorizedHandler = () => {};

export function setTokens(access, refresh) {
  accessToken = access || '';
  refreshToken = refresh || '';
  if (accessToken) sessionStorage.setItem(ACCESS_KEY, accessToken);
  else sessionStorage.removeItem(ACCESS_KEY);
  if (refreshToken) sessionStorage.setItem(REFRESH_KEY, refreshToken);
  else sessionStorage.removeItem(REFRESH_KEY);
}

export function clearTokens() {
  sessionStorage.removeItem('sc_tickets');
  accessToken = '';
  refreshToken = '';
  sessionStorage.removeItem(ACCESS_KEY);
  sessionStorage.removeItem(REFRESH_KEY);
}

export function hasSession() {
  return Boolean(accessToken);
}

export function onUnauthorized(fn) {
  unauthorizedHandler = fn;
}

export function newIdempotencyKey(prefix = 'web') {
  const rand =
    globalThis.crypto && crypto.randomUUID
      ? crypto.randomUUID()
      : `${Date.now()}-${Math.random().toString(16).slice(2)}`;
  return `${prefix}-${rand}`;
}

let refreshing = null;

async function refreshSession() {
  if (!refreshToken) throw new ApiError(40102, '登录已过期', null, 401);
  if (!refreshing) {
    refreshing = (async () => {
      const res = await fetch('/api/auth/refresh', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ refresh_token: refreshToken }),
      });
      let payload;
      try {
        payload = await res.json();
      } catch {
        throw new ApiError(-1, '刷新令牌失败', null, res.status);
      }
      if (payload.code !== 0) throw new ApiError(payload.code, payload.message, payload.data, res.status);
      setTokens(payload.data.access_token, payload.data.refresh_token);
      return payload.data;
    })().finally(() => {
      refreshing = null;
    });
  }
  return refreshing;
}

async function oneShot(method, path, body, headers) {
  const finalHeaders = { Accept: 'application/json', ...headers };
  if (body !== undefined) finalHeaders['Content-Type'] = 'application/json';
  if (accessToken) finalHeaders.Authorization = `Bearer ${accessToken}`;
  let res;
  try {
    res = await fetch(path, {
      method,
      ...(path === '/api/health' && AbortSignal.timeout ? { signal: AbortSignal.timeout(4500) } : {}),
      headers: finalHeaders,
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
  } catch (err) {
    throw new ApiError(0, '网络异常，请检查连接后重试', null, 0, true);
  }
  const text = await res.text();
  let payload = null;
  if (text) {
    try {
      payload = JSON.parse(text);
    } catch {
      throw new ApiError(-1, '服务响应格式异常', text, res.status);
    }
  }
  const code = payload ? payload.code : res.status;
  if (res.status === 401 || (payload && [40101, 40102, 40103].includes(payload.code))) {
    throw new ApiError(code, payload?.message || '登录已过期', payload?.data ?? null, res.status);
  }
  if (!res.ok && (!payload || code === 0)) {
    throw new ApiError(res.status, payload?.message || `请求失败（HTTP ${res.status}）`, null, res.status);
  }
  if (!payload) throw new ApiError(-1, '服务响应为空', null, res.status);
  if (payload.code !== 0) {
    throw new ApiError(payload.code, payload.message || '业务处理失败', payload.data, res.status);
  }
  return payload.data;
}

export async function request(method, path, { body, idempotent = false, headers = {} } = {}) {
  const finalHeaders = { ...headers };
  if (idempotent) finalHeaders['Idempotency-Key'] = newIdempotencyKey();
  try {
    return await oneShot(method, path, body, finalHeaders);
  } catch (err) {
    if (
      !path.startsWith('/api/auth/log') &&
      err instanceof ApiError &&
      (err.status === 401 || [40101, 40102, 40103].includes(err.code))
    ) {
      try {
        await refreshSession();
        return await oneShot(method, path, body, finalHeaders);
      } catch (refreshErr) {
        clearTokens();
        unauthorizedHandler();
        throw new ApiError(40102, '登录已过期，请重新登录', null, 401);
      }
    }
    throw err;
  }
}

export const api = {
  get: (path, params) => request('GET', params ? `${path}?${new URLSearchParams(clean(params))}` : path),
  post: (path, body, opts = {}) => request('POST', path, { ...opts, body }),
  put: (path, body, opts = {}) => request('PUT', path, { ...opts, body }),
  patch: (path, body, opts = {}) => request('PATCH', path, { ...opts, body }),
  del: (path, opts = {}) => request('DELETE', path, opts),
};

function clean(params) {
  const out = {};
  Object.entries(params || {}).forEach(([k, v]) => {
    if (v !== undefined && v !== null && v !== '') out[k] = v;
  });
  return out;
}

export async function download(path, filename) {
  const headers = {};
  if (accessToken) headers.Authorization = `Bearer ${accessToken}`;
  const res = await fetch(path, { headers });
  if (!res.ok) {
    let message = `下载失败（HTTP ${res.status}）`;
    try {
      const p = await res.json();
      message = p.message || message;
    } catch {
      /* ignore */
    }
    throw new ApiError(res.status, message, null, res.status);
  }
  const blob = await res.blob();
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename || 'export.csv';
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}
