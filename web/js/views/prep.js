import { desk, params, bar, action, photo, total } from '../layout.js';
import { api } from '../api.js';
import {
  icon,
  esc,
  num,
  fmtDateTime,
  mealLabel,
  statusBadge,
  toast,
  openModal,
  confirmDialog,
  setBusy,
  emptyState,
  fmtTime,
  todayISO,
} from '../ui.js';

let prepRoot, prepCtx;
export async function renderPrepBoard(root, ctx) {
  prepRoot = root;
  prepCtx = ctx;
  await loadBoard();
}

async function loadBoard() {
  const root = prepRoot,
    ctx = prepCtx;
  const { menus } = await api.get('/api/menus/today', params());
  const block = menus[0];
  const menu = block?.menu;
  const data = menu
    ? await api.get('/api/prep-plans', { menu_id: menu.id })
    : { waiting: 0, completed: 0, plans: [] };
  const rows = (block?.stalls || [])
    .filter((s) => !ctx.state.user.stall_id || ctx.state.user.stall_id === s.id)
    .flatMap((s) => s.items)
    .map((i) => {
      const plan = data.plans.find((p) => p.dish_id === i.dish_id && p.stall_id === i.stall_id);
      return { ...i, goal: plan?.confirmed_qty ?? plan?.plan_qty ?? i.reserved_qty };
    });
  const work = ['PREPARING', 'SERVING'].includes(menu?.status);
  const body = `<div class="spread"><h3>${esc(menu?.status_label || '暂无菜单')}</h3><div class="tools">${action('print', icon('print') + ' 打印') + action('reload', icon('refresh') + ' 刷新')}${work ? action('serve', menu.status === 'SERVING' ? '更新上架' : '开餐上架') : ''}</div></div>
    <div class="tile-list">${rows
      .map((r) => {
        const progress = r.goal ? Math.min(100, Math.round((100 * r.prepared_qty) / r.goal)) : 0;
        return `<section class="panel"><div class="pad"><div class="inline">${photo(r)}<div><h3>${esc(r.stall_name)} · ${esc(r.name)}</h3>
      <span class="badge ${progress === 100 ? 'badge-green' : 'badge-amber'}">${progress === 100 ? '已出餐' : work ? '制作中' : r.status_label}</span></div></div>
      <div class="spread mt-16"><span>计划 <b>${r.goal}</b> / 已备 <b>${r.prepared_qty}</b></span><b>${progress}%</b></div>${bar(progress)}</div>
      <div class="side-foot tools"><button class="plain" data-waste="${r.id}">剩餐</button><button class="plain" data-status="${r.id}">${r.status === 'SELLING' ? '售罄' : '恢复可售'}</button>
      <button class="btn btn-sm" style="margin-left:auto" data-done="${r.id}" ${work ? '' : 'disabled'}>${progress === 100 ? '更新进度' : '标记出餐'}</button></div></section>`;
      })
      .join('')}</div>`;
  root.innerHTML = desk(
    [
      [
        '待备餐份数',
        total(rows, (i) => Math.max(0, i.goal - i.prepared_qty)) + '份',
        data.plans.length ? '按备餐计划' : '尚无计划，按预订量统计',
      ],
      ['当前待核销', data.waiting + '单', menu?.meal_label || '本餐次'],
      ['已完成核销', data.completed + '单', navigator.onLine ? '网络已连接' : '当前离线'],
    ],
    body,
    '快速核销工作台',
    '',
  );
  const refresh = async (fn) => {
    try {
      await fn();
      await loadBoard();
    } catch (e) {
      toast(e.message, 'error');
    }
  };
  root.querySelector('#print').onclick = () => window.print();
  root.querySelector('#reload').onclick = loadBoard;
  if (root.querySelector('#serve'))
    root.querySelector('#serve').onclick = () => refresh(() => api.post(`/api/menus/${menu.id}/serve`));
  rows.forEach((r) => {
    root.querySelector(`[data-waste="${r.id}"]`).onclick = () => openWasteModal(r.id, r.name);
    root.querySelector(`[data-status="${r.id}"]`).onclick = () =>
      refresh(() =>
        api.patch(`/api/menu-items/${r.id}/status`, {
          status: r.status === 'SELLING' ? 'SOLD_OUT' : 'SELLING',
        }),
      );
    root.querySelector(`[data-done="${r.id}"]`).onclick = () => {
      const m = openModal({
        title: r.name + ' · 出餐进度',
        body: `<label>累计备好份数<input type="number" min="0" class="input" value="${r.goal}"></label>`,
        footer: action('save-progress', '确认'),
      });
      m.root.querySelector('#save-progress').onclick = () =>
        refresh(async () => {
          await api.post(
            `/api/menu-items/${r.id}/prepare?qty=${Number(m.body.querySelector('input').value)}`,
          );
          m.close();
        });
    };
  });
  await renderVerify(root.querySelector('.side-body'), ctx);
}

