import { desk, panel, photo, line, bar, selectRows, total, table, action } from '../layout.js';
import { api } from '../api.js';
import { esc, toast, openModal, setBusy, emptyState, catGlyph, catClass, icon, debounce } from '../ui.js';

const st = { root: null, ctx: null, dishes: [], materials: [], selectedId: null, keyword: '' };

export async function renderNutrition(root, ctx) {
  st.root = root;
  const [d, m] = await Promise.all([api.get('/api/dishes'), api.get('/api/materials')]);
  st.dishes = d.dishes;
  st.materials = m.materials;
  renderDishList();
}

function renderDishList() {
  const dishes = st.dishes;
  const covered = dishes.filter((d) => d.nutrition?.recipe.length);
  const allergens = dishes.filter((d) => d.nutrition?.allergens.length);
  const rows = dishes
    .map((d) => {
      const n = d.nutrition || {};
      return `<tr data-select="${d.id}"><td>${esc(d.name)}</td><td>${Math.round(n.calories || 0)} kcal</td><td>${n.protein || 0}g</td><td>${n.fat || 0}g</td>
    <td><span class="badge ${n.allergens?.length ? 'badge-amber' : 'badge-gray'}">${esc(n.allergens?.join(' / ') || '未标注')}</span></td>
    <td>${n.recipe?.length ? '<span class="badge badge-green">已标注</span>' : '待补全'}</td></tr>`;
    })
    .join('');
  const root = st.root;
  root.innerHTML = desk(
    [
      ['已标注菜品', covered.length + ' / ' + dishes.length, '按配方计算每份营养'],
      ['含过敏原菜品', allergens.length + '道', '由原料标签推导'],
      [
        '平均热量',
        covered.length
          ? Math.round(total(covered, (d) => d.nutrition.calories) / covered.length) + ' kcal'
          : '—',
        '已标注菜品均值',
      ],
    ],
    panel(
      '菜品营养与过敏原台账',
      table(['菜品名称', '热量', '蛋白质', '脂肪', '过敏原标签', '标注状态'], rows),
      '<input class="compact" id="nt-search" placeholder="搜索菜品">',
    ),
    '营养素结构与编辑',
    '',
  );
  root.querySelector('#nt-search').oninput = (e) =>
    root
      .querySelectorAll('[data-select]')
      .forEach((row) => (row.hidden = !row.cells[0].textContent.includes(e.target.value)));
  selectRows(root, (id) => {
    st.selectedId = id;
    const d = dishes.find((x) => x.id === id),
      n = d.nutrition || {};
    const kcal = (n.carb || 0) * 4 + (n.protein || 0) * 4 + (n.fat || 0) * 9;
    root.querySelector('.side-body').innerHTML =
      `<div class="inset food-line">${photo(d)}<div><b>${esc(d.name)}</b><small>当前选中菜品</small></div></div>
      <h3 class="mt-16">宏量营养素</h3>${[
        ['碳水化合物', n.carb, 4, '#e4a049'],
        ['蛋白质', n.protein, 4, '#df7954'],
        ['脂肪', n.fat, 9, '#e8b261'],
      ]
        .map(([t, g, k, c]) => {
          const share = Math.round((100 * (g || 0) * k) / (kcal || 1));
          return `<div class="mt-12">${line(t + '　' + share + '%', (g || 0) + 'g')}${bar(share, c)}</div>`;
        })
        .join(
          '',
        )}<h3 class="mt-16">过敏原标识</h3><div class="chips mt-8">${(n.allergens || []).map((a) => `<span class="badge badge-amber">${esc(a)}</span>`).join('') || '暂无标识'}</div>
      <h3 class="mt-16">菜品标签</h3><p class="mt-8">${esc(d.taste_tags.join(' · '))}</p>`;
    root.querySelector('.side-foot')?.remove();
    root
      .querySelector('.work-side')
      .insertAdjacentHTML(
        'beforeend',
        `<div class="side-foot">${action('nt-edit', '编辑配方与营养标注', true)}</div>`,
      );
    root.querySelector('#nt-edit').onclick = renderEditor;
  });
  (root.querySelector(`[data-select="${st.selectedId}"]`) || root.querySelector('[data-select]'))?.click();
}

