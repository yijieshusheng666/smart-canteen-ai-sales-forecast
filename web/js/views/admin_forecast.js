import { api } from '../api.js';
import {
  icon,
  esc, money, num, pct, fmtDateTime, mealLabel, statusBadge, toast, openModal,
  confirmDialog, setBusy, emptyState, todayISO,
} from '../ui.js';

const REASONS = ['临时活动', '设备故障', '供应商缺货', '天气预报突变', '其他'];
const st = {
  root: null, ctx: null, canteenId: null, menus: [], menuId: null,
  tasks: [], task: null, prep: null,
};

export async function renderAdminForecast(root, ctx) {
  st.root = root;
  st.ctx = ctx;
  st.canteenId = ctx.state.user.canteen_id || ctx.state.canteenId;
  root.innerHTML = `
    <div class="page-head">
      <div><h1>预测与备餐</h1><div class="desc">预测单元为「食堂 × 菜品 × 日期 × 餐次」。每日截单后自动运行；也可手动触发用于临时决策，结果以建议备餐份数呈现。</div></div>
      <div class="page-actions">
        <select class="select min-w-240" id="fc-menu"></select>
        <button class="btn btn-ghost" id="fc-refresh">${icon('refresh')}刷新</button>
      </div>
    </div>
    <div class="grid grid-asym-main mb-16">
      <div class="card">
        <div class="card-head">
          <h3>预测任务</h3>
          <div class="row">
            <button class="btn btn-sm" id="fc-run">生成预测</button>
            <button class="btn btn-ghost btn-sm" id="fc-fallback">兜底预测</button>
            <button class="btn btn-ghost btn-sm" id="fc-backtest">回测</button>
            <button class="btn btn-ghost btn-sm" id="fc-accuracy">准确率</button>
          </div>
        </div>
        <div class="card-body" id="fc-detail"><div class="skeleton" style="height:176px"></div></div>
      </div>
      <div class="card">
        <div class="card-head"><h3>历史任务</h3><span class="hint">点击查看</span></div>
        <div class="card-body" id="fc-tasks"><div class="skeleton" style="height:160px"></div></div>
      </div>
    </div>
    <div class="card" id="prep-card">
      <div class="card-head"><h3>备餐计划</h3><span class="hint">由预测结果自动生成初稿，确认后按配方展开原料需求</span></div>
      <div class="card-body" id="prep-body"><div class="skeleton" style="height:160px"></div></div>
    </div>`;

  document.getElementById('fc-refresh').addEventListener('click', () => loadMenus());
  document.getElementById('fc-menu').addEventListener('change', (e) => {
    st.menuId = Number(e.target.value);
    loadTasks();
  });
  document.getElementById('fc-run').addEventListener('click', (e) => runForecast(false, e.target));
  document.getElementById('fc-fallback').addEventListener('click', (e) => runForecast(true, e.target));
  document.getElementById('fc-backtest').addEventListener('click', runBacktest);
  document.getElementById('fc-accuracy').addEventListener('click', showAccuracy);
  await loadMenus();
}

function currentMenu() {
  return st.menus.find((m) => m.id === st.menuId) || null;
}

async function loadMenus() {
  try {
    const data = await api.get('/api/menus', { canteen_id: st.canteenId });
    st.menus = data.menus || [];
    if (!st.menus.length) {
      document.getElementById('fc-menu').innerHTML = '<option>暂无菜单</option>';
      document.getElementById('fc-detail').innerHTML = emptyState('暂无菜单', '请先在「菜单排期」发布菜单。', '空');
      return;
    }
    if (!st.menuId || !st.menus.some((m) => m.id === st.menuId)) {
      st.menuId = (st.menus.find((m) => ['CUTOFF', 'FORECASTING', 'PREPARING', 'SERVING', 'ORDERING'].includes(m.status)) || st.menus[0]).id;
    }
    document.getElementById('fc-menu').innerHTML = st.menus.map((m) => `<option value="${m.id}" ${m.id === st.menuId ? 'selected' : ''}>${esc(m.serve_date)} ${esc(mealLabel(m.meal_type))} · ${esc(m.status_label)}</option>`).join('');
    await loadTasks();
  } catch (err) {
    toast(err.message, 'error');
  }
}

