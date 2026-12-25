import { api, clearTokens, hasSession, onUnauthorized, setTokens, download } from './api.js';
import { state, clearCart } from './state.js';
import { esc, toast, icon, openModal, setBusy } from './ui.js';

import { renderMenu, renderOrders } from './views/diner.js';
import { renderPrepBoard, renderVerify } from './views/prep.js';
import { renderAdminMenu } from './views/admin_menu.js';
import { renderAdminForecast } from './views/admin_forecast.js';
import { renderAdminReport } from './views/admin_report.js';
import { renderAdminOrders } from './views/admin_orders.js';
import { renderAdminReconcile } from './views/admin_reconcile.js';
import { renderAdminReviews } from './views/admin_reviews.js';
import { renderInventory } from './views/store.js';
import { renderNutrition } from './views/nutrition.js';
import { renderSysUsers, renderSysModels, renderSysAudit } from './views/sys.js';

const NAV = [
  { key: 'menu', label: '今日点餐', icon: 'menu', group: '点餐', roles: ['DINER'], render: renderMenu, subtitle: '选时段 · 加菜品 · 提前锁定' },
  { key: 'orders', label: '我的订单', icon: 'orders', group: '点餐', roles: ['DINER'], render: renderOrders, subtitle: '取餐码、退款与评价' },

  { key: 'prep-board', label: '备餐看板', icon: 'board', group: '档口', roles: ['PREP'], render: renderPrepBoard, subtitle: '大字备餐单 · 上架与剩餐登记' },
  { key: 'verify', label: '取餐核销', icon: 'scan', group: '档口', roles: ['PREP', 'CANTEEN_ADMIN'], render: renderVerify, subtitle: '扫码或输入八位取餐码' },

  { key: 'admin-menu', label: '菜单排期', icon: 'menu', group: '食堂运营', roles: ['CANTEEN_ADMIN'], render: renderAdminMenu, subtitle: '编排菜单、价格与计划份数' },
  { key: 'admin-forecast', label: '预测与备餐', icon: 'forecast', group: '食堂运营', roles: ['CANTEEN_ADMIN'], render: renderAdminForecast, subtitle: '特征快照 · 模型推理 · 人工修正' },
  { key: 'admin-report', label: '经营报表', icon: 'report', group: '食堂运营', roles: ['CANTEEN_ADMIN', 'PREP', 'STOREKEEPER', 'NUTRITIONIST', 'SYS_ADMIN'], render: renderAdminReport, subtitle: '销量、剩餐、预测偏差与准时取餐率' },
  { key: 'admin-orders', label: '订单管理', icon: 'orders', group: '食堂运营', roles: ['CANTEEN_ADMIN'], render: renderAdminOrders, subtitle: '本食堂订单与退款处理' },
  { key: 'admin-reconcile', label: '对账', icon: 'money', group: '食堂运营', roles: ['CANTEEN_ADMIN'], render: renderAdminReconcile, subtitle: '渠道流水与订单双向比对' },
  { key: 'admin-reviews', label: '评价处理', icon: 'star', group: '食堂运营', roles: ['CANTEEN_ADMIN'], render: renderAdminReviews, subtitle: '按菜品汇总与回复' },

  { key: 'inventory', label: '库存与采购', icon: 'box', group: '仓储采购', roles: ['STOREKEEPER'], render: renderInventory, subtitle: '批次库存、领料出库与采购建议' },

  { key: 'nutrition', label: '营养标签', icon: 'leaf', group: '营养管理', roles: ['NUTRITIONIST'], render: renderNutrition, subtitle: '配方 · 营养计算 · 过敏原' },

  { key: 'sys-users', label: '用户与角色', icon: 'users', group: '系统管理', roles: ['SYS_ADMIN'], render: renderSysUsers, subtitle: '角色授权与数据范围' },
  { key: 'sys-models', label: '模型版本', icon: 'cpu', group: '系统管理', roles: ['SYS_ADMIN'], render: renderSysModels, subtitle: '版本管理与回滚' },
  { key: 'sys-audit', label: '审计日志', icon: 'shield', group: '系统管理', roles: ['SYS_ADMIN'], render: renderSysAudit, subtitle: '敏感操作全链路留痕' },
];

const ROLE_NAMES = {
  DINER: '就餐者', PREP: '备餐员', CANTEEN_ADMIN: '食堂管理员',
  STOREKEEPER: '库管采购员', NUTRITIONIST: '营养师', SYS_ADMIN: '系统管理员',
  FORECAST_ENGINE: '预测引擎',
};

const app = document.getElementById('app');
let routeBound = false;
let idleTimer = null;
let clockTimer = null;