function renderEditor() {
  const dish = st.dishes.find((d) => d.id === st.selectedId);
  if (!dish) return;
  const modal = openModal({ title: '营养标注', wide: true });
  const box = modal.body;
  const recipe = (dish.nutrition?.recipe || []).map((r) => ({
    material_id: r.material_id,
    qty: r.qty_per_serving,
  }));
  box.innerHTML = `
    <div class="card-head">
      <div class="row"><span class="glyph-lg">${catGlyph(dish.category)}</span>
        <div><h3>${esc(dish.name)}</h3><span class="hint">${esc(dish.category)} · ${esc(dish.taste_tags?.join(' / ') || '')}</span></div>
      </div>
      <div class="row"><button class="btn btn-ghost btn-sm" id="nt-add">${icon('plus')}添加原料</button>
        <button class="btn btn-sm" id="nt-save">保存配方</button></div>
    </div>
    <div class="card-body">
      <div class="row mb-8"><span class="section-title">配方（每份用量）</span><span class="spacer"></span>
        <span class="tiny muted" id="nt-total">尚未添加原料</span></div>
      <div id="nt-rows"></div>
      <div class="mt-16">
        <div class="section-title mb-8">营养预览（每份）</div>
        <div class="nutrition-preview" id="nt-preview"></div>
      </div>
      <div class="mt-16" id="nt-allergens"></div>
      <p class="tiny muted mt-12">换算口径：每 100g 食物成分 × 用量（kg）/ 0.1kg。配方保存后自动重算并覆盖菜品营养标签，修改留痕。</p>
    </div>`;

  const rowsBox = document.getElementById('nt-rows');
  const addRow = (materialId = '', qty = '') => {
    const row = document.createElement('div');
    row.className = 'recipe-row';
    row.innerHTML = `
      <select class="select input-sm recipe-material">
        <option value="">选择原料</option>
        ${st.materials.map((m) => `<option value="${m.id}" ${String(m.id) === String(materialId) ? 'selected' : ''}>${esc(m.name)}（${esc(m.unit)}）${m.allergens?.length ? ' · 含' + esc(m.allergens.join('/')) : ''}</option>`).join('')}
      </select>
      <input class="input input-sm recipe-qty" type="number" min="0.001" step="0.001" placeholder="每份用量" value="${qty}" />
      <button class="btn btn-ghost btn-sm recipe-del" title="删除">×</button>`;
    rowsBox.appendChild(row);
    row.querySelector('.recipe-del').addEventListener('click', () => {
      row.remove();
      updatePreview();
    });
    row.querySelectorAll('select, input').forEach((el) => el.addEventListener('input', updatePreview));
  };

  if (recipe.length) recipe.forEach((r) => addRow(r.material_id, r.qty));
  else addRow();

  document.getElementById('nt-add').addEventListener('click', () => addRow());
  document.getElementById('nt-save').addEventListener('click', saveRecipe);

  function collect() {
    const rows = [...rowsBox.querySelectorAll('.recipe-row')];
    return rows
      .map((r) => ({
        material_id: Number(r.querySelector('.recipe-material').value),
        qty: Number(r.querySelector('.recipe-qty').value),
      }))
      .filter((r) => r.material_id && r.qty > 0);
  }

  function updatePreview() {
    const rows = collect();
    const totals = { calories: 0, protein: 0, fat: 0, carb: 0, sodium: 0 };
    const allergens = new Set();
    rows.forEach((r) => {
      const m = st.materials.find((x) => x.id === r.material_id);
      if (!m) return;
      const factor = (r.qty * 1000) / 100;
      Object.keys(totals).forEach((k) => {
        totals[k] += Number(m.per_100g[k] || 0) * factor;
      });
      (m.allergens || []).forEach((a) => allergens.add(a));
    });
    document.getElementById('nt-preview').innerHTML = `
      <div class="nutrition-cell"><b>${Math.round(totals.calories)}</b><span>千卡</span></div>
      <div class="nutrition-cell"><b>${totals.protein.toFixed(1)}g</b><span>蛋白质</span></div>
      <div class="nutrition-cell"><b>${totals.fat.toFixed(1)}g</b><span>脂肪</span></div>
      <div class="nutrition-cell"><b>${totals.carb.toFixed(1)}g</b><span>碳水</span></div>
      <div class="nutrition-cell"><b>${Math.round(totals.sodium)}mg</b><span>钠</span></div>`;
    const totalQty = rows.reduce((s, r) => s + r.qty, 0);
    const totalEl = document.getElementById('nt-total');
    if (totalEl)
      totalEl.textContent = rows.length
        ? `${rows.length} 种原料 · 合计 ${totalQty.toFixed(3)} kg/L`
        : '尚未添加原料';
    document.getElementById('nt-allergens').innerHTML = rows.length
      ? `<div class="small"><b>过敏原：</b>${allergens.size ? [...allergens].map((a) => `<span class="badge badge-red">${esc(a)}</span>`).join(' ') : '<span class="muted">无常见过敏原</span>'}</div>`
      : '';
  }
  updatePreview();

  async function saveRecipe(e) {
    const rows = collect();
    if (!rows.length) {
      toast('请至少添加一种原料', 'warn');
      return;
    }
    const seen = new Set();
    for (const r of rows) {
      if (seen.has(r.material_id)) {
        toast('同一原料不可重复添加', 'warn');
        return;
      }
      seen.add(r.material_id);
    }
    setBusy(e.target, true, '保存中…');
    try {
      const data = await api.put(`/api/dishes/${dish.id}/nutrition`, {
        recipe: rows.map((r) => ({ material_id: r.material_id, qty_per_serving: r.qty })),
      });
      dish.nutrition = data.nutrition;
      toast('配方已保存，营养标签已重算', 'success');
      modal.close();
      renderDishList();
    } catch (err) {
      toast(err.message, 'error');
      setBusy(e.target, false);
    }
  }
}