async function loadTasks() {
  const menu = currentMenu();
  if (!menu) return;
  const detail = document.getElementById('fc-detail');
  const taskBox = document.getElementById('fc-tasks');
  detail.innerHTML = '<div class="skeleton" style="height:176px"></div>';
  try {
    const data = await api.get('/api/forecasts', { canteen_id: st.canteenId, serve_date: menu.serve_date });
    st.tasks = (data.tasks || []).filter((t) => t.meal_type === menu.meal_type);
    taskBox.innerHTML = st.tasks.length
      ? `<div class="task-list">${st.tasks.map((t) => `<button class="task-item ${st.task?.id === t.id ? 'active' : ''}" data-task="${t.id}">
          <span>${statusBadge(t.status, t.status === 'SUCCESS' ? '成功' : t.status)}</span>
          <span class="v">#${t.id} · ${esc(t.model_version || '')}</span>
          <span class="spacer"></span>
          <span class="tiny muted">${esc(String(t.finished_at || t.started_at || '').slice(11, 19))}</span>
        </button>`).join('')}</div>`
      : emptyState('还没有预测任务', '点击「生成预测」立即运行一次，或等待截单后自动触发。', '空');
    taskBox.querySelectorAll('[data-task]').forEach((btn) => {
      btn.addEventListener('click', () => selectTask(Number(btn.dataset.task)));
    });
    if (st.tasks.length) await selectTask(st.tasks[0].id);
    else { st.task = null; detail.innerHTML = emptyState('暂无预测结果', '生成预测后可在此查看分菜品建议份数与置信区间。', '预'); }
    await loadPrep();
  } catch (err) {
    detail.innerHTML = emptyState('加载失败', err.message, '!');
  }
}

async function selectTask(taskId) {
  try {
    const data = await api.get(`/api/forecasts/${taskId}`);
    st.task = data.task;
    document.querySelectorAll('#fc-tasks [data-task]').forEach((b) => b.classList.toggle('active', Number(b.dataset.task) === taskId));
    renderTaskDetail();
  } catch (err) { toast(err.message, 'error'); }
}

function renderTaskDetail() {
  const t = st.task;
  const box = document.getElementById('fc-detail');
  if (!t) return;
  box.innerHTML = `
    <div class="row row-wrap mb-16">
      ${statusBadge(t.status, t.status === 'SUCCESS' ? '成功' : t.status)}
      ${t.fallback ? '<span class="badge badge-amber">规则兜底结果</span>' : '<span class="badge badge-green">梯度提升模型</span>'}
      <span class="small muted">版本 ${esc(t.model_version)}</span>
      <span class="spacer"></span>
      <span class="tiny muted">完成于 ${esc(fmtDateTime(t.finished_at))}</span>
    </div>
    ${t.missing_dish_ids?.length ? `<div class="verify-result dup"><h4>缺失预测单元</h4><div class="small">菜品 ${t.missing_dish_ids.join('、')} 按零处理，请检查菜单明细。</div></div>` : ''}
    <div class="table-wrap"><table class="table">
      <thead><tr><th>菜品</th><th class="num">点预测</th><th>80% 置信区间</th><th class="num">保守 ~ 乐观</th><th class="num">人工调整</th><th>原因</th><th class="actions">操作</th></tr></thead>
      <tbody>${(t.results || []).map((r) => `<tr>
        <td><b>${esc(r.dish_name)}</b>${r.adjusted_qty !== null ? ' <span class="badge badge-brand">已调整</span>' : ''}</td>
        <td class="num"><b>${r.pred_qty}</b></td>
        <td>${boundsBar(r)}</td>
        <td class="num small muted">${r.lower_bound} ~ ${r.upper_bound}</td>
        <td class="num">${r.adjusted_qty === null ? '<span class="muted">—</span>' : `<b class="accent">${r.adjusted_qty}</b>`}</td>
        <td class="small nowrap">${esc(r.adjust_reason || '')}</td>
        <td class="actions"><button class="btn btn-ghost btn-sm" data-adjust="${r.dish_id}">调整</button></td>
      </tr>`).join('')}</tbody>
    </table></div>
    <p class="tiny muted mt-12">置信区间上限为乐观备餐量，下限为保守备餐量；人工调整须选择原因，原预测值保留。缺失单元按零处理，不静默跳过。</p>`;
  box.querySelectorAll('[data-adjust]').forEach((btn) => {
    btn.addEventListener('click', () => openAdjust(Number(btn.dataset.adjust)));
  });
}

