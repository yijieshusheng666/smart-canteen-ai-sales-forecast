import { api } from '../api.js';
import { esc, fmtDateTime, pct, toast, setBusy, renderPager } from '../ui.js';
import { desk, photo, panel, selectRows, line, message, action, total } from '../layout.js';

const stars = (score) =>
  `<span class="stars" aria-label="${score}分">${'★'.repeat(Math.round(score))}${'☆'.repeat(5 - Math.round(score))}</span>`;
const labels = { APPROVED: '已公开', HIDDEN: '已屏蔽', PENDING_REVIEW: '待审核' };
const templates = [
  '感谢您的反馈，我们会继续优化口味。',
  '已将建议转交档口，后续会跟进改进。',
  '您的意见已记录，谢谢。',
];

export async function renderAdminReviews(root) {
  let filter = '';
  async function load(page = 1) {
    const d = await api.get('/api/reviews', { page, size: 20, status: filter });
    const count = total(d.summary, (i) => i.count);
    const avg = count ? total(d.summary, (i) => i.avg_score * i.count) / count : 0;
    const tabs = `<div class="chips">${[
      ['', '全部'],
      ['PENDING_REVIEW', '待审核'],
      ['APPROVED', '已公开'],
      ['HIDDEN', '已屏蔽'],
    ]
      .map(([k, t]) => `<button data-filter="${k}" aria-pressed="${filter === k}">${t}</button>`)
      .join('')}</div>`;
    const rows = d.list
      .map(
        (r) => `<article class="pad" style="border-bottom:1px solid var(--line)" data-select="${r.id}">
      <div class="spread small"><span>${esc(r.account)} · ${fmtDateTime(r.created_at)}</span>
      <span class="badge ${r.status === 'APPROVED' ? 'badge-green' : r.status === 'HIDDEN' ? 'badge-gray' : 'badge-amber'}">${labels[r.status]}</span></div>
      <div class="inline mt-8">${photo(r)}<div style="min-width:110px"><b>${esc(r.dish_name)}</b><br>${stars(r.avg_score)}</div><div style="border-left:1px solid var(--line);padding-left:15px;overflow-wrap:anywhere">${esc(r.content || '仅评分')}${r.reply ? `<p class="small muted">回复 · ${esc(r.reply)}</p>` : ''}</div></div></article>`,
      )
      .join('');
    root.innerHTML = desk(
      [
        [
          '综合评分',
          avg ? avg.toFixed(1) + ' / 5.0 <span class="stars">★</span>' : '—',
          count + ' 条公开评价',
        ],
        ['待审核评价', d.pending + ' 条', '命中敏感词后转人工审核'],
        ['低分预警', d.low_score_alerts.length + ' 道', '平均评分低于 ' + d.low_score_threshold + ' 分'],
      ],
      panel(
        '就餐者评价流',
        (rows || message('暂无符合条件的评价')) + '<div class="pagination" id="rv-pager"></div>',
        tabs,
      ),
      '评价审核与回复',
      message('请选择一条评价'),
    );
    renderPager(root.querySelector('#rv-pager'), page, d.total, d.size, load);
    root.querySelectorAll('[data-filter]').forEach(
      (b) =>
        (b.onclick = () => {
          filter = b.dataset.filter;
          load();
        }),
    );
    selectRows(root, (id) => {
      const r = d.list.find((i) => i.id === id);
      const side = root.querySelector('.side-body');
      side.innerHTML = `<div class="inset"><b>${esc(r.account + ' · ' + r.dish_name)}</b> ${stars(r.avg_score)}<p class="mt-8">${esc(r.content)}</p></div>
        <h3 class="mt-16">审核操作</h3><div class="tools mt-12"><label><input type="radio" name="decision" value="APPROVED" ${r.status !== 'HIDDEN' ? 'checked' : ''}> 通过并公开</label><label><input type="radio" name="decision" value="HIDDEN" ${r.status === 'HIDDEN' ? 'checked' : ''}> 屏蔽隐藏</label></div><hr class="rule">
        <label class="field">快捷回复<textarea class="textarea" maxlength="500" placeholder="输入回复，留空只审核">${esc(r.reply)}</textarea></label>
        <div class="chips">${['感谢反馈', '改进优化', '已记录'].map((t, i) => `<button data-copy="${i}">${t}</button>`).join('')}</div>`;
      const text = side.querySelector('textarea');
      side.querySelectorAll('[data-copy]').forEach(
        (b) =>
          (b.onclick = () => {
            text.value = templates[b.dataset.copy];
          }),
      );
      root.querySelector('.side-foot')?.remove();
      side.insertAdjacentHTML(
        'afterend',
        `<div class="side-foot">${action('submit-review', '提交审核并回复', true)}</div>`,
      );
      root.querySelector('#submit-review').onclick = async (e) => {
        const btn = e.target;
        setBusy(btn, true);
        try {
          await api.post(`/api/reviews/${id}/reply`, {
            content: text.value.trim(),
            decision: side.querySelector('input:checked').value,
          });
          toast('审核结果已保存', 'success');
          await load(page);
        } catch (err) {
          toast(err.message, 'error');
          setBusy(btn, false);
        }
      };
    });
    root.querySelector('[data-select]')?.click();
  }
  await load();
}
