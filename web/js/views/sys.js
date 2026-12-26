import { desk, action, panel, currentCanteen, line } from '../layout.js';
import { api } from '../api.js';
import {
  icon,
  esc,
  num,
  pct,
  fmtDateTime,
  todayISO,
  toast,
  openModal,
  confirmDialog,
  setBusy,
  emptyState,
  renderPager,
  statusBadge,
  debounce,
} from '../ui.js';

const ROLE_OPTIONS = [
  ['DINER', '就餐者'],
  ['PREP', '备餐员'],
  ['CANTEEN_ADMIN', '食堂管理员'],
  ['STOREKEEPER', '库管采购员'],
  ['NUTRITIONIST', '营养师'],
  ['SYS_ADMIN', '系统管理员'],
  ['FORECAST_ENGINE', '预测引擎'],
];
const ROLE_NAMES = Object.fromEntries(ROLE_OPTIONS);

/* ================================================================== */
/* 用户与角色                                                          */
/* ================================================================== */
const stUsers = { page: 1, size: 7, keyword: '', data: null };

export async function renderSysUsers(root, ctx) {
  const [models, health, policy, rules, users] = await Promise.all([
    api.get('/api/models'),
    api.get('/api/health'),
    api.get('/api/moderation'),
    api.get('/api/canteen-rules', { canteen_id: ctx.state.canteenId }),
    api.get('/api/users', { size: 100 }),
  ]);
  const active = models.versions.find((v) => v.version === models.active[ctx.state.canteenId]);
  stUsers.canteens = ctx.state.canteens;
  const config = `<form id="rule-form">
    ${line('演示模式', `<input class="switch" type="checkbox" disabled ${health.demo_mode ? 'checked' : ''} aria-label="演示环境">`)}
    <small class="muted">DEMO_MODE · 由部署环境控制</small>
    ${line('自动对账 · ' + esc(health.settle_time), `<input class="switch" type="checkbox" name="auto_settle" aria-label="自动对账" ${rules.auto_settle ? 'checked' : ''}>`)}
    <hr class="rule">
    ${[
      ['max_qty', '单品限购（份）', 100],
      ['unpaid_minutes', '未支付关单（分钟）', 1440],
      ['cutoff_minutes', '截单提前（分钟）', 1440],
      ['no_show_limit', '未取餐限制（次）', 100],
      ['block_days', '统计周期（天）', 365],
    ]
      .map(
        ([key, label, max]) =>
          `<label class="field">${label}<input required class="input" type="number" min="${key === 'cutoff_minutes' ? 0 : 1}" max="${max}" name="${key}" value="${rules[key]}"></label>`,
      )
      .join('')}
    <details><summary>全平台评价敏感词</summary><textarea id="words" class="textarea" placeholder="每行一个词">${esc(policy.words.join('\n'))}</textarea><button type="button" class="mini" id="update-words">保存词库</button></details>
    <div class="inset mt-12">●　数据库连通 · 正常</div></form>`;
  root.innerHTML = desk(
    [
      [
        '活跃账号数',
        users.list.filter((u) => u.status === 'ACTIVE').length + '个',
        '已登记 ' + users.total + ' 个账号',
      ],
      ['已注册模型', Object.keys(active?.dishes || {}).length + '个', models.versions.length + ' 个历史版本'],
      ['后台调度器', health.scheduler === 'running' ? '运行中' : '未内置', `轮询间隔 ${health.interval} 秒`],
    ],
    panel(
      '角色权限矩阵与账号',
      '<div id="su-table"></div><div class="pagination" id="su-pager"></div>',
      `<div class="tools"><input class="compact" id="su-keyword" placeholder="搜索账号 / 昵称">${action('su-refresh', '刷新')}</div>`,
    ),
    icon('settings') + '全局参数与安全配置',
    config,
    '<button class="btn btn-block" form="rule-form">保存食堂配置</button>',
  );
  root.querySelector('#rule-form').onsubmit = async (e) => {
    e.preventDefault();
    const f = e.target;
    const payload = { ...Object.fromEntries(new FormData(f)), auto_settle: f.auto_settle.checked };
    try {
      currentCanteen().rules = await api.put('/api/canteen-rules?canteen_id=' + ctx.state.canteenId, payload);
      toast('食堂配置已保存', 'success');
    } catch (err) {
      toast(err.message, 'error');
    }
  };
  root.querySelector('#update-words').onclick = async () => {
    const words = root
      .querySelector('#words')
      .value.split(/\r?\n/)
      .map((s) => s.trim())
      .filter(Boolean);
    try {
      await api.put('/api/moderation', { words });
      toast('评价词库已更新', 'success');
    } catch (err) {
      toast(err.message, 'error');
    }
  };
  const search = () => {
    stUsers.keyword = document.getElementById('su-keyword').value.trim();
    loadUsers(1);
  };
  document.getElementById('su-refresh').addEventListener('click', () => loadUsers(stUsers.page));
  document.getElementById('su-keyword').addEventListener('keydown', (e) => {
    if (e.key === 'Enter') search();
  });
  document.getElementById('su-keyword').addEventListener('input', debounce(search, 350));
  await loadUsers(1);
}

