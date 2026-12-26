// 发布前替换为已备案且配置在微信后台的请求域名。未配置时禁止发送凭证。
const endpoints = {
  develop: 'http://127.0.0.1:8000',
  trial: 'https://trial.canteen.invalid',
  release: 'https://canteen.invalid',
};
let env = 'release';
try {
  const version = wx.getAccountInfoSync().miniProgram.envVersion;
  if (Object.keys(endpoints).includes(version)) env = version;
} catch (err) {
  /* 无法确定环境时禁用调试入口 */
}
const isDev = env === 'develop';
const DEFAULT_BASE = endpoints[env];
const STORAGE_KEY = 'sc_base_url';

function getBaseUrl() {
  if (!isDev) return DEFAULT_BASE;
  try {
    return wx.getStorageSync(STORAGE_KEY) || DEFAULT_BASE;
  } catch (err) {
    return DEFAULT_BASE;
  }
}

function setBaseUrl(url) {
  const value = String(url || '')
    .trim()
    .replace(/\/+$/, '');
  if (!isDev || !/^https?:\/\/[^/]+/.test(value)) return;
  wx.setStorageSync(STORAGE_KEY, value);
}

function resetBaseUrl() {
  if (isDev) wx.removeStorageSync(STORAGE_KEY);
}

module.exports = { DEFAULT_BASE, isDev, getBaseUrl, setBaseUrl, resetBaseUrl };
