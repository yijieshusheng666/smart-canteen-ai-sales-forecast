import { api, clearTokens, hasSession, onUnauthorized, setTokens, download } from './api.js';
import { state, clearCart } from './state.js';
import { esc, toast, icon, openModal, setBusy, todayISO, confirmDialog } from './ui.js';

import { offlineView } from './offline.js';
import { renderMenu, renderOrders } from './views/diner.js';
import { renderPrepBoard } from './views/prep.js';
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
  {
    key: 'menu',
    label: '就餐点餐',
    icon: 'cutlery',
    group: '点餐',
    roles: ['DINER'],
    render: renderMenu,
    subtitle: '选时段 · 加菜品 · 提前锁定',
  },
  {
    key: 'orders',
    label: '我的订单',
    icon: 'orders',
    group: '点餐',
    roles: ['DINER'],
    render: renderOrders,
    subtitle: '取餐码、退款与评价',
  },

  {
    key: 'prep-board',
    label: '备餐核销',
    icon: 'menu',
    group: '档口',
    roles: ['PREP', 'CANTEEN_ADMIN'],
    render: renderPrepBoard,
    subtitle: '大字备餐单 · 上架与剩餐登记',
  },

  {
    key: 'admin-menu',
    label: '菜单排期',
    icon: 'calendar',
    group: '食堂运营',
    roles: ['CANTEEN_ADMIN'],
    render: renderAdminMenu,
    subtitle: '编排菜单、价格与计划份数',
  },
  {
    key: 'admin-forecast',
    label: 'AI 预测',
    icon: 'pulse',
    group: '食堂运营',
    roles: ['CANTEEN_ADMIN'],
    render: renderAdminForecast,
    subtitle: '特征快照 · 模型推理 · 人工修正',
  },
  {
    key: 'admin-report',
    label: '经营复盘',
    icon: 'trendUp',
    group: '食堂运营',
    roles: ['CANTEEN_ADMIN', 'PREP', 'STOREKEEPER', 'NUTRITIONIST', 'SYS_ADMIN'],
    render: renderAdminReport,
    subtitle: '销量、剩餐、预测偏差与准时取餐率',
  },
  {
    key: 'admin-orders',
    label: '订单管理',
    icon: 'orders',
    group: '食堂运营',
    roles: ['CANTEEN_ADMIN'],
    render: renderAdminOrders,
    subtitle: '本食堂订单与退款处理',
  },
  {
    key: 'admin-reconcile',
    label: '财务对账',
    icon: 'money',
    group: '食堂运营',
    roles: ['CANTEEN_ADMIN'],
    render: renderAdminReconcile,
    subtitle: '渠道流水与订单双向比对',
  },
  {
    key: 'admin-reviews',
    label: '评价管理',
    icon: 'comment',
    group: '食堂运营',
    roles: ['CANTEEN_ADMIN'],
    render: renderAdminReviews,
    subtitle: '按菜品汇总与回复',
  },

  {
    key: 'inventory',
    label: '库管采购',
    icon: 'cart',
    group: '仓储采购',
    roles: ['STOREKEEPER'],
    render: renderInventory,
    subtitle: '批次库存、领料出库与采购建议',
  },

  {
    key: 'nutrition',
    label: '营养管理',
    icon: 'menu',
    group: '营养管理',
    roles: ['NUTRITIONIST'],
    render: renderNutrition,
    subtitle: '配方 · 营养计算 · 过敏原',
  },

  {
    key: 'sys-users',
    label: '系统设置',
    icon: 'settings',
    group: '系统管理',
    roles: ['SYS_ADMIN'],
    render: renderSysUsers,
    subtitle: '角色授权与数据范围',
  },
  {
    key: 'sys-models',
    label: '模型版本',
    icon: 'cpu',
    group: '系统管理',
    roles: ['SYS_ADMIN'],
    render: renderSysModels,
    subtitle: '版本管理与回滚',
  },
  {
    key: 'sys-audit',
    label: '审计日志',
    icon: 'shield',
    group: '系统管理',
    roles: ['SYS_ADMIN'],
    render: renderSysAudit,
    subtitle: '敏感操作全链路留痕',
  },
];