function openWasteModal(menuItemId, dishName) {
  const modal = openModal({
    title: `剩餐登记 · ${dishName}`,
    body: `
      <div class="form-grid">
        <div class="field"><label for="leftover-qty">剩余份数</label>
          <input class="input" id="leftover-qty" type="number" min="0" step="1" value="0" /></div>
        <div class="field"><label for="leftover-weight">剩余重量（kg）</label>
          <input class="input" id="leftover-weight" type="number" min="0" step="0.1" value="0" /></div>
      </div>
      <p class="tiny muted">剩余重量按称重折算，日报将以「剩余份数 /（销量 + 剩余份数）」计算剩餐率。</p>`,
    footer: `<button class="btn btn-ghost" data-act="cancel">取消</button><button class="btn" id="waste-submit">保存</button>`,
  });
  modal.root.querySelector('[data-act="cancel"]').addEventListener('click', modal.close);
  modal.root.querySelector('#waste-submit').addEventListener('click', async (e) => {
    setBusy(e.target, true, '保存中…');
    try {
      const res = await api.post('/api/waste-records', {
        menu_item_id: menuItemId,
        leftover_qty: Number(modal.root.querySelector('#leftover-qty').value || 0),
        leftover_weight: Number(modal.root.querySelector('#leftover-weight').value || 0),
      });
      if (res.alerts?.length) res.alerts.forEach((a) => toast(a.message, 'warn', 5000));
      toast('剩餐已登记，日报已更新', 'success');
      modal.close();
      loadBoard();
    } catch (err) {
      toast(err.message, 'error');
      setBusy(e.target, false);
    }
  });
}

/* ================================================================== */
/* 取餐核销                                                            */
/* ================================================================== */
const QUEUE_KEY = 'sc_offline_pickups';
const TERMINAL_KEY = 'sc_terminal_id';
const LOG_KEY = 'sc_verify_log';
let lastVerify = null;

function loadQueue() {
  try {
    return JSON.parse(localStorage.getItem(QUEUE_KEY) || '[]');
  } catch {
    return [];
  }
}
function saveQueue(items) {
  localStorage.setItem(QUEUE_KEY, JSON.stringify(items.slice(-500)));
}
function loadLog() {
  try {
    return JSON.parse(localStorage.getItem(LOG_KEY) || '[]');
  } catch {
    return [];
  }
}
function pushLog(entry) {
  const log = loadLog();
  log.push({ ...entry, at: new Date().toISOString() });
  localStorage.setItem(LOG_KEY, JSON.stringify(log.slice(-10)));
}
function renderLog() {
  const box = document.getElementById('verify-log');
  if (!box) return;
  const log = loadLog().slice().reverse();
  box.innerHTML = log.length
    ? log
        .map(
          (x) => `<div class="log-item">
        <span class="badge ${x.kind === 'ok' ? 'badge-green' : x.kind === 'dup' ? 'badge-amber' : 'badge-red'}">${x.kind === 'ok' ? '成功' : x.kind === 'dup' ? '重复' : '失败'}</span>
        <span class="code">${esc(x.code)}</span>
        <span class="meta">${esc(fmtDateTime(x.at))}</span>
      </div>`,
        )
        .join('')
    : '<p class="tiny muted">本次会话还没有核销记录。</p>';
}
function terminalId() {
  let id = localStorage.getItem(TERMINAL_KEY);
  if (!id) {
    id = `TERM-${Math.random().toString(36).slice(2, 8).toUpperCase()}`;
    localStorage.setItem(TERMINAL_KEY, id);
  }
  return id;
}