function boundsBar(r) {
  const max = Math.max(1, r.upper_bound, r.pred_qty);
  const left = (r.lower_bound / max) * 100;
  const width = Math.max(3, ((r.upper_bound - r.lower_bound) / max) * 100);
  const point = Math.min(99, (r.pred_qty / max) * 100);
  const tip = `80% 置信区间：下限 ${r.lower_bound} ~ 上限 ${r.upper_bound}，点预测 ${r.pred_qty}`;
  return `<div class="bounds-bar" title="${esc(tip)}" aria-label="${esc(tip)}"><span class="range" style="left:${left}%;width:${width}%"></span><span class="point" style="left:${point}%"></span></div>`;
}

async function runForecast(fallback, btn) {
  const menu = currentMenu();
  if (!menu) return;
  const label = fallback ? '兜底预测' : '生成预测';
  if (fallback) {
    const ok = await confirmDialog({
      title: '规则兜底预测',
      message: '将模拟模型服务不可用，使用「近四周同星期均值」规则生成建议，并标注为兜底结果。是否继续？',
      confirmText: '运行兜底',
    });
    if (!ok) return;
  }
  setBusy(btn, true, '模型推理中…');
  try {
    const data = await api.post('/api/forecasts/run', {
      canteen_id: st.canteenId,
      serve_date: menu.serve_date,
      meal_type: menu.meal_type,
      force_fallback: fallback,
    });
    toast(`${label}完成，共 ${data.task.results.length} 个菜品`, 'success');
    await loadMenus();
    await selectTask(data.task.id);
  } catch (err) {
    toast(err.message, 'error');
  } finally {
    setBusy(btn, false);
  }
}

function openAdjust(dishId) {
  const result = (st.task?.results || []).find((r) => r.dish_id === dishId);
  if (!result) return;
  const modal = openModal({
    title: `调整预测值 · ${result.dish_name}`,
    body: `
      <p class="small muted">原预测值 <b>${result.pred_qty}</b> 份（区间 ${result.lower_bound} - ${result.upper_bound}）。调整值不会覆盖原值，系统保留原值并记录原因。</p>
      <div class="form-grid mt-16">
        <div class="field"><label>调整后备餐份数</label>
          <input class="input" id="adj-qty" type="number" min="0" step="1" value="${result.adjusted_qty ?? result.pred_qty}" /></div>
        <div class="field"><label>调整原因（必填）</label>
          <select class="select" id="adj-reason">${REASONS.map((r) => `<option>${r}</option>`).join('')}</select></div>
      </div>
      <p class="tiny muted">调整结果将与次日实际销量比对，形成「人工修正准确率」指标。</p>`,
    footer: `<button class="btn btn-ghost" data-act="cancel">取消</button><button class="btn" id="adj-save">保存调整</button>`,
  });
  modal.root.querySelector('[data-act="cancel"]').addEventListener('click', modal.close);
  modal.root.querySelector('#adj-save').addEventListener('click', async (e) => {
    setBusy(e.target, true, '保存中…');
    try {
      await api.post(`/api/forecasts/${st.task.id}/adjust`, {
        dish_id: dishId,
        adjusted_qty: Number(modal.root.querySelector('#adj-qty').value),
        reason: modal.root.querySelector('#adj-reason').value,
      });
      toast('调整已保存，原预测值保留', 'success');
      modal.close();
      await selectTask(st.task.id);
      await loadPrep();
    } catch (err) {
      toast(err.message, 'error');
      setBusy(e.target, false);
    }
  });
}

/* ------------------------------------------------------------------ */
/* 备餐计划                                                            */
/* ------------------------------------------------------------------ */
async function loadPrep() {
  const menu = currentMenu();
  const box = document.getElementById('prep-body');
  if (!menu || !box) return;
  try {
    const data = await api.get('/api/prep-plans', { menu_id: menu.id });
    st.prep = data;
    renderPrep();
  } catch (err) {
    st.prep = null;
    box.innerHTML = emptyState('尚未生成备餐计划', '先运行预测，再点击「生成草稿 / 确认计划」。', '备');
  }
}

