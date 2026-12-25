import { api } from '../api.js';
import { esc, toast, openModal, setBusy, emptyState, catGlyph, catClass, icon, debounce } from '../ui.js';

const st = { root: null, ctx: null, dishes: [], materials: [], selectedId: null, keyword: '' };

export async function renderNutrition(root, ctx) {
  st.root = root;
  st.ctx = ctx;
  root.innerHTML = `
    <div class="page-head">
      <div><h1>营养标签</h1><div class="desc">为每道菜维护配方（原料与用量），系统依据食物成分表自动计算热量、蛋白质、脂肪、碳水与钠，并从原料属性推导常见八类过敏原。</div></div>
      <div class="page-actions"><span class="badge badge-green" id="nt-coverage">—</span></div>
    </div>
    <div class="recipe-layout">
      <div class="card">
        <div class="card-head"><h3>菜品</h3>
          <input class="input input-sm w-160" id="nt-search" placeholder="搜索菜名" /></div>
        <div class="card-body dish-list" id="nt-dishes"><div class="skeleton" style="height:160px"></div></div>
      </div>
      <div class="card" id="nt-editor">${emptyState('选择一道菜', '在左侧选择菜品后维护配方。', '营')}</div>
    </div>`;
  document.getElementById('nt-search').addEventListener('input', debounce((e) => {
    st.keyword = e.target.value.trim().toLowerCase();
    renderDishList();
  }, 200));
  try {
    const [dishes, materials] = await Promise.all([
      api.get('/api/dishes', { include_inactive: true }),
      api.get('/api/materials'),
    ]);
    st.dishes = dishes.dishes || [];
    st.materials = materials.materials || [];
    if (!st.selectedId && st.dishes.length) st.selectedId = st.dishes[0].id;
    renderDishList();
    if (st.selectedId) renderEditor();
  } catch (err) {
    document.getElementById('nt-dishes').innerHTML = emptyState('加载失败', err.message, '!');
    toast(err.message, 'error');
  }
}

function activeDishes() {
  return st.dishes.filter((d) => d.status === 'ACTIVE');
}

function renderDishList() {
  const list = document.getElementById('nt-dishes');
  const active = activeDishes();
  const covered = active.filter((d) => d.nutrition?.recipe?.length).length;
  document.getElementById('nt-coverage').textContent = `营养标签覆盖 ${covered}/${active.length}`;
  const visible = st.keyword
    ? st.dishes.filter((d) => d.name.toLowerCase().includes(st.keyword) || (d.category || '').toLowerCase().includes(st.keyword))
    : st.dishes;
  if (!visible.length) {
    list.innerHTML = emptyState('没有匹配的菜品', '换个关键词试试。', '查');
    return;
  }
  list.innerHTML = visible.map((d) => `
    <button class="dish-list-item ${d.id === st.selectedId ? 'active' : ''}" data-dish="${d.id}">
      <span class="glyph">${catGlyph(d.category)}</span>
      <span class="n">${esc(d.name)}<div class="c">${esc(d.category)} · ${esc(d.status === 'ACTIVE' ? '在售' : '停用')}</div></span>
      ${d.nutrition?.recipe?.length ? '<span class="badge badge-green">已维护</span>' : '<span class="badge badge-amber">未维护</span>'}
    </button>`).join('');
  list.querySelectorAll('[data-dish]').forEach((b) => {
    b.addEventListener('click', () => {
      st.selectedId = Number(b.dataset.dish);
      renderDishList();
      renderEditor();
    });
  });
}

function renderEditor() {
  const dish = st.dishes.find((d) => d.id === st.selectedId);
  if (!dish) return;
  const box = document.getElementById('nt-editor');
  const recipe = (dish.nutrition?.recipe || []).map((r) => ({ material_id: r.material_id, qty: r.qty_per_serving }));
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
    row.querySelector('.recipe-del').addEventListener('click', () => { row.remove(); updatePreview(); });
    row.querySelectorAll('select, input').forEach((el) => el.addEventListener('input', updatePreview));
  };

  if (recipe.length) recipe.forEach((r) => addRow(r.material_id, r.qty));
  else addRow();

  document.getElementById('nt-add').addEventListener('click', () => addRow());
  document.getElementById('nt-save').addEventListener('click', saveRecipe);

  function collect() {
    const rows = [...rowsBox.querySelectorAll('.recipe-row')];
    return rows.map((r) => ({
      material_id: Number(r.querySelector('.recipe-material').value),
      qty: Number(r.querySelector('.recipe-qty').value),
    })).filter((r) => r.material_id && r.qty > 0);
  }

  function updatePreview() {
    const rows = collect();
    const totals = { calories: 0, protein: 0, fat: 0, carb: 0, sodium: 0 };
    const allergens = new Set();
    rows.forEach((r) => {
      const m = st.materials.find((x) => x.id === r.material_id);
      if (!m) return;
      const factor = (r.qty * 1000) / 100;
      Object.keys(totals).forEach((k) => { totals[k] += Number(m.per_100g[k] || 0) * factor; });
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
    if (totalEl) totalEl.textContent = rows.length ? `${rows.length} 种原料 · 合计 ${totalQty.toFixed(3)} kg/L` : '尚未添加原料';
    document.getElementById('nt-allergens').innerHTML = rows.length
      ? `<div class="small"><b>过敏原：</b>${allergens.size ? [...allergens].map((a) => `<span class="badge badge-red">${esc(a)}</span>`).join(' ') : '<span class="muted">无常见过敏原</span>'}</div>`
      : '';
  }
  updatePreview();

  async function saveRecipe(e) {
    const rows = collect();
    if (!rows.length) { toast('请至少添加一种原料', 'warn'); return; }
    const seen = new Set();
    for (const r of rows) {
      if (seen.has(r.material_id)) { toast('同一原料不可重复添加', 'warn'); return; }
      seen.add(r.material_id);
    }
    setBusy(e.target, true, '保存中…');
    try {
      const data = await api.put(`/api/dishes/${dish.id}/nutrition`, {
        recipe: rows.map((r) => ({ material_id: r.material_id, qty_per_serving: r.qty })),
      });
      dish.nutrition = data.nutrition;
      toast('配方已保存，营养标签已重算', 'success');
      renderDishList();
      renderEditor();
    } catch (err) {
      toast(err.message, 'error');
      setBusy(e.target, false);
    }
  }
}
