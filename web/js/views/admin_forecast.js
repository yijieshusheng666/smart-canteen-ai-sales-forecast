import {
  desk,
  params,
  table,
  dayShift,
  line,
  message,
  currentCanteen,
  total,
  panel,
  action,
  bar,
} from '../layout.js';
import { chart } from '../charts.js';
import { api } from '../api.js';
import {
  icon,
  esc,
  money,
  num,
  pct,
  fmtDateTime,
  mealLabel,
  statusBadge,
  toast,
  openModal,
  confirmDialog,
  setBusy,
  emptyState,
  todayISO,
} from '../ui.js';

const REASONS = ['临时活动', '设备故障', '供应商缺货', '天气预报突变', '其他'];
const st = {
  root: null,
  ctx: null,
  canteenId: null,
  menus: [],
  menuId: null,
  tasks: [],
  task: null,
  prep: null,
};

export async function renderAdminForecast(root, ctx) {
  st.root = root;
  st.ctx = ctx;
  st.canteenId = ctx.state.user.canteen_id || ctx.state.canteenId;
  st.task = null;
  await loadMenus();
}

function currentMenu() {
  return st.menus[0];
}

async function loadMenus() {
  const { root, ctx, canteenId } = st;
  const p = params();
  const [menus, info, accuracy, jobs] = await Promise.all([
    api.get('/api/menus', { serve_date: p.serve_date, canteen_id: canteenId }),
    api.get('/api/forecasts/analysis/overview', { serve_date: p.serve_date, meal_type: p.meal_type }),
    api.get('/api/forecasts/accuracy', {
      canteen_id: canteenId,
      meal_type: p.meal_type,
      start_date: dayShift(p.serve_date, -14),
      end_date: dayShift(p.serve_date, -1),
    }),
    api.get('/api/forecasts/jobs'),
  ]);
  if (!root.isConnected) return;
  st.menus = menus.menus.filter((m) => m.meal_type === p.meal_type);
  st.info = info;
  const units = Object.values(info.units);
  const cold = units.filter((u) => u.cold).length;
  const wx = info.weather;
  const trend =
    accuracy.daily.length >= 2
      ? panel(
          '近 14 日销量预测与置信区间',
          chart(accuracy.daily),
          '<small>实线 预测　虚线 实际　浅色 80% 区间</small>',
        )
      : panel(
          '近 14 日销量与同期基线',
          chart(info.trend),
          '<small>实线 四周均值　虚线 实际　浅色 同期范围</small>',
        );
  const weights = Object.entries(info.importance || {});
  const levels = [
    ['历史充足', units.length - cold],
    ['冷启动', cold],
    ['无历史', units.filter((u) => !u.days).length],
  ];
  const status = { RUNNING: '执行中', QUEUED: '等待执行', FAILED: '失败', SUCCESS: '已完成' };
  const job = jobs.jobs[0];
  const side = `<div class="chips"><span class="tag-sm">${esc(wx.condition)} ${wx.temp_high ?? ''}${wx.temp_high != null ? '℃' : ''} ${wx.source === 'mock' ? '· 模拟' : ''}</span><span class="tag-sm">校历 · ${info.calendar.is_holiday ? '节假日' : info.calendar.is_exam_week ? '考试周' : '教学周'}</span></div>
    <hr class="rule"><h3>${weights.length ? '特征权重 · 验证集置换' : '样本覆盖情况'}</h3>
    ${weights.length ? weights.map(([name, n]) => `<div class="mt-12">${line(esc(name), pct(n))}${bar(100 * n)}</div>`).join('') : levels.map(([name, n]) => `<div class="mt-12">${line(name, n + ' 道')}${bar((100 * n) / units.length)}</div>`).join('')}
    <hr class="rule"><b>算法模型</b><p class="small mt-8">HistGradientBoosting · ${info.version ? '已就绪' : '暂用规则'}</p><small class="muted">${esc(info.version || '暂无可用模型')}</small>
    <div class="tools mt-12">${action('train', '训练模型') + action('fc-backtest', '回测') + action('fc-accuracy', '准确率')}</div>
    <p id="job" class="small mt-12" role="status">${job ? esc((job.kind === 'TRAIN' ? '训练' : '回测') + ' · ' + status[job.status] + ' ' + (job.result?.error || '')) : ''}</p>
    <details><summary>历史预测</summary><div id="fc-tasks"></div></details>`;
  root.innerHTML = desk(
    [
      ['预测总份数', '—', '按本餐次汇总'],
      ['验证 WMAPE', pct(info.wmape), '激活版本 · 平均验证误差'],
      ['冷启动菜品', cold + '道', '历史少于 28 天'],
    ],
    trend +
      panel(
        '菜品预测明细',
        '<div class="dense" id="fc-detail"></div>',
        action('fc-fallback', '兜底预测') + action('fc-refresh', '刷新'),
      ) +
      panel('备餐计划', '<div class="pad" id="prep-body"></div>'),
    '预测因子与模型状态',
    side,
    action('fc-run', '生成预测', true),
  );
  root.querySelector('#fc-refresh').onclick = loadMenus;
  root.querySelector('#fc-run').onclick = (e) => runForecast(false, e.target);
  root.querySelector('#fc-fallback').onclick = (e) => runForecast(true, e.target);
  root.querySelector('#fc-backtest').onclick = runBacktest;
  root.querySelector('#fc-accuracy').onclick = showAccuracy;
  root.querySelector('#train').onclick = async (e) => {
    const btn = e.target;
    setBusy(btn, true, '训练中…');
    try {
      await runJob('train');
      if (root.isConnected) await loadMenus();
    } catch (err) {
      toast(err.message, 'error');
    } finally {
      setBusy(btn, false);
    }
  };
  if (!currentMenu()) {
    root.querySelector('#fc-detail').innerHTML = message('该日期餐次未排期，请在顶部选择其他日期或餐次。');
    root.querySelector('#fc-run').disabled = true;
    root.querySelector('#fc-fallback').disabled = true;
    return;
  }
  await loadTasks();
}