const ctx = {
  state,
  navigate,
  refreshUser: loadMe,
  logout: () => doLogout(true),
  clearCart,
};

onUnauthorized(() => {
  toast('登录已过期，请重新登录', 'warn');
  doLogout(false);
});

window.addEventListener('unhandledrejection', (e) => {
  console.error(e.reason);
});

/* ------------------------------------------------------------------ */
/* 登录                                                                */
/* ------------------------------------------------------------------ */
const DEMO_ACCOUNTS = [
  ['diner01', '就餐者 · 张同学'],
  ['manager01', '食堂管理员'],
  ['prep01', '备餐员 · 王师傅'],
  ['store01', '库管采购员'],
  ['nutri01', '营养师'],
  ['sys01', '系统管理员'],
];

function renderLogin(message = '') {
  if (clockTimer) { clearInterval(clockTimer); clockTimer = null; }
  app.className = 'app-root';
  app.innerHTML = `
    <div class="login-page">
      <section class="login-hero">
        <div class="login-brand">
          <div class="login-logo">智</div>
          <div class="login-brand-text">
            <strong>智膳 · SMART-CANTEEN</strong>
            <span>预测 · 预订 · 备餐 · 核销 · 复盘</span>
          </div>
          <span class="spacer"></span>
          <span class="login-tag">DEMO · V1.0</span>
        </div>
        <div class="login-copy">
          <div class="eyebrow">AI SALES FORECASTING</div>
          <h1>让每一份备餐<br />都<em>刚刚好</em></h1>
          <p>以校园一卡通流水为数据基础，预测次日分菜品销量，把需求前移到开餐之前。热门菜不再售罄，冷门菜不再浪费。</p>
        </div>
        <div class="login-points">
          <div class="login-point"><b>±15%</b><span>备餐量偏差目标</span></div>
          <div class="login-point"><b>80%</b><span>预测置信区间</span></div>
          <div class="login-point"><b>3 步</b><span>完成一次预订</span></div>
        </div>
      </section>
      <section class="login-panel">
        <div class="login-card">
          <h2>校园统一身份登录</h2>
          <p class="sub">首次登录需绑定手机号，角色由管理员按岗位授予。</p>
          ${message ? `<div class="verify-result fail mb-16"><h4>${icon('alert')}登录提示</h4><div>${esc(message)}</div></div>` : ''}
          <form id="login-form" autocomplete="off">
            <div class="field">
              <label for="campus-uid">校园账号</label>
              <input class="input" id="campus-uid" name="campus_uid" placeholder="例如 diner01" required />
            </div>
            <div class="field">
              <label for="password">密码</label>
              <input class="input" id="password" name="password" type="password" placeholder="演示密码 123456" required />
            </div>
            <button class="btn btn-lg btn-block" id="login-btn" type="submit">登录</button>
          </form>
          <div class="demo-accounts">
            <h4>演示账号（密码均为 123456）</h4>
            <div class="demo-grid">
              ${DEMO_ACCOUNTS.map(([uid, label]) => `
                <button type="button" class="demo-chip" data-uid="${esc(uid)}">
                  <b>${esc(uid)}</b><span>${esc(label)}</span>
                </button>`).join('')}
            </div>
          </div>
          <div class="login-footnote">系统对接校园统一身份认证；演示环境使用本地账号模拟。预测结果仅作为备餐参考，不构成经营强制指令。</div>
        </div>
      </section>
    </div>`;

  const form = document.getElementById('login-form');
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const btn = document.getElementById('login-btn');
    setBusy(btn, true, '登录中…');
    try {
      const data = await api.post('/api/auth/login', {
        campus_uid: form.campus_uid.value.trim(),
        password: form.password.value,
      });
      setTokens(data.access_token, data.refresh_token);
      if (data.must_bind_phone) {
        renderBindPhone(data.user);
        return;
      }
      state.user = data.user;
      await bootApp();
    } catch (err) {
      toast(err.message || '登录失败', 'error');
    } finally {
      setBusy(btn, false);
    }
  });
  document.querySelectorAll('.demo-chip').forEach((chip) => {
    chip.addEventListener('click', () => {
      form.campus_uid.value = chip.dataset.uid;
      form.password.value = '123456';
      form.password.focus();
    });
  });
}

