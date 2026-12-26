/** UI 基础组件与格式化工具。 */

export function esc(value) {
  return String(value ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

export const money = (n) => `¥${Number(n || 0).toFixed(2)}`;
export const num = (n) => Number(n || 0).toLocaleString('zh-CN');
export const pct = (ratio, digits = 1) =>
  ratio === null || ratio === undefined ? '—' : `${(Number(ratio) * 100).toFixed(digits)}%`;

export function fmtDate(iso) {
  if (!iso) return '—';
  return String(iso).slice(0, 10);
}

export function fmtDateTime(iso) {
  if (!iso) return '—';
  return String(iso).replace('T', ' ').slice(0, 16);
}

export function fmtTime(iso) {
  if (!iso) return '—';
  const m = String(iso).match(/T(\d{2}:\d{2})/);
  return m ? m[1] : String(iso);
}

export function todayISO(offset = 0) {
  const d = new Date();
  d.setDate(d.getDate() + offset);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

export function parseLocalDate(value) {
  if (!value) return null;
  if (value instanceof Date) return value;
  return new Date(`${String(value).slice(0, 10)}T00:00:00`);
}

export const MEAL_LABELS = { BREAKFAST: '早餐', LUNCH: '午餐', DINNER: '晚餐' };
export const mealLabel = (m) => MEAL_LABELS[m] || m || '';

/* 餐次按时间顺序排列：早餐 → 午餐 → 晚餐（后端按字母序返回） */
const MEAL_ORDER = { BREAKFAST: 0, LUNCH: 1, DINNER: 2 };
export const mealRank = (m) => MEAL_ORDER[m] ?? 9;
export const byMeal = (a, b) =>
  mealRank(a.menu?.meal_type ?? a.meal_type) - mealRank(b.menu?.meal_type ?? b.meal_type);

const STATUS_CLASS = {
  UNPAID: 'amber',
  PAID: 'blue',
  PREPARING: 'amber',
  READY: 'green',
  COMPLETED: 'green',
  REFUNDED: 'gray',
  CLOSED: 'gray',
  NO_SHOW: 'red',
  MENU_PUBLISHED: 'gray',
  ORDERING: 'green',
  CUTOFF: 'amber',
  FORECASTING: 'blue',
  SERVING: 'green',
  SETTLED: 'gray',
  REVIEWED: 'gray',
  SELLING: 'green',
  SOLD_OUT: 'red',
  OFF_SHELF: 'gray',
  SUCCESS: 'green',
  RUNNING: 'amber',
  FAILED: 'red',
  PENDING: 'amber',
  SUBMITTED: 'blue',
  APPROVED: 'green',
  PENDING_REVIEW: 'amber',
};

export const badgeClass = (status) => `badge badge-${STATUS_CLASS[status] || 'gray'}`;

export function statusBadge(status, label) {
  return `<span class="${badgeClass(status)}">${esc(label || status || '')}</span>`;
}

export function stars(score) {
  const v = Math.max(0, Math.min(5, Math.round(Number(score || 0))));
  const on = `<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="${STAR_PATH}"/></svg>`;
  const off = `<svg class="off" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round" aria-hidden="true"><path d="${STAR_PATH}"/></svg>`;
  return `<span class="stars" role="img" aria-label="${v} / 5 分">${on.repeat(v)}${off.repeat(5 - v)}</span>`;
}

/* 订单状态步骤条：待支付 → 备餐中 → 待取餐 → 已完成 */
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

export function orderSteps(status) {
  const states = ORDER_STEP_STATE[status];
  if (!states) return '';
  return `<ol class="steps">${ORDER_STEP_LABELS.map((label, i) => {
    const cls = states[i];
    const glyph = cls === 'failed' ? icon('close') : icon('check');
    return `<li class="step ${cls}"><span class="dot">${glyph}</span><span>${label}</span></li>`;
  }).join('')}</ol>`;
}

/* 环比徽标：▲ 13% 较上期。invert=true 时「涨」为负面（剩餐率、偏差等） */
export function delta(ratio, base = '较上期', invert = false) {
  if (ratio === null || ratio === undefined || Number.isNaN(Number(ratio))) return '';
  const v = Number(ratio);
  if (Math.abs(v) < 0.005)
    return `<span class="delta flat">持平<span class="base">${esc(base)}</span></span>`;
  const good = invert ? v < 0 : v > 0;
  return `<span class="delta ${good ? 'up' : 'down'}">${v > 0 ? '▲' : '▼'} ${Math.abs(v * 100).toFixed(1)}%<span class="base">${esc(base)}</span></span>`;
}

/* 步进器：数量为 0 时只显示 + 按钮 */
export function stepper(dishId, qty, { max = 99, attr = 'data-cart-act' } = {}) {
  if (qty <= 0) {
    return `<div class="qty"><button class="plus" ${attr}="plus" data-dish="${dishId}" aria-label="加入">${icon('plus')}</button></div>`;
  }
  return `<div class="qty">
    <button ${attr}="minus" data-dish="${dishId}" aria-label="减少">${icon('minus')}</button>
    <span>${qty}</span>
    <button class="plus" ${attr}="plus" data-dish="${dishId}" aria-label="增加" ${qty >= max ? 'disabled' : ''}>${icon('plus')}</button>
  </div>`;
}

const CAT_CLASS = { 盖饭: 'cat-rice', 汤面: 'cat-noodle', 轻食: 'cat-light', 甜品: 'cat-dessert' };
export const catClass = (cat) => CAT_CLASS[cat] || 'cat-other';

/* 菜品线性插画：统一 32 网格、1.5 描边、跟随字色，避免 emoji 风格割裂 */
const CAT_GLYPH = {
  盖饭: '<path d="M4.5 16h23a11.5 11.5 0 0 1-23 0Z"/><path d="M12.5 28h7"/><path d="M8 16a8 6.5 0 0 1 16 0"/><path d="M13 4.5c0 1.4 1.2 1.7 1.2 3"/><path d="M18 3.5c0 1.4 1.2 1.7 1.2 3"/>',
  汤面: '<path d="M4.5 16h23a11.5 11.5 0 0 1-23 0Z"/><path d="M12.5 28h7"/><path d="M8.5 12.5c1.5-1.6 3 1.6 4.5 0s3 1.6 4.5 0 3 1.6 4.5 0"/><path d="M19 4l6.5 7"/><path d="M22.5 3.5l5 5.5"/>',
  轻食: '<path d="M4.5 16h23a11.5 11.5 0 0 1-23 0Z"/><path d="M12.5 28h7"/><path d="M10.5 16c0-3.6 2.4-6 5.5-6 .4 3.6-1.6 6-5.5 6Z"/><path d="M16 16c.4-2.8 2.4-4.6 5-4.6.3 2.8-1.6 4.6-5 4.6Z"/>',
  甜品: '<path d="M7.5 15h17l-1.5 9.8a2.2 2.2 0 0 1-2.2 1.9H11.2a2.2 2.2 0 0 1-2.2-1.9L7.5 15Z"/><path d="M10 15a6 4.6 0 0 1 12 0"/><circle cx="16" cy="7.2" r="1.9"/><path d="M16 9.1V10"/>',
};
const CAT_GLYPH_DEFAULT =
  '<path d="M5.5 15h21v5.5a4.5 4.5 0 0 1-4.5 4.5h-12a4.5 4.5 0 0 1-4.5-4.5V15Z"/><path d="M5.5 15a3 3 0 0 1 3-3h15a3 3 0 0 1 3 3"/><path d="M13.5 12v-1.6h5V12"/><path d="M3 18h2.5M26.5 18H29"/>';

export function catGlyph(cat) {
  const path = CAT_GLYPH[cat] || CAT_GLYPH_DEFAULT;
  return `<span class="cat-glyph" aria-hidden="true"><svg viewBox="0 0 32 32" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round">${path}</svg></span>`;
}

const TOAST_ICON = { success: 'checkCircle', error: 'alert', warn: 'warning', info: 'info' };

export function toast(message, type = 'info', ms = 3600) {
  const root = document.getElementById('toast-root');
  const el = document.createElement('div');
  el.className = `toast ${type}`;
  el.setAttribute('role', type === 'error' ? 'alert' : 'status');
  el.innerHTML = `${icon(TOAST_ICON[type] || 'info')}<div class="t-msg">${esc(message)}</div>`;
  el.addEventListener('click', () => el.remove());
  root.appendChild(el);
  setTimeout(() => {
    el.style.transition = 'opacity .2s, transform .2s';
    el.style.opacity = '0';
    el.style.transform = 'translateX(10px)';
    setTimeout(() => el.remove(), 220);
  }, ms);
}

let modalSeq = 0;

export function openModal({
  title = '',
  body = '',
  footer = '',
  wide = false,
  onClose = null,
  closeOnBackdrop = true,
}) {
  const root = document.getElementById('modal-root');
  const id = `modal-${++modalSeq}`;
  const backdrop = document.createElement('div');
  backdrop.className = 'modal-backdrop';
  backdrop.id = id;
  backdrop.innerHTML = `
    <div class="modal ${wide ? 'wide' : ''}" role="dialog" aria-modal="true" aria-labelledby="${id}-title">
      <div class="modal-head">
        <h3 id="${id}-title">${esc(title)}</h3>
        <button class="modal-close" type="button" aria-label="关闭">${icon('close')}</button>
      </div>
      <div class="modal-body"></div>
      ${footer ? `<div class="modal-foot"></div>` : ''}
    </div>`;
  const bodyEl = backdrop.querySelector('.modal-body');
  if (typeof body === 'string') bodyEl.innerHTML = body;
  else if (body instanceof Node) bodyEl.appendChild(body);
  if (footer) {
    const foot = backdrop.querySelector('.modal-foot');
    if (typeof footer === 'string') foot.innerHTML = footer;
    else if (footer instanceof Node) foot.appendChild(footer);
  }
  document.body.style.overflow = 'hidden';

  const close = () => {
    if (!backdrop.isConnected) return;
    backdrop.remove();
    document.body.style.overflow = '';
    document.removeEventListener('keydown', onKey);
    if (onClose) onClose();
  };
  const onKey = (e) => {
    if (e.key === 'Escape') close();
  };
  document.addEventListener('keydown', onKey);
  backdrop.querySelector('.modal-close').addEventListener('click', close);
  if (closeOnBackdrop) {
    backdrop.addEventListener('mousedown', (e) => {
      if (e.target === backdrop) close();
    });
  }
  root.appendChild(backdrop);
  const focusable = backdrop.querySelector('input, select, textarea, button.btn');
  if (focusable) setTimeout(() => focusable.focus(), 30);
  return { root: backdrop, body: bodyEl, close };
}

export function confirmDialog({
  title = '请确认',
  message = '',
  confirmText = '确认',
  cancelText = '取消',
  danger = false,
}) {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (value) => {
      if (settled) return;
      settled = true;
      modal.close();
      resolve(value);
    };
    const modal = openModal({
      title,
      body: `<p class="muted pre-line">${esc(message)}</p>`,
      footer: `<button class="btn btn-ghost" data-act="cancel">${esc(cancelText)}</button>
               <button class="btn ${danger ? 'btn-danger' : ''}" data-act="ok">${esc(confirmText)}</button>`,
      onClose: () => finish(false),
    });
    modal.root.querySelector('[data-act="cancel"]').addEventListener('click', () => finish(false));
    modal.root.querySelector('[data-act="ok"]').addEventListener('click', () => finish(true));
  });
}

export function setBusy(button, busy, busyText = '处理中…') {
  if (!button) return;
  if (busy) {
    button.dataset.originalText = button.innerHTML;
    button.disabled = true;
    button.innerHTML = `<span class="spinner"></span>${esc(busyText)}`;
  } else {
    button.disabled = false;
    if (button.dataset.originalText) button.innerHTML = button.dataset.originalText;
  }
}

/* 空状态图标：沿用既有调用方传入的字符，映射到统一线性图标 */
const EMPTY_ICON = {
  空: 'inbox',
  单: 'orders',
  '!': 'alert',
  预: 'forecast',
  备: 'board',
  购: 'cart',
  库: 'box',
  营: 'leaf',
  用: 'users',
  模: 'cpu',
  盾: 'shield',
  星: 'star',
  '✓': 'checkCircle',
  查: 'search',
};

export function emptyState(title, sub = '', glyph = '空') {
  return `<div class="empty"><div class="icon">${icon(EMPTY_ICON[glyph] || 'inbox')}</div><b>${esc(title)}</b>${sub ? `<span>${esc(sub)}</span>` : ''}</div>`;
}

const STAR_PATH = 'm12 3 2.7 5.6 6.1.9-4.4 4.3 1 6.1-5.4-2.9-5.4 2.9 1-6.1-4.4-4.3 6.1-.9L12 3Z';

export const ICONS = {
  bell: '<path d="M3 17h18l-2-3V9A7 7 0 0 0 5 9v5zM10 20q2 3 4 0"/>',
  settings:
    '<circle cx="12" cy="12" r="3"/><path d="M10 2h4l1 3 3-1 2 3-2 3 4 1v3l-4 1 2 3-2 2-3-1-1 3h-4l-1-3-3 1-2-2 2-3-4-1v-3l4-1-2-3 2-3 3 1z"/>',
  cutlery: '<path d="M3 3v7q3 4 6 0V3M6 3v18M19 21V3q-6 5-4 11h4"/>',
  calendar: '<rect x="3" y="5" width="18" height="16" rx="2"/><path d="M7 2v6M17 2v6M3 11h18"/>',
  pulse: '<path d="M2 12h5l4-10 4 19 3-9h4"/>',
  comment: '<path d="M3 4h18v14H8l-5 4z"/>',
  menu: '<path d="M4 11h16a8 8 0 0 1-16 0Z"/><path d="M8 20h8"/><path d="M9 7c0-1.5 1-2 1-3"/><path d="M13 7c0-1.5 1-2 1-3"/>',
  orders: '<path d="M6 3h12v18l-3-2-3 2-3-2-3 2V3Z"/><path d="M9 8h6"/><path d="M9 12h6"/>',
  board:
    '<rect x="4" y="4" width="16" height="16" rx="2"/><path d="M8 9h8"/><path d="M8 13h5"/><path d="M8 17h3"/>',
  scan: '<path d="M4 8V5a1 1 0 0 1 1-1h3"/><path d="M16 4h3a1 1 0 0 1 1 1v3"/><path d="M20 16v3a1 1 0 0 1-1 1h-3"/><path d="M8 20H5a1 1 0 0 1-1-1v-3"/><path d="M7 12h10"/>',
  forecast: '<path d="M4 18 10 12l4 4 6-8"/><path d="M16 8h4v4"/>',
  report:
    '<rect x="4" y="12" width="3" height="8" rx="1"/><rect x="10.5" y="7" width="3" height="13" rx="1"/><rect x="17" y="4" width="3" height="16" rx="1"/>',
  money: '<circle cx="12" cy="12" r="8"/><path d="M12 8v8"/><path d="M9.5 10h5"/><path d="M9.5 13h5"/>',
  star: '<path d="m12 3 2.7 5.6 6.1.9-4.4 4.3 1 6.1-5.4-2.9-5.4 2.9 1-6.1-4.4-4.3 6.1-.9L12 3Z"/>',
  box: '<path d="M4 8 12 4l8 4-8 4-8-4Z"/><path d="M4 8v8l8 4 8-4V8"/><path d="M12 12v8"/>',
  leaf: '<path d="M20 4c-8 0-14 4-14 10a6 6 0 0 0 6 6c6 0 8-6 8-16Z"/><path d="M4 20c2-6 6-9 12-11"/>',
  users:
    '<circle cx="9" cy="8" r="3"/><path d="M3 20a6 6 0 0 1 12 0"/><path d="M16 5a3 3 0 0 1 0 6"/><path d="M18 20a5 5 0 0 0-3-4.6"/>',
  cpu: '<rect x="7" y="7" width="10" height="10" rx="1.5"/><path d="M9 3v3M15 3v3M9 18v3M15 18v3M3 9h3M3 15h3M18 9h3M18 15h3"/>',
  shield: '<path d="M12 3 5 6v6c0 4.4 3 7.4 7 9 4-1.6 7-4.6 7-9V6l-7-3Z"/><path d="m9.5 12 1.8 1.8L15 10"/>',
  logout: '<path d="M9 5H5v14h4"/><path d="M15 8l4 4-4 4"/><path d="M19 12H9"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  minus: '<path d="M5 12h14"/>',
  refresh: '<path d="M20 11a8 8 0 1 0-.7 4"/><path d="M20 4v7h-7"/>',
  check: '<path d="m5 12 4 4L19 6"/>',
  print: '<path d="M6 9V4h12v5"/><rect x="4" y="9" width="16" height="7" rx="2"/><path d="M8 16h8v4H8z"/>',
  close: '<path d="M6 6l12 12M18 6 6 18"/>',
  search: '<circle cx="11" cy="11" r="6.5"/><path d="m16 16 4.5 4.5"/>',
  filter: '<path d="M4 6h16"/><path d="M7 12h10"/><path d="M10 18h4"/>',
  download: '<path d="M12 4v10"/><path d="m8 10.5 4 4 4-4"/><path d="M5 19h14"/>',
  edit: '<path d="M4.5 19.5h4L19 9a2.1 2.1 0 0 0-3-3L5.5 16.5l-1 3Z"/><path d="m14.5 6.5 3 3"/>',
  trash:
    '<path d="M4.5 7h15"/><path d="M9.5 7V5h5v2"/><path d="M6.5 7l.8 11.2a1.5 1.5 0 0 0 1.5 1.3h6.4a1.5 1.5 0 0 0 1.5-1.3L17.5 7"/>',
  chevronRight: '<path d="m9 6 6 6-6 6"/>',
  chevronLeft: '<path d="m15 6-6 6 6 6"/>',
  chevronDown: '<path d="m6 9 6 6 6-6"/>',
  arrowRight: '<path d="M5 12h14"/><path d="m13 6 6 6-6 6"/>',
  clock: '<circle cx="12" cy="12" r="8.5"/><path d="M12 7.5V12l3 2"/>',
  user: '<circle cx="12" cy="8" r="3.5"/><path d="M5 20a7 7 0 0 1 14 0"/>',
  info: '<circle cx="12" cy="12" r="8.5"/><path d="M12 11v5"/><path d="M12 8v.5"/>',
  alert: '<circle cx="12" cy="12" r="8.5"/><path d="M12 7.5v5"/><path d="M12 16v.5"/>',
  warning: '<path d="M12 4.5 21 19.5H3L12 4.5Z"/><path d="M12 10v4"/><path d="M12 17v.5"/>',
  checkCircle: '<circle cx="12" cy="12" r="8.5"/><path d="m8.5 12 2.5 2.5 4.5-5"/>',
  inbox:
    '<path d="M3.5 13.5 6 5.5h12l2.5 8v5a1.5 1.5 0 0 1-1.5 1.5H5a1.5 1.5 0 0 1-1.5-1.5v-5Z"/><path d="M3.5 13.5H8l1.2 2.5h5.6l1.2-2.5h4.5"/>',
  cart: '<path d="M3.5 4.5h2.2l2.3 10.2a1.5 1.5 0 0 0 1.5 1.2h7.6a1.5 1.5 0 0 0 1.5-1.2l1.5-7H7"/><circle cx="10" cy="20" r="1.2"/><circle cx="17.5" cy="20" r="1.2"/>',
  flame:
    '<path d="M12 3c1 3.2 4.5 5 4.5 9.2A4.5 4.5 0 0 1 12 16.7a4.5 4.5 0 0 1-4.5-4.5c0-1.7.8-2.8 1.6-3.7.3 1.2.9 1.8 1.6 2C10.4 8 10.8 5 12 3Z"/><path d="M7.6 15.5A6.4 6.4 0 0 0 12 21a6.4 6.4 0 0 0 4.4-5.5"/>',
  bag: '<path d="M5 8h14l-1 12a1.5 1.5 0 0 1-1.5 1.4h-9A1.5 1.5 0 0 1 6 20L5 8Z"/><path d="M9 8V6.5a3 3 0 0 1 6 0V8"/>',
  timer: '<circle cx="12" cy="13.5" r="7"/><path d="M12 9.5v4l2.5 1.5"/><path d="M9.5 3h5"/>',
  trendUp: '<path d="M4 17 10 11l3.5 3.5L20 7"/><path d="M15 7h5v5"/>',
  trendDown: '<path d="M4 7 10 13l3.5-3.5L20 17"/><path d="M15 17h5v-5"/>',
  store:
    '<path d="M4 9.5 5.5 4h13L20 9.5"/><path d="M4 9.5a2.6 2.6 0 0 0 5.2 0 2.6 2.6 0 0 0 5.6 0 2.6 2.6 0 0 0 5.2 0"/><path d="M5.5 11.5V20h13v-8.5"/><path d="M10 20v-5h4v5"/>',
};

export function icon(name, cls = '') {
  const path = ICONS[name] || ICONS.board;
  return `<svg class="${cls}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${path}</svg>`;
}

export function renderPager(container, page, total, size, onChange) {
  const pages = Math.max(1, Math.ceil(total / size));
  container.innerHTML = `
    <span class="small muted">共 ${total} 条 · 第 ${page}/${pages} 页</span>
    <button class="btn btn-ghost btn-sm" data-p="prev" ${page <= 1 ? 'disabled' : ''}>上一页</button>
    <button class="btn btn-ghost btn-sm" data-p="next" ${page >= pages ? 'disabled' : ''}>下一页</button>`;
  container.querySelector('[data-p="prev"]').addEventListener('click', () => {
    if (page > 1) onChange(page - 1);
  });
  container.querySelector('[data-p="next"]').addEventListener('click', () => {
    if (page < pages) onChange(page + 1);
  });
}

export function debounce(fn, wait = 300) {
  let t;
  return (...args) => {
    clearTimeout(t);
    t = setTimeout(() => fn(...args), wait);
  };
}

export function chartBars(rows, valueKey, labelKey, todayLabel = '', secondKey = '') {
  const dual = Boolean(secondKey);
  const max = Math.max(
    1,
    ...rows.map((r) => Math.max(Number(r[valueKey] || 0), dual ? Number(r[secondKey] || 0) : 0)),
  );
  const fmt = (v) => (v >= 1000 ? (v / 1000).toFixed(1) + 'k' : v);
  return `<div class="chart ${dual ? 'dual' : ''}">${rows
    .map((r) => {
      const v = Number(r[valueKey] || 0);
      const h = Math.max(2, Math.round((v / max) * 100));
      const isToday = todayLabel && r[labelKey] === todayLabel;
      const tip = dual
        ? `${r[labelKey]}｜实际 ${v} · 预测 ${Number(r[secondKey] || 0)}`
        : `${r[labelKey]}：${v}`;
      return `<div class="chart-col ${isToday ? 'today' : ''}" title="${esc(tip)}">
      <span class="chart-value">${fmt(v)}</span>
      <div class="chart-track">
        <div class="chart-bar actual" style="height:${h}%"></div>
        ${dual ? `<div class="chart-bar pred" style="height:${Math.max(2, Math.round((Number(r[secondKey] || 0) / max) * 100))}%"></div>` : ''}
      </div>
      <span class="chart-label">${esc(String(r[labelKey] || '').slice(5) || r[labelKey])}</span>
    </div>`;
    })
    .join('')}</div>`;
}

export function chartLegend(items) {
  return `<div class="chart-legend">${items.map(([label, color]) => `<span><i style="background:${color}"></i>${esc(label)}</span>`).join('')}</div>`;
}
