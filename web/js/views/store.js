import { desk, action, panel, message, table } from '../layout.js';
import { api } from '../api.js';
import {
  icon,
  esc,
  money,
  num,
  fmtDateTime,
  mealLabel,
  toast,
  openModal,
  confirmDialog,
  setBusy,
  emptyState,
  todayISO,
} from '../ui.js';

const st = {
  root: null,
  ctx: null,
  canteenId: null,
  menus: [],
  menuId: null,
  alerts: [],
  suggestions: [],
  batches: [],
  outboundResult: null,
};

export async function renderInventory(root, ctx) {
  st.root = root;
  st.ctx = ctx;
  st.canteenId = ctx.state.user.canteen_id || ctx.state.canteenId;
  await loadAll();
}

async function loadAll() {
  const root = st.root;
  const [s, m, v] = await Promise.all([
    api.get('/api/purchase-suggestions', { canteen_id: st.canteenId }),
    api.get('/api/materials'),
    api.get('/api/suppliers'),
  ]);
  const rows = s.suggestions.sort((a, b) => b.suggest_qty - a.suggest_qty);
  const shortage = rows.filter((i) => i.current_stock < i.basis.safety_stock);
  const body = table(
    ['原料名称', '当前库存', '安全阈值', '预计消耗', '状态', '操作'],
    rows
      .map(
        (i) => `<tr><td>${esc(i.material_name)}<div class="muted tiny">${esc(i.supplier)}</div></td>
    <td>${i.current_stock} ${esc(i.unit)}</td><td>${i.basis.safety_stock} ${esc(i.unit)}</td><td>${i.basis.forecast_demand} ${esc(i.unit)}</td>
    <td>${shortage.includes(i) ? '<span class="badge badge-amber">库存偏低</span>' : i.suggest_qty ? '<span class="badge badge-red">建议补货</span>' : '<span class="badge badge-green">库存充足</span>'}</td>
    <td><button class="mini" data-add="${i.id}">加购</button></td></tr>`,
      )
      .join(''),
  );
  const more = `<details class="panel pad"><summary>领料出库与库存批次</summary>
    <div class="tools"><select id="in-menu" class="compact"></select>${action('in-outbound', '确认出库')}</div><div id="in-out-result"></div><div id="in-batches" class="mt-16"></div></details>`;
  root.innerHTML = desk(
    [
      [
        '在库原料种数',
        rows.filter((i) => i.current_stock > 0).length + '种',
        '共 ' + rows.length + ' 种原料',
      ],
      [
        '库存预警项',
        shortage.length + '种',
        esc(
          shortage
            .map((i) => i.material_name)
            .slice(0, 3)
            .join('、'),
        ) || '库存均高于安全线',
      ],
      ['建议采购', rows.filter((i) => i.suggest_qty > 0).length + '种', '基于未来三日预测需求'],
    ],
    panel('原料库存与 AI 备货建议', body, action('vendors', '供应商管理')) + more,
    '采购申请清单',
    '',
    action('submit-list', '提交采购申请', true),
  );
  const cart = new Map();
  const prices = new Map(rows.filter((i) => i.basis.unit_price).map((i) => [i.id, i.basis.unit_price]));
  const cents = (id, qty) =>
    Math.round((Math.round(Number(prices.get(id)) * 100) * Math.round(qty * 1000)) / 1000);
  const estimate = (items) =>
    items.every(([id]) => prices.has(id))
      ? money(items.reduce((sum, [id, qty]) => sum + cents(id, qty), 0) / 100)
      : '待询价';
  const suggested = rows.filter((i) => i.suggest_qty > 0).map((i) => [i.id, i.suggest_qty]);
  root
    .querySelector('.side-foot')
    .insertAdjacentHTML(
      'afterbegin',
      '<div class="spread money-total">预估总额<b class="accent" id="estimate"></b></div>',
    );
  function totals() {
    root.querySelector('#estimate').textContent = estimate([...cart]);
    root.querySelector('.metrics section:last-child span').textContent = '建议采购金额';
    root.querySelector('.metrics section:last-child strong').textContent = estimate(suggested);
    root.querySelector('.metrics section:last-child small').textContent =
      '按建议数量 · ' + suggested.length + ' 种原料';
  }
  function draw() {
    const box = root.querySelector('.side-body');
    box.innerHTML =
      `<div class="spread"><b>已选 ${cart.size} 项</b><button class="plain" id="fill">按建议填入</button></div>` +
      ([...cart]
        .map(([id, qty]) => {
          const i = rows.find((x) => x.id === id);
          return `<div class="food-line"><div><b>${esc(i.material_name)}</b><small>建议 ${i.suggest_qty} ${esc(i.unit)}</small>
        <div class="tools mt-8"><button data-delta="-1" data-id="${id}" class="mini">−</button><input class="compact" aria-label="数量" type="number" min="0.001" step=".001" style="width:82px" data-qty="${id}" value="${qty}">${esc(i.unit)}<button data-id="${id}" data-delta="1" class="mini">+</button></div>
        <label class="tools mt-8">单价 <input class="compact" style="width:88px" placeholder="询价" type="number" min=".01" max="9999999" step=".01" value="${esc(prices.get(id) || '')}" data-price="${id}">元/${esc(i.unit)}</label></div>
        <button data-remove="${id}" class="plain" aria-label="移除">${icon('trash')}</button></div>`;
        })
        .join('') || message('点击原料右侧的加购按钮')) +
      '<p class="muted tiny mt-16">提交后计入在途采购。实际到货前不会增加库存。</p>';
    box.querySelector('#fill').onclick = () => {
      rows.filter((i) => i.suggest_qty > 0).forEach((i) => cart.set(i.id, i.suggest_qty));
      draw();
    };
    box.querySelectorAll('[data-remove]').forEach(
      (b) =>
        (b.onclick = () => {
          cart.delete(+b.dataset.remove);
          draw();
        }),
    );
    box.querySelectorAll('[data-price]').forEach(
      (b) =>
        (b.oninput = () => {
          if (b.checkValidity() && +b.value > 0) prices.set(+b.dataset.price, (+b.value).toFixed(2));
          else prices.delete(+b.dataset.price);
          totals();
        }),
    );
    totals();
    box.querySelectorAll('[data-qty]').forEach(
      (b) =>
        (b.onchange = () => {
          if (b.checkValidity() && +b.value > 0) {
            cart.set(+b.dataset.qty, +b.value);
            totals();
          } else draw();
        }),
    );
    box.querySelectorAll('[data-delta]').forEach(
      (b) =>
        (b.onclick = () => {
          const id = +b.dataset.id;
          const q = cart.get(id) + Number(b.dataset.delta);
          if (q > 0) cart.set(id, +q.toFixed(3));
          else cart.delete(id);
          draw();
        }),
    );
    root.querySelector('#submit-list').disabled = !cart.size;
  }
  root.querySelectorAll('[data-add]').forEach(
    (b) =>
      (b.onclick = () => {
        const id = +b.dataset.add;
        cart.set(id, cart.has(id) ? cart.get(id) + 1 : rows.find((i) => i.id === id).suggest_qty || 1);
        draw();
      }),
  );
  root.querySelector('#submit-list').onclick = async (e) => {
    const btn = e.target;
    if ([...root.querySelectorAll('.side-body input')].some((i) => !i.reportValidity())) return;
    if (
      !(await confirmDialog({
        title: '确认提交采购申请',
        message: `共 ${cart.size} 项，预估总额${estimate([...cart])}。提交后计入在途数量。`,
      }))
    )
      return;
    setBusy(btn, true);
    try {
      await api.post(
        '/api/purchase-suggestions/submit-list',
        { items: [...cart].map(([id, qty]) => ({ id, qty, unit_price: prices.get(id) })) },
        { idempotent: true },
      );
      toast('采购申请已提交', 'success');
      await loadAll();
    } catch (err) {
      setBusy(btn, false);
      toast(err.message, 'error');
    }
  };
  root.querySelector('#vendors').onclick = () => editSuppliers(v.suppliers, m.materials);
  root.querySelector('#in-outbound').onclick = outbound;
  draw();
  await Promise.all([loadMenus(), loadBatches()]);
}