async function runJob(kind) {
  const label = st.root.querySelector('#job');
  let job = await api.post(`/api/forecasts/${kind}?canteen_id=${st.canteenId}&days=30`);
  for (let i = 0; i < 150 && ['QUEUED', 'RUNNING'].includes(job.status); i++) {
    label.textContent = '任务 #' + job.id + (job.status === 'RUNNING' ? ' 执行中' : ' 排队中');
    await new Promise((resolve) => setTimeout(resolve, 2000));
    if (!label.isConnected) throw new Error('任务已转入后台');
    job = await api.get('/api/forecasts/jobs/' + job.id);
  }
  if (job.status !== 'SUCCESS') {
    label.textContent = job.result?.error || '任务仍未完成，请检查后台调度器';
    throw new Error(label.textContent);
  }
  label.textContent = '任务完成';
  return job.result;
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
      ? `<div class="task-list">${st.tasks
          .map(
            (t) => `<button class="task-item ${st.task?.id === t.id ? 'active' : ''}" data-task="${t.id}">
          <span>${statusBadge(t.status, t.status === 'SUCCESS' ? '成功' : t.status)}</span>
          <span class="v">#${t.id} · ${esc(t.model_version || '')}</span>
          <span class="spacer"></span>
          <span class="tiny muted">${esc(String(t.finished_at || t.started_at || '').slice(11, 19))}</span>
        </button>`,
          )
          .join('')}</div>`
      : emptyState('还没有预测任务', '点击「生成预测」立即运行一次，或等待截单后自动触发。', '空');
    taskBox.querySelectorAll('[data-task]').forEach((btn) => {
      btn.addEventListener('click', () => selectTask(Number(btn.dataset.task)));
    });
    if (st.tasks.length) await selectTask(st.tasks[0].id);
    else {
      st.task = null;
      detail.innerHTML = emptyState('暂无预测结果', '生成预测后可在此查看分菜品建议份数与置信区间。', '预');
    }
    await loadPrep();
  } catch (err) {
    detail.innerHTML = emptyState('加载失败', err.message, '!');
  }
}

async function selectTask(taskId) {
  try {
    const data = await api.get(`/api/forecasts/${taskId}`);
    st.task = data.task;
    document
      .querySelectorAll('#fc-tasks [data-task]')
      .forEach((b) => b.classList.toggle('active', Number(b.dataset.task) === taskId));
    renderTaskDetail();
  } catch (err) {
    toast(err.message, 'error');
  }
}