export async function renderVerify(root, ctx) {
  const isAdmin = (ctx.state.user.roles || []).includes('CANTEEN_ADMIN');
  const offline = localStorage.getItem('sc_offline_mode') === '1';
  root.innerHTML = `<button class="inset plain" style="width:100%;padding:24px 0" id="scan">${icon('scan', 'scanner')}<h3>扫描取餐二维码</h3><small>使用扫码枪或手动输入</small></button>
    <label class="field mt-16">输入核销码<input id="pickup-code" class="input" maxlength="8" autocomplete="off" placeholder="8 位取餐码"></label>
    <button class="btn btn-block" id="verify-btn">确认核销</button><div id="verify-result"></div>
    <div class="tools small mt-12"><label><input type="checkbox" id="offline-toggle" ${offline ? 'checked' : ''}> 离线模式</label>
    ${isAdmin ? '<label><input type="checkbox" id="force-toggle"> 时段外授权</label>' : ''}</div>
    <hr class="rule"><h3>最近核销记录</h3><div class="log-list" id="verify-log"></div>
    <details><summary>离线记录 (<span id="queue-count"></span>)</summary><div id="queue-list"></div><button class="btn btn-ghost btn-block" id="sync-btn">同步离线记录</button></details>`;
  root.querySelector('#scan').onclick = () => root.querySelector('#pickup-code').focus();
  const input = document.getElementById('pickup-code');
  const btn = document.getElementById('verify-btn');
  const resultBox = document.getElementById('verify-result');
  const offlineToggle = document.getElementById('offline-toggle');
  const forceToggle = document.getElementById('force-toggle');

  offlineToggle.addEventListener('change', () => {
    localStorage.setItem('sc_offline_mode', offlineToggle.checked ? '1' : '0');
    toast(offlineToggle.checked ? '已切换为离线核销模式' : '已恢复在线核销', 'info');
  });

  const doVerify = async () => {
    const code = input.value.trim().toUpperCase();
    if (!code) {
      toast('请输入取餐码', 'warn');
      return;
    }
    if (offlineToggle.checked) {
      const queue = loadQueue();
      queue.push({ pickup_code: code, verified_at: new Date().toISOString(), channel: 'OFFLINE' });
      saveQueue(queue);
      input.value = '';
      renderQueue();
      resultBox.innerHTML = `<div class="verify-result ok big"><h4>${icon('checkCircle')}已离线记录</h4><div class="small">取餐码 <b class="mono">${esc(code)}</b> 已暂存本机，请在恢复网络后同步。</div></div>`;
      pushLog({ code, kind: 'ok' });
      renderLog();
      toast('已加入离线核销队列', 'success');
      return;
    }
    setBusy(btn, true, '核销中…');
    try {
      const data = await api.post(
        '/api/pickup/verify',
        {
          pickup_code: code,
          channel: 'MANUAL',
          force: Boolean(forceToggle?.checked),
        },
        { idempotent: true },
      );
      lastVerify = null;
      resultBox.innerHTML = `
        <div class="verify-result ok big">
          <h4>${icon('checkCircle')}核销成功</h4>
          <div class="small">订单 <span class="mono">${esc(data.order_no)}</span></div>
          <div class="small">档口：${esc(data.stall || '—')} · 状态：${esc(data.status)}</div>
          <div class="small muted">核销时间：${esc(fmtDateTime(data.verified_at))}</div>
        </div>`;
      input.value = '';
      pushLog({ code, kind: 'ok' });
      renderLog();
      toast('核销成功', 'success');
    } catch (err) {
      if (err.code === 40901) {
        const d = err.data || {};
        resultBox.innerHTML = `<div class="verify-result dup big">
          <h4>${icon('warning')}该取餐码已核销</h4>
          <div class="small">首次核销时间：${esc(fmtDateTime(d.first_verified_at))}</div>
          <div class="small">档口：${esc(d.stall || '—')}</div>
        </div>`;
        pushLog({ code, kind: 'dup' });
      } else if (err.code === 42219 && isAdmin) {
        lastVerify = code;
        resultBox.innerHTML = `<div class="verify-result fail big">
          <h4>${icon('alert')}不在取餐时段内</h4>
          <div class="small">取餐时段 ${esc(err.data?.slot || '')}（${esc(fmtDateTime(err.data?.slot_start))} - ${esc(fmtTime(err.data?.slot_end))}）。</div>
          <button class="btn btn-amber btn-sm mt-12" id="force-verify">管理员授权并核销</button>
        </div>`;
        document.getElementById('force-verify').addEventListener('click', async (e) => {
          setBusy(e.target, true, '授权核销中…');
          try {
            const data = await api.post(
              '/api/pickup/verify',
              { pickup_code: lastVerify, channel: 'MANUAL', force: true },
              { idempotent: true },
            );
            resultBox.innerHTML = `<div class="verify-result ok big"><h4>${icon('checkCircle')}已授权核销</h4>
              <div class="small">订单 <span class="mono">${esc(data.order_no)}</span> · 核销时间 ${esc(fmtDateTime(data.verified_at))}</div>
              <div class="tiny muted mt-8">授权动作已记录审计日志。</div></div>`;
            input.value = '';
            pushLog({ code: lastVerify, kind: 'ok' });
            renderLog();
            toast('授权核销成功', 'success');
          } catch (e2) {
            toast(e2.message, 'error');
            setBusy(e.target, false);
          }
        });
      } else {
        resultBox.innerHTML = `<div class="verify-result fail big"><h4>${icon('alert')}核销失败</h4><div class="small">${esc(err.message)}</div></div>`;
        pushLog({ code, kind: 'fail' });
      }
      renderLog();
      toast(err.message, 'error');
    } finally {
      setBusy(btn, false);
      input.focus();
    }
  };

  btn.addEventListener('click', doVerify);
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') doVerify();
  });
  document.getElementById('sync-btn').addEventListener('click', syncQueue);

  function renderQueue() {
    const queue = loadQueue();
    document.getElementById('queue-count').textContent = String(queue.length);
    const list = document.getElementById('queue-list');
    list.innerHTML = queue.length
      ? queue
          .slice(-5)
          .reverse()
          .map(
            (q) => `<div class="row row-line row-dashed small">
          <span class="mono">${esc(q.pickup_code)}</span><span class="spacer"></span>
          <span class="muted tiny">${esc(fmtDateTime(q.verified_at))}</span></div>`,
          )
          .join('')
      : '<p class="tiny muted">暂无离线记录。</p>';
  }
  renderQueue();
  renderLog();

  async function syncQueue() {
    const queue = loadQueue();
    if (!queue.length) {
      toast('没有待同步记录', 'info');
      return;
    }
    const btnSync = document.getElementById('sync-btn');
    setBusy(btnSync, true, '同步中…');
    try {
      const data = await api.post(
        '/api/pickup/offline-sync',
        {
          terminal_id: terminalId(),
          records: queue.map((q) => ({ pickup_code: q.pickup_code, verified_at: q.verified_at })),
        },
        { idempotent: true },
      );
      const failedCodes = new Set((data.failed || []).map((f) => f.pickup_code));
      const remaining = queue.filter((q) => failedCodes.has(q.pickup_code));
      saveQueue(remaining);
      renderQueue();
      resultBox.innerHTML = `<div class="verify-result ${data.failed?.length ? 'dup' : 'ok'}">
        <h4>离线记录同步完成</h4>
        <div class="small">成功 ${data.synced} 条 · 重复 ${data.duplicated} 条 · 失败 ${data.failed?.length || 0} 条</div>
        ${data.failed?.length ? `<div class="tiny muted mt-8">${data.failed.map((f) => `${esc(f.pickup_code)}：${esc(f.reason)}`).join('；')}</div>` : ''}
      </div>`;
      toast('离线记录已同步', 'success');
    } catch (err) {
      toast(err.message, 'error');
    } finally {
      setBusy(btnSync, false);
    }
  }
}
