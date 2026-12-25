/** 格式化与展示工具（小程序端）。 */

const MEAL_LABELS = { BREAKFAST: '早餐', LUNCH: '午餐', DINNER: '晚餐' };
const MEAL_ORDER = { BREAKFAST: 0, LUNCH: 1, DINNER: 2 };

const STATUS_CLASS = {
  UNPAID: 'amber', PAID: 'blue', PREPARING: 'amber', READY: 'green', COMPLETED: 'green',
  REFUNDED: 'gray', CLOSED: 'gray', NO_SHOW: 'red',
  MENU_PUBLISHED: 'gray', ORDERING: 'green', CUTOFF: 'amber', FORECASTING: 'blue',
  SERVING: 'green', SETTLED: 'gray', REVIEWED: 'gray',
  SELLING: 'green', SOLD_OUT: 'red', OFF_SHELF: 'gray',
  SUCCESS: 'green', RUNNING: 'amber', FAILED: 'red', PENDING: 'amber', SUBMITTED: 'blue',
  APPROVED: 'green', PENDING_REVIEW: 'amber',
};

const ORDER_STEP_LABELS = ['待支付', '备餐中', '待取餐', '已完成'];
const ORDER_STEP_STATE = {
  UNPAID: ['current', '', '', ''],
  PAID: ['done', 'current', '', ''],
  PREPARING: ['done', 'current', '', ''],
  READY: ['done', 'done', 'current', ''],
  COMPLETED: ['done', 'done', 'done', 'done'],
  REFUNDED: ['done', 'failed', '', ''],
  CLOSED: ['failed', '', '', ''],
  NO_SHOW: ['done', 'done', 'failed', ''],
};

const CAT_ICON = { '盖饭': 'rice', '汤面': 'noodle', '轻食': 'light', '甜品': 'dessert' };

function money(n) {
  return Number(n || 0).toFixed(2);
}

function num(n) {
  const v = Math.round(Number(n || 0));
  return String(v).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
}

function fmtDate(iso) {
  return iso ? String(iso).slice(0, 10) : '—';
}

function fmtDateTime(iso) {
  return iso ? String(iso).replace('T', ' ').slice(0, 16) : '—';
}

function fmtTime(iso) {
  if (!iso) return '—';
  const m = String(iso).match(/T(\d{2}:\d{2})/);
  return m ? m[1] : String(iso);
}

function todayISO(offset = 0) {
  const d = new Date();
  d.setDate(d.getDate() + offset);
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${d.getFullYear()}-${m}-${day}`;
}

function mealLabel(type) {
  return MEAL_LABELS[type] || type || '';
}

function mealRank(type) {
  return MEAL_ORDER[type] === undefined ? 9 : MEAL_ORDER[type];
}

function byMeal(a, b) {
  return mealRank(a.menu ? a.menu.meal_type : a.meal_type)
    - mealRank(b.menu ? b.menu.meal_type : b.meal_type);
}

function statusClass(status) {
  return STATUS_CLASS[status] || 'gray';
}

function orderSteps(status) {
  const states = ORDER_STEP_STATE[status];
  if (!states) return [];
  return ORDER_STEP_LABELS.map((label, i) => ({ label, state: states[i] }));
}

function countdown(iso) {
  const diff = new Date(iso).getTime() - Date.now();
  if (diff <= 0) return '已结束';
  const h = Math.floor(diff / 3600000);
  const m = Math.floor((diff % 3600000) / 60000);
  return h > 0 ? `${h} 小时 ${m} 分` : `${m} 分钟`;
}

function mmss(ms) {
  const left = Math.max(0, ms);
  const m = String(Math.floor(left / 60000)).padStart(2, '0');
  const s = String(Math.floor((left % 60000) / 1000)).padStart(2, '0');
  return `${m}:${s}`;
}

function icon(name, variant = '') {
  return `/assets/icons/${name}${variant}.svg`;
}

function catIcon(category) {
  return `/assets/cat/${CAT_ICON[category] || 'other'}.svg`;
}

function catClass(category) {
  return `cat-${CAT_ICON[category] || 'other'}`;
}

function terminalId() {
  const KEY = 'sc_terminal_id';
  let id = wx.getStorageSync(KEY);
  if (!id) {
    id = `TERM-${Math.random().toString(36).slice(2, 8).toUpperCase()}`;
    wx.setStorageSync(KEY, id);
  }
  return id;
}

module.exports = {
  money, num, fmtDate, fmtDateTime, fmtTime, todayISO, mealLabel, mealRank, byMeal,
  statusClass, orderSteps, countdown, mmss, icon, catIcon, catClass, terminalId,
  MEAL_LABELS,
};