async function loadUsers(page = 1) {
  stUsers.page = page;
  try {
    stUsers.data = await api.get('/api/users', {
      page,
      size: stUsers.size,
      keyword: stUsers.keyword || undefined,
    });
    renderUsers();
  } catch (err) {
    document.getElementById('su-table').innerHTML = emptyState('加载失败', err.message, '!');
  }
}

function renderUsers() {
  const d = stUsers.data;
  const box = document.getElementById('su-table');
  box.innerHTML = d.list.length
    ? `<div class="table-wrap"><table class="ledger">
    <thead><tr><th>账号</th><th>角色标签</th><th>所属范围</th><th>状态</th><th class="actions">操作</th></tr></thead>
    <tbody>${d.list
      .map(
        (u) => `<tr>
      <td><b>${esc(u.campus_uid)}</b><div class="tiny muted">ID ${u.id}</div></td>

      <td><span class="badge-group">${u.roles.map((r) => `<span class="badge badge-green">${esc(ROLE_NAMES[r] || r)}</span>`).join('') || '—'}</span></td>
      <td>${esc(stUsers.canteens.find((c) => c.id === u.canteen_id)?.name || (u.roles.includes('DINER') ? '本人' : '平台'))}</td>
      <td>${u.status === 'ACTIVE' ? '<span class="badge badge-green">正常</span>' : '<span class="badge badge-gray">停用</span>'}</td>
      <td class="actions"><button class="btn btn-ghost btn-sm" data-user="${u.id}">编辑角色</button></td>
    </tr>`,
      )
      .join('')}</tbody>
  </table></div>`
    : emptyState('没有用户', '调整搜索条件后重试。', '用');
  renderPager(document.getElementById('su-pager'), d.page, d.total, d.size, (p) => loadUsers(p));
  box.querySelectorAll('[data-user]').forEach((b) => {
    b.addEventListener('click', () => openRoleModal(d.list.find((u) => u.id === Number(b.dataset.user))));
  });
}

function openRoleModal(user) {
  const modal = openModal({
    title: `编辑角色 · ${user.nickname || user.campus_uid}`,
    body: `
      <p class="small muted">权限取并集。变更涉及权限调整，将记录操作人、时间与前后值。</p>
      <label class="field">食堂<select class="select" id="account-cid"><option value="">无归属</option>${stUsers.canteens.map((c) => `<option value="${c.id}" ${user.canteen_id === c.id ? 'selected' : ''}>${esc(c.name)}</option>`).join('')}</select></label>
      <label class="field">档口<select class="select" id="account-stall"><option value="">无归属</option>${stUsers.canteens.flatMap((c) => c.stalls.map((s) => `<option value="${s.id}" ${user.stall_id === s.id ? 'selected' : ''}>${esc(c.name + ' · ' + s.name)}</option>`)).join('')}</select></label>
      <div class="stack stack-tight mt-16">
        ${ROLE_OPTIONS.map(
          ([code, label]) => `<label class="checkbox check-card">
          <input type="checkbox" value="${code}" ${user.roles.includes(code) ? 'checked' : ''} />
          <span><b>${esc(label)}</b> <span class="tiny muted">${esc(code)}</span></span>
        </label>`,
        ).join('')}
      </div>`,
    footer: `<button class="btn btn-ghost" data-act="cancel">取消</button><button class="btn" id="role-save">保存</button>`,
  });
  modal.root.querySelector('[data-act="cancel"]').addEventListener('click', modal.close);
  modal.root.querySelector('#role-save').addEventListener('click', async (e) => {
    const roles = [...modal.root.querySelectorAll('input[type="checkbox"]:checked')].map((c) => c.value);
    if (!roles.length) {
      toast('至少保留一个角色', 'warn');
      return;
    }
    setBusy(e.target, true, '保存中…');
    try {
      await api.patch(`/api/users/${user.id}/roles`, {
        roles,
        canteen_id: Number(modal.body.querySelector('#account-cid').value) || null,
        stall_id: Number(modal.body.querySelector('#account-stall').value) || null,
      });
      toast('角色已更新', 'success');
      modal.close();
      await loadUsers(stUsers.page);
    } catch (err) {
      toast(err.message, 'error');
      setBusy(e.target, false);
    }
  });
}