function renderBindPhone(user) {
  app.innerHTML = `
    <div class="login-page">
      <section class="login-hero">
        <div class="login-brand">
          <div class="login-logo">智</div>
          <div class="login-brand-text"><strong>智膳 · SMART-CANTEEN</strong><span>账号安全</span></div>
          <span class="spacer"></span>
          <span class="login-tag">DEMO · V1.0</span>
        </div>
        <div class="login-copy">
          <div class="eyebrow">PHONE BINDING</div>
          <h1>首次登录<br />绑定<em>手机号</em></h1>
          <p>手机号用于取餐提醒与账号找回。绑定后不可重复修改，如需变更请联系系统管理员。</p>
        </div>
        <div class="login-points">
          <div class="login-point"><b>加密</b><span>手机号展示脱敏</span></div>
          <div class="login-point"><b>唯一</b><span>一个手机号仅绑定一个账号</span></div>
        </div>
      </section>
      <section class="login-panel">
        <div class="login-card">
          <h2>绑定手机号</h2>
          <p class="sub">${esc(user.nickname || user.campus_uid)}，欢迎首次登录。</p>
          <form id="bind-form">
            <div class="field">
              <label for="phone">手机号</label>
              <input class="input" id="phone" placeholder="请输入 11 位手机号" maxlength="11" required />
              <span class="hint">校园统一身份认证已通过，仅需完成联系方式绑定。</span>
            </div>
            <button class="btn btn-lg btn-block" id="bind-btn" type="submit">绑定并进入系统</button>
          </form>
          <div class="login-footnote"><button class="btn-link" id="back-login">返回登录</button></div>
        </div>
      </section>
    </div>`;
  document.getElementById('bind-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const btn = document.getElementById('bind-btn');
    setBusy(btn, true, '绑定中…');
    try {
      const data = await api.post('/api/auth/bind-phone', { phone: document.getElementById('phone').value.trim() });
      state.user = data.user;
      toast('手机号绑定成功', 'success');
      await bootApp();
    } catch (err) {
      toast(err.message || '绑定失败', 'error');
    } finally {
      setBusy(btn, false);
    }
  });
  document.getElementById('back-login').addEventListener('click', () => {
    clearTokens();
    renderLogin();
  });
}

/* ------------------------------------------------------------------ */
/* 应用骨架                                                            */
/* ------------------------------------------------------------------ */
function allowedNav() {
  const roles = state.user?.roles || [];
  return NAV.filter((n) => n.roles.some((r) => roles.includes(r)));
}

function defaultKey(nav = allowedNav()) {
  const preferred = [
    ['CANTEEN_ADMIN', 'admin-menu'],
    ['PREP', 'prep-board'],
    ['STOREKEEPER', 'inventory'],
    ['NUTRITIONIST', 'nutrition'],
    ['SYS_ADMIN', 'sys-users'],
    ['DINER', 'menu'],
  ];
  const roles = state.user?.roles || [];
  for (const [role, key] of preferred) {
    if (roles.includes(role) && nav.some((n) => n.key === key)) return key;
  }
  return nav[0]?.key || '';
}

function roleText() {
  return (state.user?.role_labels || []).join(' / ') || '—';
}

function renderShell() {
  const nav = allowedNav();
  if (!nav.length) {
    renderLogin('当前账号未授予任何业务角色，请联系系统管理员。');
    return;
  }
  const initial = (state.user.nickname || state.user.campus_uid || '?').slice(0, 1);
  let lastGroup = '';
  const navHtml = nav.map((n) => {
    const group = n.group !== lastGroup ? `<div class="nav-group-label">${esc(n.group)}</div>` : '';
    lastGroup = n.group;
    return `${group}<a class="nav-item" href="#/${n.key}" data-key="${n.key}">${icon(n.icon)}<span>${esc(n.label)}</span></a>`;
  }).join('');

  app.innerHTML = `
    <div class="app-shell">
      <aside class="sidebar">
        <div class="brand">
          <div class="brand-mark">智</div>
          <div>
            <div class="brand-name">智膳</div>
            <div class="brand-sub">SMART-CANTEEN</div>
          </div>
        </div>
        <div class="role-switch">
          <strong>${esc(roleText())}</strong>
          ${state.user.canteen_id ? '本食堂数据范围' : '平台数据范围'}
        </div>
        <nav class="nav">${navHtml}</nav>
        <div class="sidebar-foot">预测—预订—备餐—核销—复盘<br />V1.0 · 演示环境</div>
      </aside>
      <div class="main">
        <header class="topbar">
          <div class="topbar-title">
            <span class="crumb" id="page-group"></span>
            <span class="sep">/</span>
            <b id="page-title">—</b>
          </div>
          <div class="topbar-spacer"></div>
          <div class="topbar-clock" id="clock"></div>
          <div class="user-chip" title="${esc(roleText())}">
            <div class="avatar">${esc(initial)}</div>
            <div>
              <div class="name">${esc(state.user.nickname || state.user.campus_uid)}</div>
              <div class="role">${esc(roleText())}</div>
            </div>
            <button class="btn-icon" id="logout-btn" title="退出登录" aria-label="退出登录">${icon('logout')}</button>
          </div>
        </header>
        <div class="content-wrap"><main class="content" id="view-root"></main></div>
      </div>
    </div>`;

  document.getElementById('logout-btn').addEventListener('click', () => doLogout(true));
  document.querySelectorAll('.nav-item').forEach((a) => {
    a.addEventListener('click', (e) => {
      e.preventDefault();
      navigate(a.dataset.key);
    });
  });
  startClock();
  resetIdle();
  if (!routeBound) {
    routeBound = true;
    window.addEventListener('hashchange', () => renderRoute());
  }
  renderRoute(true);
}

