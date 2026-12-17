/* 通用小工具：DOM、转义、格式化、图标。零依赖。 */

export const $ = (sel, root) => (root || document).querySelector(sel);
export const $$ = (sel, root) => Array.from((root || document).querySelectorAll(sel));

const ESC = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
export const esc = (v) => String(v == null ? '' : v).replace(/[&<>"']/g, (ch) => ESC[ch]);
export const clone = (v) => (v == null ? v : JSON.parse(JSON.stringify(v)));
export const pad2 = (n) => String(n).padStart(2, '0');
export const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
export const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
export const prefersReduced = () => !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);

export function toInt(v) {
  if (v === '' || v == null) return NaN;
  const n = Number(v);
  return Number.isInteger(n) ? n : NaN;
}

const ICON_PATHS = {
  power: '<path d="M12 3v8"/><path d="M6.4 6.4a8 8 0 1 0 11.2 0"/>',
  right: '<path d="M9 5l7 7-7 7"/>',
  left: '<path d="M15 5l-7 7 7 7"/>',
  close: '<path d="M6 6l12 12M18 6L6 18"/>',
  search: '<circle cx="11" cy="11" r="6.5"/><path d="M20 20l-3.6-3.6"/>',
  refresh: '<path d="M20 11a8 8 0 1 0-2.4 6"/><path d="M20 4v7h-7"/>',
  clock: '<circle cx="12" cy="12" r="8.5"/><path d="M12 7.5V12l3 1.8"/>',
  lock: '<rect x="5" y="10.5" width="14" height="9.5" rx="2"/><path d="M8 10.5V8a4 4 0 0 1 8 0v2.5"/>',
  check: '<path d="M4.5 12.5l5 5L19.5 6.5"/>',
  alert: '<path d="M12 3.5l9 16H3z"/><path d="M12 9.5v4.5"/><circle cx="12" cy="17" r=".7" fill="currentColor" stroke="none"/>',
  trash: '<path d="M4 7h16"/><path d="M9 7V4.5h6V7"/><path d="M6.5 7l.8 12h9.4l.8-12"/>',
  gear: '<circle cx="12" cy="12" r="3.2"/><path d="M19.4 15a1.7 1.7 0 0 0 .34 1.87l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.7 1.7 0 0 0-1.87-.34 1.7 1.7 0 0 0-1.03 1.56V21a2 2 0 1 1-4 0v-.09a1.7 1.7 0 0 0-1.11-1.56 1.7 1.7 0 0 0-1.87.34l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06A1.7 1.7 0 0 0 4.6 15a1.7 1.7 0 0 0-1.56-1.03H3a2 2 0 1 1 0-4h.09A1.7 1.7 0 0 0 4.65 8.86a1.7 1.7 0 0 0-.34-1.87l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.7 1.7 0 0 0 1.87.34H9a1.7 1.7 0 0 0 1.03-1.56V3a2 2 0 1 1 4 0v.09a1.7 1.7 0 0 0 1.03 1.56 1.7 1.7 0 0 0 1.87-.34l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.7 1.7 0 0 0-.34 1.87V9a1.7 1.7 0 0 0 1.56 1.03H21a2 2 0 1 1 0 4h-.09A1.7 1.7 0 0 0 19.4 15z"/>',
  wifi: '<path d="M4 9.5a12.5 12.5 0 0 1 16 0"/><path d="M7 13a8.2 8.2 0 0 1 10 0"/><path d="M10 16.4a3.6 3.6 0 0 1 4 0"/><circle cx="12" cy="19.3" r=".7" fill="currentColor" stroke="none"/>'
};

export function icon(name, extra) {
  return '<svg class="ico' + (extra ? ' ' + extra : '') +
    '" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">' +
    (ICON_PATHS[name] || '') + '</svg>';
}

/* ---------- 时间与数字格式 ---------- */
export function clockText(ts) {
  const d = new Date(ts);
  return pad2(d.getHours()) + ':' + pad2(d.getMinutes()) + ':' + pad2(d.getSeconds());
}
export const formatClock = clockText;
export function hmOf(ts) {
  const d = new Date(ts);
  return pad2(d.getHours()) + ':' + pad2(d.getMinutes());
}
export function formatStamp(ts) {
  if (!ts) return '—';
  const d = new Date(ts), nowT = new Date();
  const sameDay = d.getFullYear() === nowT.getFullYear() && d.getMonth() === nowT.getMonth() && d.getDate() === nowT.getDate();
  return sameDay ? clockText(ts) : pad2(d.getMonth() + 1) + '-' + pad2(d.getDate()) + ' ' + pad2(d.getHours()) + ':' + pad2(d.getMinutes());
}
export function formatFullStamp(ts) {
  const d = new Date(Number(ts));
  if (isNaN(d.getTime())) return '—';
  return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate()) + ' ' + clockText(ts);
}
export function formatDuration(sec) {
  sec = Math.max(0, Math.round(Number(sec) || 0));
  if (sec >= 3600) {
    const h = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60), s = sec % 60;
    if (!m && !s) return h + ' 小时';
    return h + ' 小时' + (m ? ' ' + m + ' 分' : '') + (s ? ' ' + s + ' 秒' : '');
  }
  if (sec >= 60) {
    const m = Math.floor(sec / 60), s = sec % 60;
    if (!s) return m + ' 分钟';
    return m + ' 分钟 ' + s + ' 秒';
  }
  return sec + ' 秒';
}
export function formatRemaining(sec) {
  sec = Math.max(0, Math.round(Number(sec) || 0));
  const h = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60), s = sec % 60;
  return h > 0 ? h + ':' + pad2(m) + ':' + pad2(s) : pad2(m) + ':' + pad2(s);
}
export function fmtRel(ms) {
  if (ms < 60000) return '不到 1 分钟';
  const mins = Math.round(ms / 60000);
  if (mins < 60) return mins + ' 分钟';
  const h = Math.floor(mins / 60), m = mins % 60;
  return h + ' 小时' + (m ? ' ' + m + ' 分' : '');
}
export function relWith(ms) {
  const s = fmtRel(ms);
  return '还有' + (s.indexOf('不到') === 0 ? '' : ' ') + s;
}
export function dayPrefix(ts, now) {
  const DAY = 86400000;
  const startOf = (t) => { const d = new Date(t); d.setHours(0, 0, 0, 0); return d.getTime(); };
  const diff = Math.round((startOf(ts) - startOf(now)) / DAY);
  if (diff === 0) return '今天';
  if (diff === 1) return '明天';
  if (diff === 2) return '后天';
  if (diff === -1) return '昨天';
  const d = new Date(ts);
  return (d.getMonth() + 1) + '月' + d.getDate() + '日';
}
export function fmtAbs(ts, now) { return dayPrefix(ts, now) + ' ' + hmOf(ts); }

/* ---------- 数值/文本可读化 ---------- */
export function detailValueText(v) {
  if (v === true) return 'true';
  if (v === false) return 'false';
  if (v === null || v === undefined) return '空';
  if (typeof v === 'object') {
    try { return JSON.stringify(v); } catch (e) { return String(v); }
  }
  return String(v);
}

/* 只允许 http(s) 的地址展示，防止奇怪协议 */
export function safeUrl(u) {
  return /^https?:\/\//i.test(String(u || '')) ? String(u) : '';
}
