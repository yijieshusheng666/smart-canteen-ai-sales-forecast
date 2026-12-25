const { api } = require('../../utils/api.js');
const store = require('../../utils/store.js');
const { fmtDateTime, fmtTime, terminalId } = require('../../utils/util.js');

const QUEUE_KEY = 'sc_offline_pickups';
const LOG_KEY = 'sc_verify_log';
const OFFLINE_KEY = 'sc_offline_mode';

const LOG_META = {
  ok: { label: '成功', cls: 'green' },
  dup: { label: '重复', cls: 'amber' },
  fail: { label: '失败', cls: 'red' },
};

function loadJson(key) {
  try {
    const value = wx.getStorageSync(key);
    return Array.isArray(value) ? value : [];
  } catch (err) {
    return [];
  }
}

function saveJson(key, list) {
  wx.setStorageSync(key, list);
}

function logView(entry) {
  const meta = LOG_META[entry.kind] || LOG_META.fail;
  return {
    kind: entry.kind,
    code: entry.code,
    label: meta.label,
    cls: meta.cls,
    time: fmtDateTime(entry.at),
  };
}

Page({
  data: {
    code: '',
    offline: false,
    force: false,
    isAdmin: false,
    terminal: '',
    busy: false,
    result: null,
    log: [],
    queue: [],
  },

  onShow() {
    const tabBar = this.getTabBar();
    if (tabBar) tabBar.refresh('verify');
    if (!store.user()) {
      wx.reLaunch({ url: '/pages/login/index' });
      return;
    }
    this.setData({
      isAdmin: store.hasRole('CANTEEN_ADMIN'),
      terminal: terminalId(),
      offline: wx.getStorageSync(OFFLINE_KEY) === '1',
      log: loadJson(LOG_KEY).slice().reverse().map(logView),
      queue: loadJson(QUEUE_KEY).slice(-5).reverse(),
    });
  },

  onCode(e) {
    this.setData({ code: e.detail.value });
  },

  onOffline(e) {
    const on = e.detail.value;
    wx.setStorageSync(OFFLINE_KEY, on ? '1' : '0');
    this.setData({ offline: on });
    wx.showToast({ title: on ? '已切换为离线核销' : '已恢复在线核销', icon: 'none' });
  },

  onForceToggle(e) {
    this.setData({ force: e.detail.value });
  },

  pushLog(kind, code) {
    const log = loadJson(LOG_KEY);
    log.push({ kind, code, at: new Date().toISOString() });
    saveJson(LOG_KEY, log.slice(-10));
    this.setData({ log: log.slice().reverse().map(logView) });
  },

  onVerify() {
    this.verify(this.data.code, 'MANUAL');
  },

  onScan() {
    wx.scanCode({
      scanType: ['qrCode'],
      success: (res) => {
        this.verify(res.result, 'SCAN');
      },
      fail: () => {},
    });
  },

  async verify(raw, channel) {
    const code = String(raw || '').trim().toUpperCase();
    if (!code) {
      wx.showToast({ title: '请输入取餐码', icon: 'none' });
      return;
    }
    if (this.data.busy) return;

    if (this.data.offline) {
      const queue = loadJson(QUEUE_KEY);
      queue.push({ pickup_code: code, verified_at: new Date().toISOString() });
      saveJson(QUEUE_KEY, queue.slice(-500));
      this.setData({
        code: '',
        queue: queue.slice(-5).reverse(),
        result: {
          kind: 'ok',
          title: '已离线记录',
          lines: [`取餐码 ${code} 已暂存本机`, '请在恢复网络后同步'],
        },
      });
      this.pushLog('ok', code);
      return;
    }

    this.setData({ busy: true });
    try {
      const data = await api.post('/api/pickup/verify', {
        pickup_code: code,
        channel,
        force: this.data.force,
      }, { idempotent: true });
      this.setData({
        code: '',
        result: {
          kind: 'ok',
          title: '核销成功',
          lines: [
            `订单 ${data.order_no}`,
            `档口：${data.stall || '—'} · 状态：${data.status}`,
            `核销时间：${fmtDateTime(data.verified_at)}`,
          ],
        },
      });
      this.pushLog('ok', code);
    } catch (err) {
      if (err.code === 40901) {
        const d = err.data || {};
        this.setData({
          result: {
            kind: 'dup',
            title: '该取餐码已核销',
            lines: [
              `首次核销时间：${fmtDateTime(d.first_verified_at)}`,
              `档口：${d.stall || '—'}`,
            ],
          },
        });
        this.pushLog('dup', code);
      } else if (err.code === 42219 && this.data.isAdmin) {
        const d = err.data || {};
        this.lastCode = code;
        this.setData({
          result: {
            kind: 'fail',
            title: '不在取餐时段内',
            lines: [`取餐时段 ${d.slot || ''}（${fmtDateTime(d.slot_start)} - ${fmtTime(d.slot_end)}）`],
            canForce: true,
          },
        });
      } else {
        this.setData({
          result: { kind: 'fail', title: '核销失败', lines: [err.message || '未知错误'] },
        });
        this.pushLog('fail', code);
      }
    } finally {
      this.setData({ busy: false });
    }
  },

  async onForceVerify() {
    if (!this.lastCode || this.data.busy) return;
    this.setData({ busy: true });
    try {
      const data = await api.post('/api/pickup/verify', {
        pickup_code: this.lastCode,
        channel: 'MANUAL',
        force: true,
      }, { idempotent: true });
      this.setData({
        code: '',
        result: {
          kind: 'ok',
          title: '已授权核销',
          lines: [
            `订单 ${data.order_no} · 核销时间 ${fmtDateTime(data.verified_at)}`,
            '授权动作已记录审计日志',
          ],
        },
      });
      this.pushLog('ok', this.lastCode);
    } catch (err) {
      wx.showToast({ title: err.message || '授权核销失败', icon: 'none' });
    } finally {
      this.setData({ busy: false });
    }
  },

  async syncQueue() {
    const queue = loadJson(QUEUE_KEY);
    if (!queue.length) {
      wx.showToast({ title: '没有待同步记录', icon: 'none' });
      return;
    }
    if (this.data.busy) return;
    this.setData({ busy: true });
    try {
      const data = await api.post('/api/pickup/offline-sync', {
        terminal_id: terminalId(),
        records: queue.map((q) => ({ pickup_code: q.pickup_code, verified_at: q.verified_at })),
      }, { idempotent: true });
      const failed = data.failed || [];
      const failedCodes = new Set(failed.map((f) => f.pickup_code));
      const remaining = queue.filter((q) => failedCodes.has(q.pickup_code));
      saveJson(QUEUE_KEY, remaining);
      this.setData({
        queue: remaining.slice(-5).reverse(),
        result: {
          kind: failed.length ? 'dup' : 'ok',
          title: '离线记录同步完成',
          lines: [
            `成功 ${data.synced} 条 · 重复 ${data.duplicated} 条 · 失败 ${failed.length} 条`,
          ].concat(failed.map((f) => `${f.pickup_code}：${f.reason}`)),
        },
      });
    } catch (err) {
      wx.showToast({ title: err.message || '同步失败', icon: 'none' });
    } finally {
      this.setData({ busy: false });
    }
  },
});