function startClock() {
  if (clockTimer) clearInterval(clockTimer);
  const tick = () => {
    const el = document.getElementById('clock');
    if (!el) return;
    const d = new Date();
    const week = '日一二三四五六'[d.getDay()];
    el.textContent = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')} 周${week} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
  };
  tick();
  clockTimer = setInterval(tick, 30000);
}

async function renderRoute() {
  if (!state.user) return;
  const nav = allowedNav();
  if (!nav.length) return;
  let key = location.hash.replace(/^#\/?/, '');
  let item = nav.find((n) => n.key === key);
  if (!item) {
    key = defaultKey(nav);
    history.replaceState(null, '', `#/${key}`);
    item = nav.find((n) => n.key === key);
  }
  if (!item) return;
  state.route = key;
  document.querySelectorAll('.nav-item').forEach((a) => a.classList.toggle('active', a.dataset.key === key));
  const titleEl = document.getElementById('page-title');
  const groupEl = document.getElementById('page-group');
  if (titleEl) titleEl.textContent = item.label;
  if (groupEl) groupEl.textContent = item.group || '';
  const root = document.getElementById('view-root');
  if (!root) return;
  root.innerHTML = viewSkeleton();
  root.classList.remove('view-enter');
  void root.offsetWidth;
  root.classList.add('view-enter');
  try {
    await item.render(root, ctx);
  } catch (err) {
    console.error(err);
    root.innerHTML = `<div class="empty"><div class="icon">!</div><b>页面加载失败</b><span>${esc(err.message || '请稍后重试')}</span></div>`;
    toast(err.message || '加载失败', 'error');
  }
}

function viewSkeleton() {
  return `<div class="stack">
    <div class="skeleton" style="height:32px;width:240px"></div>
    <div class="skeleton" style="height:96px"></div>
    <div class="grid grid-3">
      <div class="skeleton" style="height:144px"></div>
      <div class="skeleton" style="height:144px"></div>
      <div class="skeleton" style="height:144px"></div>
    </div>
  </div>`;
}

function navigate(key) {
  if (!state.user) return;
  const target = `#/${key}`;
  if (location.hash === target) renderRoute();
  else location.hash = target;
}

/* ------------------------------------------------------------------ */
/* 会话生命周期                                                        */
/* ------------------------------------------------------------------ */
async function bootApp() {
  const data = await api.get('/api/canteens');
  state.canteens = data.canteens || [];
  const saved = Number(localStorage.getItem('sc_canteen'));
  state.canteenId = state.user.canteen_id
    || (state.canteens.find((c) => c.id === saved)?.id)
    || state.canteens[0]?.id
    || null;
  if (state.canteenId) localStorage.setItem('sc_canteen', String(state.canteenId));
  renderShell();
}

async function init() {
  if (!hasSession()) {
    renderLogin();
    return;
  }
  try {
    const data = await api.get('/api/auth/me');
    state.user = data.user;
    await bootApp();
  } catch (err) {
    clearTokens();
    renderLogin('');
  }
}

async function loadMe() {
  const data = await api.get('/api/auth/me');
  state.user = data.user;
  return data.user;
}

function doLogout(showToast = true) {
  clearTokens();
  state.user = null;
  state.cart = [];
  clearCart();
  if (idleTimer) clearTimeout(idleTimer);
  if (showToast) toast('已退出登录', 'info');
  renderLogin();
}

function resetIdle() {
  if (!state.user) return;
  clearTimeout(idleTimer);
  idleTimer = setTimeout(() => {
    if (!state.user) return;
    doLogout(false);
    toast('会话空闲超过 30 分钟，请重新登录', 'warn');
  }, 30 * 60 * 1000);
}

['click', 'keydown', 'mousemove', 'touchstart'].forEach((evt) => {
  window.addEventListener(evt, () => resetIdle(), { passive: true });
});

init();