function editSuppliers(suppliers, materials) {
  const modal = openModal({
    title: '供应商管理',
    body: `<label class="field">供应商<select class="select"><option value="">新增供应商</option>${suppliers.map((s) => `<option value="${s.id}">${esc(s.name)}</option>`).join('')}</select></label><div id="vendor"></div>`,
    footer: action('save-vendor', '保存'),
  });
  const select = modal.body.querySelector('select');
  const form = modal.body.querySelector('#vendor');
  select.onchange = () => {
    const s = suppliers.find((x) => x.id === Number(select.value));
    form.innerHTML = `<label class="field">名称<input class="input" id="v-name" value="${esc(s?.name)}"></label><label class="field">联系方式<input class="input" id="v-contact" value="${esc(s?.contact)}"></label>
    <label><input type="checkbox" id="enabled" ${s?.active === false ? '' : 'checked'}> 启用</label>
    <h3 class="mt-16">供应原料</h3><div class="tools mt-8">${materials.map((m) => `<label><input type="checkbox" value="${m.id}" ${s?.material_ids.includes(m.id) ? 'checked' : ''}> ${esc(m.name)}</label>`).join('')}</div>`;
  };
  select.onchange();
  modal.root.querySelector('#save-vendor').onclick = async () => {
    const body = {
      name: form.querySelector('#v-name').value,
      contact: form.querySelector('#v-contact').value,
      active: form.querySelector('#enabled').checked,
      material_ids: [...form.querySelectorAll('.tools input:checked')].map((x) => +x.value),
    };
    try {
      if (select.value) await api.put('/api/suppliers/' + select.value, body);
      else await api.post('/api/suppliers', body);
      modal.close();
      toast('供应商已保存', 'success');
      await loadAll();
    } catch (err) {
      toast(err.message, 'error');
    }
  };
}