function renderPrep() {
  const menu = currentMenu();
  const data = st.prep;
  const box = document.getElementById('prep-body');
  if (!menu || !box) return;
  const confirmed = (data?.plans || []).filter((p) => p.confirmed_qty !== null).length;
  box.innerHTML = `
    <div class="row row-wrap mb-16">
      ${statusBadge(menu.status, menu.status_label)}
      <span class="small muted">共 ${data?.plans?.length || 0} 道菜，已确认 ${confirmed} 道</span>
      <span class="spacer"></span>
      <button class="btn btn-ghost btn-sm" id="prep-draft">生成草稿</button>
      <button class="btn btn-sm" id="prep-confirm">确认备餐计划</button>
      ${['PREPARING', 'SERVING'].includes(menu.status) ? `<button class="btn btn-amber btn-sm" id="prep-serve">${menu.status === 'PREPARING' ? '开餐上架' : '已开餐'}</button>` : ''}
    </div>
    ${menu.status === 'ORDERING' ? '<div class="verify-result dup mb-16"><h4>当前仍在开放预订</h4><div class="small">确认备餐计划将提前结束本菜单的预订，请确认已完成截单或临时调整。</div></div>' : ''}
    <div class="table-wrap"><table class="table">
      <thead><tr><th>档口</th><th>菜品</th><th class="num">建议份数</th><th class="num">确认份数</th><th>配方</th></tr></thead>
      <tbody>${(data?.plans || []).map((p) => `<tr>
        <td>${esc(p.stall_name)}</td><td><b>${esc(p.dish_name)}</b></td>
        <td class="num">${num(p.plan_qty)}</td>
        <td class="num">${p.confirmed_qty === null ? '<span class="badge badge-amber">待确认</span>' : num(p.confirmed_qty)}</td>
        <td>${(data.dishes_without_recipe || []).includes(p.dish_name) ? '<span class="badge badge-red">缺配方</span>' : '<span class="badge badge-green">已展开</span>'}</td>
      </tr>`).join('') || '<tr><td colspan="5" class="table-empty">暂无备餐计划，点击「生成草稿」按预测结果生成。</td></tr>'}</tbody>
    </table></div>
    ${data?.material_requirements?.length ? `
      <div class="section-title mt-16 mb-8">原料需求</div>
      <div class="table-wrap"><table class="table">
        <thead><tr><th>原料</th><th class="num">需求</th><th class="num">库存</th><th class="num">缺口</th></tr></thead>
        <tbody>${data.material_requirements.map((r) => `<tr>
          <td>${esc(r.name)}</td><td class="num">${r.required_qty} ${esc(r.unit)}</td>
          <td class="num">${r.stock}</td><td class="num">${r.shortage > 0 ? `<span class="badge badge-red">${r.shortage}</span>` : '—'}</td>
        </tr>`).join('')}</tbody>
      </table></div>` : ''}`;

  document.getElementById('prep-draft')?.addEventListener('click', (e) => savePrep(false, e.target));
  document.getElementById('prep-confirm')?.addEventListener('click', (e) => savePrep(true, e.target));
  document.getElementById('prep-serve')?.addEventListener('click', async (e) => {
    if (menu.status === 'SERVING') return;
    const ok = await confirmDialog({
      title: '开餐上架', message: '开餐后已支付订单将转为「待取餐」，并推送取餐提醒。是否继续？', confirmText: '确认开餐',
    });
    if (!ok) return;
    setBusy(e.target, true, '处理中…');
    try {
      await api.post(`/api/menus/${menu.id}/serve`);
      toast('已开餐', 'success');
      await loadMenus();
    } catch (err) {
      toast(err.message, 'error');
      setBusy(e.target, false);
    }
  });
}

async function savePrep(confirm, btn) {
  const menu = currentMenu();
  if (!menu) return;
  if (confirm) {
    const ok = await confirmDialog({
      title: '确认备餐计划',
      message: '确认后按配方展开原料需求并生成领料单，菜单进入备餐阶段。若当前仍在开放预订，将提前结束预订。是否继续？',
      confirmText: '确认计划',
    });
    if (!ok) return;
  }
  setBusy(btn, true, '处理中…');
  try {
    const data = await api.post('/api/prep-plans', { menu_id: menu.id, confirm }, { idempotent: true });
    toast(confirm ? '备餐计划已确认' : '备餐草稿已生成', 'success');
    st.prep = data;
    await loadMenus();
  } catch (err) {
    toast(err.message, 'error');
    setBusy(btn, false);
  }
}

