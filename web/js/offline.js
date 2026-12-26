import { esc } from './ui.js';
import { state } from './state.js';

const key = 'sc_tickets';
function tickets() {
  try {
    return JSON.parse(sessionStorage.getItem(key) || '{}');
  } catch {
    return {};
  }
}
export function saveTicket(order) {
  if (!state.user || (order.user_id && state.user.id !== order.user_id)) return;
  const rows = tickets();
  if (order.pickup_code && ['PAID', 'PREPARING', 'READY'].includes(order.status)) {
    const end = Date.parse(order.serve_date + 'T' + order.pickup_slot.split('-')[1]);
    rows[order.id] = {
      code: order.pickup_code,
      slot: order.serve_date + ' ' + order.pickup_slot,
      windows: order.pickup_windows?.join('、'),
      end,
      qr: order.pickup_qr || rows[order.id]?.qr,
      expires: Math.min(end, Date.now() + (state.environment.idle_minutes || 30) * 60000),
    };
  } else delete rows[order.id];
  try {
    sessionStorage.setItem(key, JSON.stringify(rows));
  } catch {
    sessionStorage.removeItem(key);
  }
}
export function offlineView(root) {
  if (!sessionStorage.getItem('sc_access_token')) return false;
  const rows = Object.values(tickets()).filter((t) => t.expires > Date.now());
  if (!rows.length) return false;
  root.innerHTML = `<section class="panel pad text-center" style="max-width:480px;margin:6vh auto"><h2>离线取餐码</h2><p>网络不可用，订单状态以现场核销为准。</p>
    ${rows.map((t) => `<article><div class="pickup-code">${esc(t.code)}</div>${t.qr ? `<img width="140" src="${esc(t.qr)}" alt="取餐码">` : ''}<p>${esc(t.slot)} · ${esc(t.windows)}</p></article>`).join('')}
    <button class="btn mt-16" id="retry-online">重新连接</button> <button class="btn btn-ghost" id="forget">清除并退出</button></section>`;
  root.querySelector('#retry-online').onclick = () => location.reload();
  root.querySelector('#forget').onclick = () => {
    ['sc_access_token', 'sc_refresh_token', key].forEach((k) => sessionStorage.removeItem(k));
    location.reload();
  };
  const view = root.firstElementChild;
  setTimeout(
    () => {
      if (view.isConnected && !offlineView(root)) location.reload();
    },
    Math.min(...rows.map((t) => t.expires)) - Date.now() + 20,
  );
  return true;
}