const ROLE_NAMES = {
  DINER: '就餐者',
  PREP: '备餐员',
  CANTEEN_ADMIN: '食堂管理员',
  STOREKEEPER: '库管采购员',
  NUTRITIONIST: '营养师',
  SYS_ADMIN: '系统管理员',
  FORECAST_ENGINE: '预测引擎',
};

const app = document.getElementById('app');
let routeBound = false;
let idleTimer = null;
state.date = todayISO();
state.meal = 'LUNCH';
state.environment = {};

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
          <span class="login-tag">${state.environment.demo_mode ? '演示环境' : '智膳'}</span>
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
              <input class="input" id="campus-uid" name="campus_uid" placeholder="输入账号" required />
            </div>
            <div class="field">
              <label for="password">密码</label>
              <input class="input" id="password" name="password" type="password" placeholder="输入密码" required />
            </div>
            <button class="btn btn-lg btn-block" id="login-btn" type="submit">登录</button>
          </form>
          ${
            state.environment.demo_mode
              ? `<div class="demo-accounts">
            <h4>演示账号（密码均为 123456）</h4>
            <div class="demo-grid">
              ${DEMO_ACCOUNTS.map(
                ([uid, label]) => `
                <button type="button" class="demo-chip" data-uid="${esc(uid)}">
                  <b>${esc(uid)}</b><span>${esc(label)}</span>
                </button>`,
              ).join('')}
            </div>
          </div>`
              : ''
          }
          <div class="login-footnote">${state.environment.demo_mode ? '演示环境 · 支付与校园卡为模拟，不会扣款。' : '请使用管理员提供的账号登录。'}</div>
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
      clearTokens();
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
          <span class="login-tag">${state.environment.demo_mode ? '演示环境' : '智膳'}</span>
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
      const data = await api.post('/api/auth/bind-phone', {
        phone: document.getElementById('phone').value.trim(),
      });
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
  const allowed = allowedNav();
  const showDemo = state.environment.demo_mode && DEMO_ACCOUNTS.some(([id]) => id === state.user.campus_uid);
  const nav = showDemo
    ? NAV.filter((n) => allowed.includes(n) || !['orders', 'sys-models', 'sys-audit'].includes(n.key))
    : allowed;
  if (!allowed.length) {
    renderLogin('当前账号未授予任何业务角色，请联系系统管理员。');
    return;
  }
  const order = [
    'menu',
    'orders',
    'prep-board',
    'admin-menu',
    'admin-forecast',
    'admin-orders',
    'admin-report',
    'admin-reconcile',
    'inventory',
    'nutrition',
    'admin-reviews',
    'sys-users',
    'sys-models',
    'sys-audit',
  ];
  nav.sort((a, b) => order.indexOf(a.key) - order.indexOf(b.key));
  const demo = state.environment.demo_mode;
  const scoped = state.user.canteen_id && !state.user.roles.includes('SYS_ADMIN');
  app.innerHTML = `<div class="console">
    <aside class="rail"><div class="identity"><img src="/static/mark.svg" alt=""><div><strong>智膳</strong>SMART-CANTEEN</div></div>
    <nav>${nav.map((n) => `<a class="nav-item" href="#/${n.key}" data-key="${n.key}" ${allowed.includes(n) ? '' : 'data-switch title="切换演示账号"'}>${icon(n.icon)}${esc(n.label)}</a>`).join('')}</nav>
    <footer><button id="logout-btn">${icon('shield')}${demo ? '演示环境' : '智膳'} · 退出登录 ${icon('logout')}</button></footer></aside>
    <div class="console-main">
      <header class="mast"><b id="page-title"></b>
      <div class="scope"><div class="segments" id="meals">${['BREAKFAST', 'LUNCH', 'DINNER'].map((k, i) => `<button data-meal="${k}">${['早餐', '午餐', '晚餐'][i]}</button>`).join('')}</div>
      <input type="date" id="day" aria-label="用餐日期" value="${state.date}">
      <select id="canteen-select" aria-label="食堂" ${scoped ? 'disabled' : ''}>${state.canteens.map((c) => `<option value="${c.id}" ${c.id === state.canteenId ? 'selected' : ''}>${esc(c.name)}</option>`).join('')}</select></div>
      <button class="bell" aria-label="通知" id="notice">${icon('bell')}</button>
      <button class="profile" id="profile">${icon('user')}${esc(roleText())}</button>
      </header><main id="view-root"></main>
    </div></div>`;
  app.querySelectorAll('[data-switch]').forEach(
    (link) =>
      (link.onclick = async (event) => {
        event.preventDefault();
        const item = NAV.find((n) => n.key === link.dataset.key);
        const account = {
          DINER: 'diner01',
          PREP: 'prep01',
          CANTEEN_ADMIN: 'manager01',
          STOREKEEPER: 'store01',
          NUTRITIONIST: 'nutri01',
          SYS_ADMIN: 'sys01',
        }[item.roles[0]];
        const confirmed = await confirmDialog({
          title: '切换演示账号',
          message: `此页面需要使用${ROLE_NAMES[item.roles[0]]}账号 ${account}。切换后会退出当前账号，未保存的内容将丢失。`,
          confirmText: '切换账号',
        });
        if (!confirmed) return;
        try {
          const data = await api.post('/api/auth/login', { campus_uid: account, password: '123456' });
          await api.post('/api/auth/logout');
          clearTokens();
          setTokens(data.access_token, data.refresh_token);
          history.replaceState(null, '', link.hash);
          location.reload();
        } catch (err) {
          toast(err.message, 'error');
        }
      }),
  );
  document.getElementById('logout-btn').onclick = () => doLogout(true);
  document.getElementById('profile').onclick = () => {
    const modal = openModal({
      title: '当前账号',
      body: `<b>${esc(state.user.nickname)} · ${esc(state.user.campus_uid)}</b><p>${esc(roleText())}</p><p>手机号：${esc(state.user.phone_masked || '未绑定手机号')}</p><p>信用分：${esc(state.user.credit_score ?? '—')}</p><p>数据范围：${esc(state.user.canteen_id ? (state.canteens.find((c) => c.id === state.user.canteen_id)?.name || '所属食堂') : '平台数据范围')}</p><p>${demo ? '演示环境 · 校园卡和支付均为模拟' : '正式环境'}</p>`,
      footer: '<button class="btn" id="sign-out">退出登录</button>',
    });
    modal.root.querySelector('#sign-out').onclick = () => {
      modal.close();
      doLogout(true);
    };
  };
  document.getElementById('notice').onclick = async () => {
    let notes = [];
    if (state.user.roles.includes('DINER')) {
      const orders = await api.get('/api/orders', { size: 20 });
      notes = orders.list
        .filter((o) => ['PAID', 'READY', 'UNPAID', 'PREPARING'].includes(o.status))
        .map((o) => o.pickup_slot + ' · ' + o.notice);
    }
    if (demo) notes.push('演示环境 · 支付和校园卡均为模拟');
    openModal({ title: '通知', body: notes.map((n) => `<p>${esc(n)}</p>`).join('') || '暂无新通知' });
  };
  document.getElementById('meals').onclick = (e) => {
    if (e.target.dataset.meal) changeScope({ meal: e.target.dataset.meal });
  };
  document.getElementById('day').onchange = (e) => changeScope({ date: e.target.value || todayISO() });
  document.getElementById('canteen-select').onchange = (e) =>
    changeScope({ canteenId: Number(e.target.value) });
  async function changeScope(next) {
    if (
      state.cart.length &&
      !(await confirmDialog({ title: '切换菜单', message: '切换后会清空当前预订车，继续吗？' }))
    ) {
      document.getElementById('day').value = state.date;
      document.getElementById('canteen-select').value = state.canteenId;
      return;
    }
    clearCart();
    Object.assign(state, next);
    localStorage.setItem('sc_canteen', state.canteenId);
    renderRoute();
  }
  resetIdle();
  if (!routeBound) {
    routeBound = true;
    window.addEventListener('hashchange', () => renderRoute());
  }
  renderRoute(true);
}

