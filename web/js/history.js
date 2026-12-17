/* 仅本机浏览器保存的操作历史：localStorage，最多 200 条 FIFO，成功与失败都记，绝不记录 token。 */
import { HISTORY_KEY, HISTORY_VERSION, MAX_HISTORY_ITEMS } from './state.js';
import { formatDuration } from './util.js';

export const ACTION_LABELS = {
  power_on: '打开电源',
  power_off: '关闭电源',
  toggle: '翻转电源',
  property_set: '设置属性',
  countdown_create: '创建服务端倒计时',
  countdown_cancel: '取消服务端倒计时',
  refresh_ip: '刷新 IP'
};

let items = null;

function isValidEntry(x) {
  return x && typeof x === 'object' && typeof x.ts === 'number';
}

export function historyItems() {
  if (items !== null) return items;
  let loaded = [];
  try {
    const raw = window.localStorage ? localStorage.getItem(HISTORY_KEY) : null;
    if (raw) {
      const parsed = JSON.parse(raw);
      if (parsed && parsed.v === HISTORY_VERSION && Array.isArray(parsed.items)) {
        loaded = parsed.items.filter(isValidEntry).slice(-MAX_HISTORY_ITEMS);
      }
    }
  } catch (e) { loaded = []; }
  items = loaded;
  return items;
}

function persist() {
  try {
    if (!window.localStorage) return;
    localStorage.setItem(HISTORY_KEY, JSON.stringify({ v: HISTORY_VERSION, items: items || [] }));
  } catch (e) { /* 隐私模式/配额满：仅内存保留，不影响操作 */ }
}

function errorCodeOf(extra) {
  if (!extra) return null;
  if (typeof extra === 'string') return extra;
  return extra && extra.code ? String(extra.code) : 'UNKNOWN';
}

export function recordHistory(device, action, result, extra, requestId) {
  const list = historyItems();
  const ok = result === 'ok';
  const entry = {
    ts: Date.now(),
    device_id: device && device.id != null ? String(device.id) : '',
    device_name: device && device.name ? String(device.name) : (device && device.id != null ? String(device.id) : ''),
    action: String(action),
    result: ok ? 'ok' : 'error',
    error_code: ok ? null : errorCodeOf(extra),
    detail: ok && extra && typeof extra === 'object' && !(extra instanceof Error) ? extra : null
  };
  const rid = requestId || (extra && typeof extra === 'object' && extra.request_id) || null;
  if (rid) entry.request_id = String(rid);
  list.push(entry);
  if (list.length > MAX_HISTORY_ITEMS) list.splice(0, list.length - MAX_HISTORY_ITEMS);
  persist();
  return entry;
}

export function clearHistory() {
  items = [];
  try { if (window.localStorage) localStorage.removeItem(HISTORY_KEY); } catch (e) { /* ignore */ }
}

export function historyCount(deviceId) {
  const list = historyItems();
  if (!deviceId) return list.length;
  return list.filter((h) => h.device_id === deviceId).length;
}

export function newestFirst(list) {
  return (list || []).slice().sort((a, b) => Number(b.ts) - Number(a.ts));
}

export function historyDetailText(entry) {
  const d = entry && entry.detail;
  if (!d || typeof d !== 'object') return '';
  if (entry.action === 'property_set') {
    const name = d.name || '属性';
    if (d.value !== undefined) return name + ' → ' + formatValue(d.value);
    if (d.count !== undefined) return '共 ' + d.count + ' 项';
    return name;
  }
  if (entry.action === 'countdown_create') {
    if (d.duration_seconds != null) return '时长 ' + formatDuration(d.duration_seconds);
    return '';
  }
  if (entry.action === 'refresh_ip') {
    if (d.changed) return '配置 ' + (d.configured_ip || '—') + ' → 发现 ' + (d.discovered_ip || '—');
    if (d.discovered_ip) return '未变化：' + d.discovered_ip;
    return '';
  }
  try {
    const s = JSON.stringify(d);
    return s && s !== '{}' ? s : '';
  } catch (e) { return ''; }
}

function formatValue(v) {
  if (v === true) return '开启';
  if (v === false) return '关闭';
  return String(v);
}

export function formatHistoryTime(ts) {
  const d = new Date(Number(ts));
  if (isNaN(d.getTime())) return '—';
  const pad = (n) => String(n).padStart(2, '0');
  return pad(d.getMonth() + 1) + '-' + pad(d.getDate()) + ' ' + pad(d.getHours()) + ':' + pad(d.getMinutes());
}
