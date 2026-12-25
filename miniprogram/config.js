/** 后端服务地址。开发阶段在微信开发者工具中勾选「不校验合法域名」即可直连本机服务。 */

const STORAGE_KEY = 'sc_base_url';
const DEFAULT_BASE = 'http://127.0.0.1:8000';

function normalize(url) {
  return String(url || '').trim().replace(/\/+$/, '');
}

function getBaseUrl() {
  try {
    return normalize(wx.getStorageSync(STORAGE_KEY)) || DEFAULT_BASE;
  } catch (err) {
    return DEFAULT_BASE;
  }
}

function setBaseUrl(url) {
  wx.setStorageSync(STORAGE_KEY, normalize(url));
}

function resetBaseUrl() {
  wx.removeStorageSync(STORAGE_KEY);
}

module.exports = { DEFAULT_BASE, getBaseUrl, setBaseUrl, resetBaseUrl };