/* ================================================================== */
/* 模型版本                                                            */
/* ================================================================== */
export async function renderSysModels(root, ctx) {
  root.innerHTML = `
    <div class="page-head">
      <div><h1>模型版本</h1><div class="desc">每次训练产出版本号与评估报告，上线与回滚以版本为单位，回滚不重新训练。</div></div>
      <div class="page-actions"><button class="btn btn-ghost" id="sm-refresh">${icon('refresh')}刷新</button></div>
    </div>
    <div id="sm-stage"><div class="skeleton" style="height:224px"></div></div>`;
  document.getElementById('sm-refresh').addEventListener('click', loadModels);
  await loadModels();
}

async function loadModels() {
  const stage = document.getElementById('sm-stage');
  try {
    const data = await api.get('/api/models');
    const active = data.active || {};
    const versions = data.versions || [];
    stage.innerHTML = `
      <div class="grid grid-3 mb-16">
        <div class="stat"><div class="label">模型版本数</div><div class="value">${versions.length}</div><div class="foot">本地版本化存储</div></div>
        <div class="stat blue"><div class="label">当前激活版本</div><div class="value value-text break-all">${esc(Object.values(active)[0] || '未训练')}</div><div class="foot">按食堂维度激活</div></div>
        <div class="stat amber"><div class="label">最近平均验证 WMAPE</div><div class="value">${versions[0]?.avg_wmape === null || versions[0]?.avg_wmape === undefined ? '—' : pct(versions[0].avg_wmape)}</div><div class="foot">${esc(versions[0]?.created_at || '')}</div></div>
      </div>
      <div class="card">
        <div class="card-head"><h3>版本列表</h3><span class="hint">使用中的版本排最前 · 激活后下一次预测使用该版本</span></div>
        <div class="card-body">
          ${
            versions.length
              ? `<div class="table-wrap"><table class="table">
            <thead><tr><th>版本号</th><th>食堂</th><th>训练时间</th><th class="num">验证 WMAPE</th><th class="num">菜品模型数</th><th>状态</th><th class="actions">操作</th></tr></thead>
            <tbody>${[...versions]
              .sort((a, b) => {
                const aa = active[String(a.canteen_id)] === a.version ? 1 : 0;
                const bb = active[String(b.canteen_id)] === b.version ? 1 : 0;
                return bb - aa;
              })
              .map((v) => {
                const isActive = active[String(v.canteen_id)] === v.version;
                const dishCount = Object.keys(v.dishes || {}).length;
                return `<tr class="${isActive ? 'row-warn' : ''}">
                <td class="mono small">${esc(v.version)}</td>
                <td>#${v.canteen_id}</td>
                <td class="small muted">${esc(fmtDateTime(v.created_at))}</td>
                <td class="num">${v.avg_wmape === null ? '—' : pct(v.avg_wmape)}</td>
                <td class="num">${dishCount}</td>
                <td>${isActive ? '<span class="badge badge-green">使用中</span>' : '<span class="badge badge-gray">历史版本</span>'}</td>
                <td class="actions">${isActive ? '' : `<button class="btn btn-ghost btn-sm" data-activate="${esc(v.version)}">激活</button>`}</td>
              </tr>`;
              })
              .join('')}</tbody>
          </table></div>`
              : emptyState('尚无模型版本', '在「预测与备餐」运行一次预测后，系统会自动训练并生成版本。', '模')
          }
        </div>
      </div>`;
    stage.querySelectorAll('[data-activate]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const ok = await confirmDialog({
          title: '激活模型版本',
          message: `将把 ${btn.dataset.activate} 设为当前版本，回滚不重新训练。是否继续？`,
          confirmText: '激活',
        });
        if (!ok) return;
        setBusy(btn, true, '激活中…');
        try {
          await api.post(`/api/models/${encodeURIComponent(btn.dataset.activate)}/activate`);
          toast('模型版本已切换', 'success');
          await loadModels();
        } catch (err) {
          toast(err.message, 'error');
          setBusy(btn, false);
        }
      });
    });
  } catch (err) {
    stage.innerHTML = `<div class="card">${emptyState('加载失败', err.message, '!')}</div>`;
  }
}

