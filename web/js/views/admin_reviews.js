import { api } from '../api.js';
import {
  icon,
  esc, fmtDateTime, statusBadge, stars, toast, openModal, setBusy, emptyState,
  renderPager, pct,
} from '../ui.js';

const st = { root: null, ctx: null, page: 1, size: 20, status: '', data: null };
const REVIEW_TABS = [['', '全部评价'], ['PENDING_REVIEW', '待审核'], ['APPROVED', '已展示']];

export async function renderAdminReviews(root, ctx) {
  st.root = root;
  st.ctx = ctx;
  root.innerHTML = `
    <div class="page-head">
      <div><h1>评价处理</h1><div class="desc">评价按菜品与档口汇总，低分自动提醒。含敏感词的内容需审核后展示，管理员回复同样经过审核。</div></div>
      <div class="page-actions">
        <button class="btn btn-ghost" id="rv-refresh">${icon('refresh')}刷新</button>
      </div>
    </div>
    <div class="tabs mb-16" id="rv-tabs">
      ${REVIEW_TABS.map(([v, l]) => `<button class="tab ${v === st.status ? 'active' : ''}" data-status="${v}">${l}</button>`).join('')}
    </div>
    <div id="rv-stage"><div class="skeleton" style="height:224px"></div></div>`;
  document.getElementById('rv-refresh').addEventListener('click', () => load(1));
  document.getElementById('rv-tabs').addEventListener('click', (e) => {
    const t = e.target.closest('[data-status]');
    if (!t || t.dataset.status === st.status) return;
    st.status = t.dataset.status;
    document.querySelectorAll('#rv-tabs .tab').forEach((x) => x.classList.toggle('active', x === t));
    load(1);
  });
  await load(1);
}

async function load(page = 1) {
  st.page = page;
  const stage = document.getElementById('rv-stage');
  try {
    st.data = await api.get('/api/reviews', { page, size: st.size, status: st.status || undefined });
    render();
  } catch (err) {
    stage.innerHTML = `<div class="card">${emptyState('加载失败', err.message, '!')}</div>`;
  }
}

function render() {
  const d = st.data;
  const stage = document.getElementById('rv-stage');
  // 待审核的排最前（当前页内排序）
  const list = [...d.list].sort((a, b) => (b.status === 'PENDING_REVIEW' ? 1 : 0) - (a.status === 'PENDING_REVIEW' ? 1 : 0));
  stage.innerHTML = `
    ${d.low_score_alerts?.length ? `<div class="verify-result fail mb-16">
      <h4>${icon('alert')}低分提醒（均分低于 ${d.low_score_threshold}）</h4>
      <div class="small">${d.low_score_alerts.map((s) => `${esc(s.dish_name)}（均分 ${s.avg_score}，${s.count} 条）`).join('；')}</div>
    </div>` : ''}
    <div class="grid grid-3 mb-16">
      ${(d.summary || []).slice(0, 6).map((s) => `<div class="stat ${s.low ? 'red' : ''}">
        <div class="label">${esc(s.dish_name)}</div>
        <div class="value">${s.avg_score}<small>/ 5</small></div>
        <div class="foot">${s.count} 条评价 · ${stars(s.avg_score)}</div>
      </div>`).join('') || '<div class="stat"><div class="label">评价汇总</div><div class="value">—</div><div class="foot">暂无数据</div></div>'}
    </div>
    <div class="card">
      <div class="card-head"><h3>评价列表</h3><span class="hint">共 ${d.total} 条 · 待审核的排最前</span></div>
      <div class="card-body">
        ${list.length ? `<div class="table-wrap"><table class="table">
          <thead><tr><th>菜品 / 档口</th><th class="num">均分</th><th>内容</th><th>状态</th><th>回复</th><th>时间</th><th class="actions">操作</th></tr></thead>
          <tbody>${list.map((r) => `<tr class="${r.status === 'PENDING_REVIEW' ? 'row-warn' : ''}">
            <td><b>${esc(r.dish_name)}</b><div class="tiny muted">${esc(r.stall_name || '')}</div></td>
            <td class="num">${stars(r.avg_score)}<div class="tiny muted">${r.avg_score}</div></td>
            <td class="small cell-text">${esc(r.content || '—')}</td>
            <td>${r.status === 'APPROVED' ? '<span class="badge badge-green">已展示</span>' : '<span class="badge badge-amber">待审核</span>'}</td>
            <td class="small">${r.reply ? esc(r.reply) : '<span class="muted">—</span>'}</td>
            <td class="tiny muted">${esc(fmtDateTime(r.created_at))}</td>
            <td class="actions"><button class="btn btn-ghost btn-sm" data-reply="${r.id}" data-dish="${esc(r.dish_name)}">回复</button></td>
          </tr>`).join('')}</tbody>
        </table></div>` : emptyState('暂无评价', '就餐者取餐完成后可以评分与留言。', '星')}
      </div>
      <div class="pagination" id="rv-pager"></div>
    </div>`;
  renderPager(document.getElementById('rv-pager'), d.page, d.total, d.size, (p) => load(p));
  stage.querySelectorAll('[data-reply]').forEach((b) => {
    b.addEventListener('click', () => openReply(Number(b.dataset.reply), b.dataset.dish));
  });
}

function openReply(id, dishName) {
  const modal = openModal({
    title: `回复评价 · ${dishName}`,
    body: `<div class="field"><label>回复内容</label>
      <textarea class="textarea" id="reply-content" maxlength="500" placeholder="感谢反馈，我们会持续改进…"></textarea>
      <span class="hint">回复内容将经过敏感词过滤，进入审核流程。</span></div>`,
    footer: `<button class="btn btn-ghost" data-act="cancel">取消</button><button class="btn" id="reply-save">提交回复</button>`,
  });
  modal.root.querySelector('[data-act="cancel"]').addEventListener('click', modal.close);
  modal.root.querySelector('#reply-save').addEventListener('click', async (e) => {
    const content = modal.root.querySelector('#reply-content').value.trim();
    if (!content) { toast('请输入回复内容', 'warn'); return; }
    setBusy(e.target, true, '提交中…');
    try {
      await api.post(`/api/reviews/${id}/reply`, { content });
      toast('回复已提交', 'success');
      modal.close();
      await load(st.page);
    } catch (err) {
      toast(err.message, 'error');
      setBusy(e.target, false);
    }
  });
}
