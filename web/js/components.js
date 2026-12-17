/* 渲染用小组件：开关、状态徽标、确认条、摘要与位序说明。 */
import { state, statusOf, STATUS_TEXT } from './state.js';
import { esc, icon, formatClock, pad2 } from './util.js';
import { DAY_LABELS, maskFromDays, maskText, dayWords, CYCLE_DAY_BITS, LOCAL_DAY_BITS } from './codec.js';

export function statusPill(d, extraClass) {
  const s = statusOf(d);
  return '<span class="status status--' + s + (extraClass ? ' ' + extraClass : '') + '">' + STATUS_TEXT[s] + '</span>';
}

export function switchHtml(o) {
  const attrs = [
    'type="button"',
    'class="switch' + (o.block ? ' switch--block' : '') + '"',
    'role="switch"',
    'aria-checked="' + (o.checked ? 'true' : 'false') + '"',
    'data-on-text="' + esc(o.onText || '已开启') + '"',
    'data-off-text="' + esc(o.offText || '已关闭') + '"'
  ];
  if (o.action) attrs.push('data-action="' + esc(o.action) + '"');
  if (o.bind) attrs.push('data-bind="' + esc(o.bind) + '"');
  if (o.key) attrs.push('data-key="' + esc(o.key) + '"');
  if (o.focus) attrs.push('data-focus="' + esc(o.focus) + '"');
  if (o.ariaLabel) attrs.push('aria-label="' + esc(o.ariaLabel) + '"');
  if (o.disabled) attrs.push('disabled');
  return '<button ' + attrs.join(' ') + '>' +
    '<span class="switch__track" aria-hidden="true"><span class="switch__thumb"></span></span>' +
    '<span class="switch__label">' + esc(o.label) + ' <b>' + esc(o.stateText) + '</b></span></button>';
}

export function updateSwitchEl(el, on) {
  if (!el) return;
  el.setAttribute('aria-checked', on ? 'true' : 'false');
  const b = el.querySelector('.switch__label b');
  if (b) b.textContent = on ? (el.dataset.onText || '已开启') : (el.dataset.offText || '已关闭');
}

export function confirmBar(section, text) {
  if (state.drawer.confirm !== section) return '';
  return '<div class="confirmbar" role="group" aria-label="确认写入">' +
    '<span>' + esc(text) + '</span>' +
    '<button class="btn btn--primary btn--small" type="button" data-action="confirm-save" data-section="' + esc(section) + '" data-focus="confirm-' + esc(section) + '">确认写入</button>' +
    '<button class="btn btn--ghost btn--small" type="button" data-action="cancel-confirm" data-section="' + esc(section) + '" data-focus="cancel-' + esc(section) + '">取消</button>' +
    '</div>';
}

export function writeStamp(d, key) {
  if (!d.lastWrite || d.lastWrite.key !== key) return '';
  return '<span class="write-stamp">' + icon('check') + '已写入并回读 · ' + esc(formatClock(d.lastWrite.at)) + '</span>';
}

export function powerTrace(d) {
  if (!d.enabled) return '已禁用，不发起控制请求';
  if (d.busy) return (d.busyPhase || '请求') + '…';
  if (d.readError) return '最近回读失败 · ' + d.readError.code;
  if (d.lastVerified) return '回读于 ' + formatClock(d.lastVerified) + (d.lastReadReq ? ' · ' + d.lastReadReq : '');
  return '尚无有效回读';
}

export function dayChecksHtml(bindPrefix, days, focusPrefix, locked) {
  return DAY_LABELS.map((label, i) =>
    '<label class="day"><input type="checkbox" aria-label="周' + label + '" data-bind="' + esc(bindPrefix) + '.' + i + '" data-type="bool" data-focus="' + esc(focusPrefix) + '-day-' + i + '"' +
    (days[i] ? ' checked' : '') + (locked ? ' disabled' : '') + '><span aria-hidden="true">' + label + '</span></label>'
  ).join('');
}

export function cycleSummary(c) {
  if (!c) return '';
  const days = c.days.some(Boolean) ? dayWords(c.days) : '仅执行一次';
  const end = { off: '结束关闭', on: '结束开启', keep: '保持原状态' }[c.endState] || '结束关闭';
  const base = days + ' · ' + c.on + ' → ' + c.off + ' · 时长 ' + c.onH + ':' + c.onM + ' / ' + c.offH + ':' + c.offM + ' · ' + end;
  return c.enabled ? base : '总开关已关闭（设置保留）· ' + base;
}

export function localGroupSummary(g, i) {
  const sw = '子开关：开启 ' + (g.onSwitch ? '开' : '关') + ' / 关闭 ' + (g.offSwitch ? '开' : '关');
  return (g.enabled ? '已启用' : '已停用') + ' · ' + dayWords(g.days) + ' · ' + g.on + ' → ' + g.off + ' · ' + sw;
}

export function localSummary(l) {
  if (!l || !Array.isArray(l.groups)) return '';
  const list = l.groups.map((g, i) => (g.enabled ? '组 ' + (i + 1) + ' ' + g.on + '→' + g.off : null)).filter(Boolean);
  const head = l.master === false ? '总开关已关闭 · ' : '';
  return head + (list.length ? '已启用 ' + list.length + ' 组 · ' + list.join(' · ') : '三组均停用');
}

export function cycleMaskHtml(c) {
  const mask = maskFromDays(c.days, CYCLE_DAY_BITS);
  return '<strong class="mono">' + maskText(mask) + '</strong> · ' + esc(c.days.some(Boolean) ? dayWords(c.days) : '未选周几 → 执行一次') +
    '<span class="bitnote__order">位序：<code>bit0=周日</code>，bit1=周一 … bit6=周六 —— 与下方本地定时的位序相反。</span>';
}

export function localMaskHtml(g, i) {
  const mask = maskFromDays(g.days, LOCAL_DAY_BITS);
  return '<strong class="mono">' + maskText(mask) + '</strong> · ' + esc(g.days.some(Boolean) ? dayWords(g.days) : '未选周几 → 执行一次') +
    '<span class="bitnote__order">组 ' + (i + 1) + ' 位序：<code>bit1=周一</code> … <code>bit6=周六</code>，<code>bit7=周日</code>（与循环定时相反）。</span>';
}

export function countdownTaskId(cd) { return cd && cd.id ? String(cd.id) : ''; }

export function clockShort(ts) {
  if (!ts) return '—';
  const d = new Date(Number(ts) * (String(ts).length <= 10 ? 1000 : 1));
  if (isNaN(d.getTime())) return String(ts);
  return pad2(d.getHours()) + ':' + pad2(d.getMinutes()) + ':' + pad2(d.getSeconds());
}