/* ================================================================== */
/* 审计日志                                                            */
/* ================================================================== */
const stAudit = { page: 1, size: 20, action: '', start: '', end: '' };

export async function renderSysAudit(root, ctx) {
  root.innerHTML = `
    <div class="page-head">
      <div><h1>审计日志</h1><div class="desc">记录登录、改价、退款、手工核销、权限变更、模型切换等敏感操作，包含操作人、时间、IP 与前后值。</div></div>
      <div class="page-actions">
        <input class="input w-240" id="au-action" placeholder="操作类型，如 ACCESS_DENIED" />
        <input class="input w-160" type="date" id="au-start" />
        <input class="input w-160" type="date" id="au-end" value="${todayISO()}" />
        <button class="btn btn-ghost" id="au-search">${icon('search')}查询</button>
      </div>
    </div>
    <div class="card">
      <div class="card-body" id="au-table"><div class="skeleton" style="height:200px"></div></div>
      <div class="pagination" id="au-pager"></div>
    </div>`;
  document.getElementById('au-search').addEventListener('click', () => {
    stAudit.action = document.getElementById('au-action').value.trim();
    stAudit.start = document.getElementById('au-start').value;
    stAudit.end = document.getElementById('au-end').value;
    loadAudit(1);
  });
  await loadAudit(1);
}

async function loadAudit(page = 1) {
  stAudit.page = page;
  try {
    const data = await api.get('/api/audit-logs', {
      page,
      size: stAudit.size,
      action: stAudit.action || undefined,
      start: stAudit.start || undefined,
      end: stAudit.end || undefined,
    });
    renderAudit(data);
  } catch (err) {
    document.getElementById('au-table').innerHTML = emptyState('加载失败', err.message, '!');
  }
}

function renderAudit(data) {
  const box = document.getElementById('au-table');
  const SENSITIVE = /REFUND|DELETE|ROLE|MODEL|PRICE|FORCE|ADJUST|CANCEL|OUTBOUND/;
  const range =
    stAudit.start || stAudit.end
      ? `时间范围：${stAudit.start || '不限'} 至 ${stAudit.end || '不限'}`
      : '时间范围：全部';
  box.innerHTML = data.list.length
    ? `<div class="table-wrap"><table class="table">
    <thead><tr><th>时间</th><th>操作人</th><th>操作</th><th>对象</th><th>IP</th><th class="actions">明细</th></tr></thead>
    <tbody>${data.list
      .map(
        (l) => `<tr class="${/FAIL|DENIED|ALERT/.test(l.action) ? 'row-danger' : ''}">
      <td class="mono small nowrap">${esc(fmtDateTime(l.created_at))}</td>
      <td>${l.user_id ? `#${l.user_id}` : '<span class="muted">系统</span>'}</td>
      <td><span class="badge ${/FAIL|DENIED|ALERT/.test(l.action) ? 'badge-red' : SENSITIVE.test(l.action) ? 'badge-amber' : 'badge-gray'}">${esc(l.action)}</span></td>
      <td class="small">${esc(l.target_type)}${l.target_id ? ` #${esc(l.target_id)}` : ''}</td>
      <td class="mono tiny">${esc(l.ip || '—')}</td>
      <td class="actions"><button class="btn btn-ghost btn-sm" data-detail="${l.id}">查看</button></td>
    </tr>`,
      )
      .join('')}</tbody>
  </table></div>
  <p class="tiny muted mt-12">${esc(range)} · 琥珀色为敏感操作（退款 / 改价 / 角色变更 / 模型切换 / 授权核销等），红色为失败或越权尝试。</p>`
    : emptyState('暂无日志', '当前筛选条件下没有审计记录。', '盾');
  renderPager(document.getElementById('au-pager'), data.page, data.total, data.size, (p) => loadAudit(p));
  box.querySelectorAll('[data-detail]').forEach((b) => {
    b.addEventListener('click', () => {
      const item = data.list.find((x) => x.id === Number(b.dataset.detail));
      const modal = openModal({
        title: `审计明细 · ${item.action}`,
        body: `<pre class="code-block">${esc(JSON.stringify(item, null, 2))}</pre>`,
        footer: '<button class="btn btn-ghost" data-act="close">关闭</button>',
      });
      modal.root.querySelector('[data-act="close"]').addEventListener('click', modal.close);
    });
  });
}