/* ------------------------------------------------------------------ */
/* 准确率 / 回测                                                       */
/* ------------------------------------------------------------------ */
async function showAccuracy() {
  const modal = openModal({
    title: '预测准确率',
    wide: true,
    body: '<div class="skeleton" style="height:160px"></div>',
    footer: '<button class="btn btn-ghost" data-act="close">关闭</button>',
  });
  modal.root.querySelector('[data-act="close"]').addEventListener('click', modal.close);
  try {
    const data = await api.get('/api/forecasts/accuracy', {
      canteen_id: st.canteenId, start_date: todayISO(-29), end_date: todayISO(),
    });
    modal.body.innerHTML = `
      <div class="grid grid-3 mb-16">
        <div class="stat"><div class="label">加权 MAPE</div><div class="value">${data.wmape === null ? '—' : pct(data.wmape)}</div><div class="foot">目标 ≤ 20%</div></div>
        <div class="stat amber"><div class="label">人工修正 WMAPE</div><div class="value">${data.manual_adjust_wmape === null ? '—' : pct(data.manual_adjust_wmape)}</div><div class="foot">${data.manual_adjust_samples} 个样本</div></div>
        <div class="stat"><div class="label">参与统计任务</div><div class="value">${data.task_count}</div><div class="foot">${esc(data.start_date)} 至 ${esc(data.end_date)}</div></div>
      </div>
      ${data.daily.length ? `<div class="table-wrap"><table class="table">
        <thead><tr><th>日期</th><th class="num">实际销量</th><th class="num">预测合计</th><th class="num">WMAPE</th><th class="num">单元数</th></tr></thead>
        <tbody>${data.daily.map((d) => `<tr><td>${esc(d.date)}</td><td class="num">${d.actual}</td>
          <td class="num">${d.pred}</td><td class="num">${pct(d.wmape)}</td><td class="num">${d.units}</td></tr>`).join('')}</tbody>
      </table></div>` : '<p class="muted small">统计区间内没有成功的预测任务或实际销量。</p>'}
      <p class="tiny muted mt-12">${esc(data.note || '')}</p>`;
  } catch (err) {
    modal.body.innerHTML = `<div class="verify-result fail"><h4>加载失败</h4><div class="small">${esc(err.message)}</div></div>`;
  }
}

async function runBacktest(e) {
  const btn = e.target;
  setBusy(btn, true, '回测中…');
  try {
    const data = await api.post(`/api/forecasts/backtest?canteen_id=${st.canteenId}&days=30`);
    const modal = openModal({
      title: '最近 30 天回测',
      wide: true,
      body: `
        <div class="grid grid-3 mb-16">
          <div class="stat ${data.meets_target ? '' : 'red'}"><div class="label">加权 MAPE</div><div class="value">${data.wmape === null ? '—' : pct(data.wmape)}</div><div class="foot">目标 ≤ 20%</div></div>
          <div class="stat"><div class="label">参与回测菜品</div><div class="value">${data.dish_models}</div><div class="foot">历史不足四周不参与</div></div>
          <div class="stat ${data.meets_target ? '' : 'amber'}"><div class="label">结论</div><div class="value value-text">${data.meets_target ? '达标' : '未达标'}</div><div class="foot">${esc(data.start_date)} 至 ${esc(data.end_date)}</div></div>
        </div>
        <div class="table-wrap"><table class="table">
          <thead><tr><th>日期</th><th class="num">实际</th><th class="num">预测</th><th class="num">WMAPE</th><th class="num">菜品数</th></tr></thead>
          <tbody>${data.daily.map((d) => `<tr><td>${esc(d.date)}</td><td class="num">${d.actual}</td>
            <td class="num">${d.pred}</td><td class="num">${pct(d.wmape)}</td><td class="num">${d.units}</td></tr>`).join('')}</tbody>
        </table></div>
        <p class="tiny muted mt-12">${esc(data.note || '')}</p>`,
      footer: '<button class="btn btn-ghost" data-act="close">关闭</button>',
    });
    modal.root.querySelector('[data-act="close"]').addEventListener('click', modal.close);
  } catch (err) {
    toast(err.message, 'error');
  } finally {
    setBusy(btn, false);
  }
}
