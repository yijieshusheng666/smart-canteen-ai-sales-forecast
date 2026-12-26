import { esc } from './ui.js';
import { message } from './layout.js';

export function chart(rows, bars = false) {
  if (!rows.length) return message('尚无历史记录');
  const max = Math.max(1, ...rows.map((r) => Math.max(r.actual, r.pred, r.upper || 0)));
  const min = bars ? 0 : Math.min(...rows.map((r) => Math.min(r.actual, r.pred, r.lower ?? Infinity)));
  const unit = 10 ** Math.floor(Math.log10(Math.max(1, max - min) / 4));
  const floor = Math.max(0, Math.floor(min / unit - 1) * unit);
  const step = Math.ceil((max - floor) / 4 / unit) * unit;
  const x = (i) => 51 + ((i + (bars ? 0.5 : 0)) * 620) / Math.max(1, rows.length - (bars ? 0 : 1));
  const y = (v) => 172 - ((v - floor) * 39) / step;
  const points = (k) => rows.map((r, i) => `${x(i)},${y(r[k])}`);
  const grid = Array.from(
    { length: 5 },
    (_, i) =>
      `<path d="M48 ${y(floor + i * step)}H683" stroke="#eae7e2"/><text x="42" y="${y(floor + i * step) + 4}" text-anchor="end">${floor + i * step}</text>`,
  ).join('');
  const lines = `<polygon points="${points('upper').concat(points('lower').reverse()).join(' ')}" fill="#f9e9df"/>
    <polyline points="${points('pred').join(' ')}" fill="none" stroke="#ac4d22" stroke-width="2.3"/>
    <polyline points="${points('actual').join(' ')}" fill="none" stroke="#594d42" stroke-width="1.6" stroke-dasharray="4 3"/>`;
  const marks = rows
    .map(
      (r, i) => `<g><title>${esc(r.date)}　${r.actual} / ${r.pred}</title>
    ${bars ? ['actual', 'pred'].map((k, j) => `<rect rx="3" x="${x(i) - 23 + j * 25}" y="${y(r[k])}" width="22" height="${172 - y(r[k])}" fill="${j ? '#aca497' : '#cb541e'}"/>`).join('') : `<circle cx="${x(i)}" cy="${y(r.actual)}" r="2.4" fill="#605546"/>`}
    <text x="${x(i)}" y="191" text-anchor="middle">${esc(r.date.slice(5))}</text></g>`,
    )
    .join('');
  return `<svg viewBox="0 0 700 200" class="chart" role="img" aria-label="趋势图">${grid}${bars ? '' : lines}${marks}</svg>`;
}