function expiryBadge(expireAt) {
  if (!expireAt) return '<span class="muted">—</span>';
  const days = Math.ceil((new Date(expireAt).getTime() - Date.now()) / 86400000);
  if (days < 0) return '<span class="badge badge-gray">已过期</span>';
  if (days < 7) return `<span class="badge badge-red">剩 ${days} 天</span>`;
  if (days <= 30) return `<span class="badge badge-amber">剩 ${days} 天</span>`;
  return `<span class="badge badge-green">剩 ${days} 天</span>`;
}

function expiryDays(expireAt) {
  if (!expireAt) return Infinity;
  return Math.ceil((new Date(expireAt).getTime() - Date.now()) / 86400000);
}

async function loadMenus() {
  try {
    const data = await api.get('/api/menus', { canteen_id: st.canteenId });
    st.menus = (data.menus || []).filter((m) => ['PREPARING', 'SERVING', 'SETTLED'].includes(m.status));
    if (!st.menuId && st.menus.length) st.menuId = st.menus[0].id;
    document.getElementById('in-menu').innerHTML = st.menus.length
      ? st.menus
          .map(
            (m) =>
              `<option value="${m.id}" ${m.id === st.menuId ? 'selected' : ''}>${esc(m.serve_date)} ${esc(mealLabel(m.meal_type))} · ${esc(m.status_label)}</option>`,
          )
          .join('')
      : '<option value="">暂无已确认备餐的菜单</option>';
  } catch (err) {
    toast(err.message, 'error');
  }
}

async function loadBatches() {
  const box = document.getElementById('in-batches');
  try {
    const data = await api.get('/api/inventory/batches');
    st.batches = data.batches || [];
    box.innerHTML = st.batches.length
      ? `<div class="table-wrap"><table class="table">
      <thead><tr><th>原料</th><th>批次</th><th class="num">数量</th><th>入库时间</th><th>到期时间</th><th>效期</th></tr></thead>
      <tbody>${st.batches
        .map((b) => {
          const days = expiryDays(b.expire_at);
          const cls = b.qty <= 0 ? 'row-danger' : days < 7 ? 'row-warn' : '';
          return `<tr class="${cls}">
        <td>${esc(b.material_name)}</td><td class="mono small">${esc(b.batch_no)}</td>
        <td class="num ${b.qty <= 0 ? 'muted' : ''}">${b.qty} ${esc(b.unit)}</td>
        <td class="small muted">${esc(fmtDateTime(b.inbound_at))}</td>
        <td class="small muted">${esc(fmtDateTime(b.expire_at))}</td>
        <td>${expiryBadge(b.expire_at)}</td>
      </tr>`;
        })
        .join('')}</tbody>
    </table></div>`
      : emptyState('暂无库存批次', '入库后批次会显示在这里。', '库');
  } catch (err) {
    box.innerHTML = emptyState('库存加载失败', err.message, '!');
  }
}

async function outbound(e) {
  const menuId = Number(document.getElementById('in-menu').value);
  if (!menuId) {
    toast('请选择备餐单', 'warn');
    return;
  }
  const menu = st.menus.find((m) => m.id === menuId);
  const ok = await confirmDialog({
    title: '领料出库',
    message: `将按 ${menu.serve_date} ${mealLabel(menu.meal_type)} 的已确认备餐计划展开原料需求，并按批次先进先出扣减库存。是否继续？`,
    confirmText: '确认出库',
  });
  if (!ok) return;
  setBusy(e.target, true, '出库中…');
  try {
    const data = await api.post('/api/inventory/outbound', { menu_id: menuId }, { idempotent: true });
    st.outboundResult = data;
    document.getElementById('in-out-result').innerHTML = `
      <div class="verify-result ${data.shortages?.length ? 'dup' : 'ok'}">
        <h4>${data.shortages?.length ? '出库完成，部分原料不足' : '出库完成'}</h4>
        <div class="small">已扣减 ${data.deducted.length} 种原料${data.shortages.length ? `，${data.shortages.length} 种存在缺口` : ''}。</div>
        ${data.shortages?.length ? `<div class="small mt-8">${data.shortages.map((s) => `${esc(s.name)} 缺 ${s.shortage} ${esc(s.unit)}`).join('；')}</div>` : ''}
        ${data.alerts?.length ? `<div class="tiny muted mt-8">库存预警：${data.alerts.map((a) => esc(a.name)).join('、')}</div>` : ''}
      </div>`;
    toast('领料出库完成', 'success');
    await loadAll();
  } catch (err) {
    toast(err.message, 'error');
    document.getElementById('in-out-result').innerHTML =
      `<div class="verify-result fail"><h4>出库失败</h4><div class="small">${esc(err.message)}</div></div>`;
  } finally {
    setBusy(e.target, false);
  }
}