async function renderRoute() {
  if (!state.user) return;
  const nav = allowedNav();
  if (!nav.length) return;
  let key = location.hash.replace(/^#\/?/, '');
  if (key === 'verify') key = 'prep-board';
  let item = nav.find((n) => n.key === key);
  if (!item) {
    key = defaultKey(nav);
    history.replaceState(null, '', `#/${key}`);
    item = nav.find((n) => n.key === key);
  }
  if (!item) return;
  state.route = key;
  document
    .querySelectorAll('[data-meal]')
    .forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.meal === state.meal)));
  document.getElementById('day').value = state.date;
  document.getElementById('meals').hidden = ![
    'menu',
    'prep-board',
    'admin-menu',
    'admin-forecast',
    'admin-orders',
  ].includes(key);
  document.getElementById('day').hidden = ![
    'menu',
    'prep-board',
    'admin-menu',
    'admin-forecast',
    'admin-orders',
    'admin-report',
    'admin-reconcile',
  ].includes(key);
  document.querySelectorAll('.nav-item').forEach((a) => {
    a.classList.toggle('active', a.dataset.key === key);
    if (a.dataset.key === key) {
      a.setAttribute('aria-current', 'page');
      a.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    } else a.removeAttribute('aria-current');
  });
  window.scrollTo(0, 0);
  const titleEl = document.getElementById('page-title');
  const groupEl = document.getElementById('page-group');
  if (titleEl) titleEl.textContent = item.label;
  if (groupEl) groupEl.textContent = item.group || '';
  const old = document.getElementById('view-root');
  if (!old) return;
  const root = old.cloneNode(false);
  old.replaceWith(root);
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
  state.canteenId =
    state.user.canteen_id || state.canteens.find((c) => c.id === saved)?.id || state.canteens[0]?.id || null;
  if (state.canteenId) localStorage.setItem('sc_canteen', String(state.canteenId));
  if (state.user.roles.some((r) => ['DINER', 'PREP', 'CANTEEN_ADMIN'].includes(r)) && state.canteenId) {
    const { menus } = await api.get('/api/menus', { canteen_id: state.canteenId });
    const first = menus
      .filter(
        (m) =>
          m.serve_date >= todayISO() &&
          ['ORDERING', 'PREPARING', 'SERVING', 'CUTOFF', 'FORECASTING'].includes(m.status),
      )
      .sort((a, b) => a.cutoff_at.localeCompare(b.cutoff_at))[0];
    state.date = first?.serve_date || todayISO();
    state.meal = first?.meal_type || 'LUNCH';
  }
  renderShell();
}

async function init() {
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(console.warn);
  try {
    state.environment = await api.get('/api/health');
  } catch (err) {
    if (err.network && offlineView(app)) return;
  }
  if (!hasSession()) {
    renderLogin();
    return;
  }
  try {
    const data = await api.get('/api/auth/me');
    state.user = data.user;
    await bootApp();
  } catch (err) {
    if (err.network && offlineView(app)) return;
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
  if (hasSession()) api.post('/api/auth/logout').catch(() => {});
  document.getElementById('modal-root').replaceChildren();
  document.body.style.overflow = '';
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
  idleTimer = setTimeout(
    () => {
      if (!state.user) return;
      doLogout(false);
      toast('会话空闲超时，请重新登录', 'warn');
    },
    (state.environment.idle_minutes || 30) * 60 * 1000,
  );
}

['click', 'keydown', 'mousemove', 'touchstart'].forEach((evt) => {
  window.addEventListener(evt, () => resetIdle(), { passive: true });
});

init();