function renderTaskDetail() {
  const t = st.task;
  const box = document.getElementById('fc-detail');
  if (!t) return;
  st.root.querySelector('.metrics strong').textContent = total(t.results, (r) => r.final_qty) + '份';
  st.root.querySelector('#fc-run').textContent = '重新触发预测';
  const rows = t.results
    .map((r) => {
      const unit = st.info.units[r.stall_id + '-' + r.dish_id];
      const stall = currentCanteen().stalls.find((s) => s.id === r.stall_id);
      return `<tr><td>${esc(r.dish_name)}<small class="muted">　${esc(stall?.name)}</small></td><td>${unit?.mean ?? '—'}</td><td>${r.pred_qty}</td><td>${r.lower_bound}–${r.upper_bound}</td><td title="${esc(r.adjust_reason)}">${r.final_qty} 份</td><td><button class="mini" data-adjust="${r.id}">调整</button></td></tr>`;
    })
    .join('');
  box.innerHTML =
    table(['菜品名称', '历史均值', '预测', '80% 区间', '建议备餐', '操作'], rows) +
    `<p class="pad tiny muted">${t.fallback ? '规则兜底' : '模型版本'} · ${esc(t.model_version)}</p>`;
  box
    .querySelectorAll('[data-adjust]')
    .forEach((btn) => (btn.onclick = () => openAdjust(Number(btn.dataset.adjust))));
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
  const result = (st.task?.results || []).find((r) => r.id === dishId);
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
        dish_id: result.dish_id,
        stall_id: result.stall_id,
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
      <tbody>${
        (data?.plans || [])
          .map(
            (p) => `<tr>
        <td>${esc(p.stall_name)}</td><td><b>${esc(p.dish_name)}</b></td>
        <td class="num">${num(p.plan_qty)}</td>
        <td class="num">${p.confirmed_qty === null ? '<span class="badge badge-amber">待确认</span>' : num(p.confirmed_qty)}</td>
        <td>${(data.dishes_without_recipe || []).includes(p.dish_name) ? '<span class="badge badge-red">缺配方</span>' : '<span class="badge badge-green">已展开</span>'}</td>
      </tr>`,
          )
          .join('') ||
        '<tr><td colspan="5" class="table-empty">暂无备餐计划，点击「生成草稿」按预测结果生成。</td></tr>'
      }</tbody>
    </table></div>
    ${
      data?.material_requirements?.length
        ? `
      <div class="section-title mt-16 mb-8">原料需求</div>
      <div class="table-wrap"><table class="table">
        <thead><tr><th>原料</th><th class="num">需求</th><th class="num">库存</th><th class="num">缺口</th></tr></thead>
        <tbody>${data.material_requirements
          .map(
            (r) => `<tr>
          <td>${esc(r.name)}</td><td class="num">${r.required_qty} ${esc(r.unit)}</td>
          <td class="num">${r.stock}</td><td class="num">${r.shortage > 0 ? `<span class="badge badge-red">${r.shortage}</span>` : '—'}</td>
        </tr>`,
          )
          .join('')}</tbody>
      </table></div>`
        : ''
    }`;

  document.getElementById('prep-draft')?.addEventListener('click', (e) => savePrep(false, e.target));
  document.getElementById('prep-confirm')?.addEventListener('click', (e) => savePrep(true, e.target));
  document.getElementById('prep-serve')?.addEventListener('click', async (e) => {
    if (menu.status === 'SERVING') return;
    const ok = await confirmDialog({
      title: '开餐上架',
      message: '开餐后已支付订单将转为「待取餐」，并推送取餐提醒。是否继续？',
      confirmText: '确认开餐',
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
      message:
        '确认后按配方展开原料需求并生成领料单，菜单进入备餐阶段。若当前仍在开放预订，将提前结束预订。是否继续？',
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
      canteen_id: st.canteenId,
      start_date: todayISO(-29),
      end_date: todayISO(),
    });
    modal.body.innerHTML = `
      <div class="grid grid-3 mb-16">
        <div class="stat"><div class="label">加权 MAPE</div><div class="value">${data.wmape === null ? '—' : pct(data.wmape)}</div><div class="foot">目标 ≤ 20%</div></div>
        <div class="stat amber"><div class="label">人工修正 WMAPE</div><div class="value">${data.manual_adjust_wmape === null ? '—' : pct(data.manual_adjust_wmape)}</div><div class="foot">${data.manual_adjust_samples} 个样本</div></div>
        <div class="stat"><div class="label">参与统计任务</div><div class="value">${data.task_count}</div><div class="foot">${esc(data.start_date)} 至 ${esc(data.end_date)}</div></div>
      </div>
      ${
        data.daily.length
          ? `<div class="table-wrap"><table class="table">
        <thead><tr><th>日期</th><th class="num">实际销量</th><th class="num">预测合计</th><th class="num">WMAPE</th><th class="num">单元数</th></tr></thead>
        <tbody>${data.daily
          .map(
            (d) => `<tr><td>${esc(d.date)}</td><td class="num">${d.actual}</td>
          <td class="num">${d.pred}</td><td class="num">${pct(d.wmape)}</td><td class="num">${d.units}</td></tr>`,
          )
          .join('')}</tbody>
      </table></div>`
          : '<p class="muted small">统计区间内没有成功的预测任务或实际销量。</p>'
      }
      <p class="tiny muted mt-12">${esc(data.note || '')}</p>`;
  } catch (err) {
    modal.body.innerHTML = `<div class="verify-result fail"><h4>加载失败</h4><div class="small">${esc(err.message)}</div></div>`;
  }
}

async function runBacktest(e) {
  const btn = e.target;
  setBusy(btn, true, '回测中…');
  try {
    const data = await runJob('backtest');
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
          <tbody>${data.daily
            .map(
              (d) => `<tr><td>${esc(d.date)}</td><td class="num">${d.actual}</td>
            <td class="num">${d.pred}</td><td class="num">${pct(d.wmape)}</td><td class="num">${d.units}</td></tr>`,
            )
            .join('')}</tbody>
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
