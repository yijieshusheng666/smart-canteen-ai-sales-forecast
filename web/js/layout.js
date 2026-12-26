import { esc, catGlyph, icon, todayISO } from './ui.js';
import { state } from './state.js';

export const dateKey = () => state.date || todayISO();
export const currentCanteen = () => state.canteens.find((c) => c.id === state.canteenId);
export const params = () => ({ canteen_id: state.canteenId, serve_date: dateKey(), meal_type: state.meal });
export const total = (items, value) => items.reduce((sum, x) => sum + Number(value(x) || 0), 0);
export const message = (text) => `<p class="desk-empty">${esc(text)}</p>`;
export const action = (id, label, primary = false) =>
  `<button id="${id}" class="btn ${primary ? 'btn-block' : 'btn-ghost btn-sm'}">${label}</button>`;
export const panel = (title, content, actions = '') =>
  `<section class="panel"><div class="panel-title"><h3>${title}</h3>${actions}</div>${content}</section>`;
export const line = (key, value) => `<div class="pair"><span>${key}</span><span>${value}</span></div>`;
export const bar = (percent, color = '') =>
  `<div class="meter"><i style="width:${Math.min(100, Math.max(0, percent || 0))}%;background:${color}"></i></div>`;
export function desk(stats, body, title, side, foot = '') {
  return `<div class="desk"><div class="workspace"><div class="metrics">${stats
    .map(
      ([label, value, note]) =>
        `<section class="panel"><span>${label}</span><strong>${value}</strong><small>${note}</small></section>`,
    )
    .join('')}</div>${body}</div>
    <aside class="panel work-side"><div class="panel-title"><h3>${title}</h3></div>
    <div class="side-body">${side}</div>${foot ? `<div class="side-foot">${foot}</div>` : ''}</aside></div>`;
}
export function table(headers, rows, empty = '暂无记录') {
  return `<div class="table-wrap"><table class="ledger"><thead><tr>${headers.map((x) => `<th>${x}</th>`).join('')}</tr></thead>
    <tbody>${rows || `<tr><td colspan="${headers.length}">${message(empty)}</td></tr>`}</tbody></table></div>`;
}
export function photo(dish, cls = '') {
  const names = [
    '红烧肉盖饭',
    '宫保鸡丁盖饭',
    '番茄炒蛋盖饭',
    '牛肉拉面',
    '香菇鸡丝面',
    '鸡胸沙拉',
    '藜麦蔬菜碗',
    '酸奶水果杯',
    '红烧牛肉饭',
    '鱼香肉丝盖饭',
    '蒜蓉西兰花',
    '番茄龙利鱼',
  ];
  const index = names.indexOf(dish.name || dish.dish_name);
  const source = dish.image_url;
  return `<span class="food-photo ${cls}">${
    source
      ? `<img src="${esc(source)}" alt="" />`
      : index < 0
        ? catGlyph(dish.category)
        : `<span style="--col:${index % 3};--row:${Math.floor(index / 3)}"></span>`
  }</span>`;
}
export function dayShift(day, n) {
  const date = new Date(day + 'T00:00:00Z');
  date.setUTCDate(date.getUTCDate() + n);
  return date.toISOString().slice(0, 10);
}
export function selectRows(root, onSelect) {
  const rows = root.querySelectorAll('[data-select]');
  rows.forEach((row) => {
    row.tabIndex = 0;
    row.onclick = () => {
      rows.forEach((r) => r.classList.toggle('selected', r === row));
      onSelect(Number(row.dataset.select));
    };
    row.onkeydown = (e) => {
      if (e.target === row && ['Enter', ' '].includes(e.key)) {
        e.preventDefault();
        row.click();
      }
    };
  });
}
