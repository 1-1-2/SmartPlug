/* 定时/点动/勿扰的字节编解码。
   两种周几位序不同：循环定时 bit0=周日；本地定时 bit1=周一…bit6=周六、bit7=周日。 */
import { pad2, toInt } from './util.js';

export const DAY_LABELS = ['一', '二', '三', '四', '五', '六', '日'];
export const CYCLE_DAY_BITS = [2, 4, 8, 16, 32, 64, 1];
export const LOCAL_DAY_BITS = [2, 4, 8, 16, 32, 64, 128];

export function pad2hex(n) { return pad2(Number(n).toString(16)); }
export function bytesToHex(bytes) { return bytes.map(pad2hex).join(''); }
export function hexToBytes(hex) {
  const clean = String(hex == null ? '' : hex).replace(/[\s:,-]/g, '').toLowerCase();
  if (!/^[0-9a-f]+$/.test(clean) || clean.length % 2 !== 0) return null;
  const out = [];
  for (let i = 0; i < clean.length; i += 2) out.push(parseInt(clean.slice(i, i + 2), 16));
  return out;
}
export function sumBytes(bytes, from, to) {
  let s = 0;
  for (let i = from; i <= to; i++) s += bytes[i];
  return s & 0xff;
}
export function formatHex(raw) {
  const clean = String(raw == null ? '' : raw).replace(/\s+/g, '');
  return (clean.match(/.{1,2}/g) || []).join(' ').toUpperCase();
}
export function parseHM(text) {
  const m = /^(\d{1,2}):(\d{2})$/.exec(String(text == null ? '' : text).trim());
  if (!m) return null;
  const h = Number(m[1]), mi = Number(m[2]);
  return h <= 23 && mi <= 59 ? [h, mi] : null;
}
export function hmText(h, m) { return pad2(h) + ':' + pad2(m); }
export function maskFromDays(days, bits) {
  return (days || []).reduce((mask, on, i) => (on ? mask | bits[i] : mask), 0);
}
export function daysFromMask(mask, bits) { return bits.map((bit) => !!(mask & bit)); }
export function maskText(mask) { return '0x' + pad2(Number(mask).toString(16)).toUpperCase(); }
export function dayWords(days) {
  const picked = (days || []).map((on, i) => (on ? '周' + DAY_LABELS[i] : null)).filter(Boolean);
  return picked.length ? picked.join('、') : '仅执行一次';
}

/* ---------- 循环定时（13 字节） ---------- */
export function encodeCycle(c) {
  if (!c) return null;
  const on = parseHM(c.on), off = parseHM(c.off);
  const oh = toInt(c.onH), om = toInt(c.onM), ch = toInt(c.offH), cm = toInt(c.offM);
  if (!on || !off) return null;
  if (![oh, om, ch, cm].every(Number.isInteger)) return null;
  if (oh > 23 || ch > 23 || om > 59 || cm > 59 || oh < 0 || ch < 0 || om < 0 || cm < 0) return null;
  const endCode = c.endState === 'on' ? 3 : c.endState === 'keep' ? 7 : 4;
  const flags = (c.enabled ? 1 : 0) | endCode;
  const mask = maskFromDays(c.days, CYCLE_DAY_BITS);
  const b = [0xaa, 0x0c, flags, on[0], on[1], off[0], off[1], oh, om, ch, cm, mask];
  b.push(sumBytes(b, 1, b.length - 1));
  return bytesToHex(b);
}
export function decodeCycle(hex) {
  const b = hexToBytes(hex);
  if (!b || b.length !== 13 || b[0] !== 0xaa || b[1] !== 0x0c) return null;
  if (sumBytes(b, 1, 11) !== b[12]) return null;
  const endBits = (b[2] >> 1) & 3;
  const endState = endBits === 1 ? 'on' : endBits === 2 ? 'off' : endBits === 3 ? 'keep' : null;
  if (!endState) return null;
  if (b[3] > 23 || b[5] > 23 || b[7] > 23 || b[9] > 23) return null;
  if (b[4] > 59 || b[6] > 59 || b[8] > 59 || b[10] > 59) return null;
  return {
    enabled: !!(b[2] & 1), endState,
    on: hmText(b[3], b[4]), off: hmText(b[5], b[6]),
    onH: pad2(b[7]), onM: pad2(b[8]), offH: pad2(b[9]), offM: pad2(b[10]),
    days: daysFromMask(b[11], CYCLE_DAY_BITS)
  };
}
export function defaultCycle() {
  return {
    enabled: false, endState: 'off', on: '00:00', off: '23:59',
    onH: '00', onM: '30', offH: '00', offM: '30',
    days: [false, false, false, false, false, false, false]
  };
}

/* ---------- 本地定时（21 字节，三组） ----------
   每组前置一个标志字节（2/8/14），随后是开启时/分、关闭时/分、星期掩码。
   标志：bit0=本组启用，bit1=定时开启，bit2=定时关闭；高位原样保留。
   总开关不是独立位：任一组启用即为开；关闭总开关会停用全部组。 */
export function encodeLocal(l) {
  if (!l || !Array.isArray(l.groups) || l.groups.length !== 3) return null;
  const b = [0xaa, 0x13];
  for (let i = 0; i < 3; i++) {
    const g = l.groups[i];
    const on = parseHM(g.on), off = parseHM(g.off);
    if (!on || !off) return null;
    const mask = maskFromDays(g.days, LOCAL_DAY_BITS);
    let flags = (g.enabled ? 1 : 0) | (g.onSwitch ? 2 : 0) | (g.offSwitch ? 4 : 0);
    if (typeof g._rawFlags === 'number') flags = (g._rawFlags & 0xf8) | flags;
    b.push(flags, on[0], on[1], off[0], off[1], mask);
  }
  b.push(sumBytes(b, 1, b.length - 1));
  return bytesToHex(b);
}
export function decodeLocal(hex) {
  const b = hexToBytes(hex);
  if (!b || b.length !== 21 || b[0] !== 0xaa || b[1] !== 0x13) return null;
  if (sumBytes(b, 1, 19) !== b[20]) return null;
  const groups = [];
  for (let i = 0; i < 3; i++) {
    const base = 2 + i * 6;
    const flags = b[base];
    const onH = b[base + 1], onM = b[base + 2], offH = b[base + 3], offM = b[base + 4], mask = b[base + 5];
    if (onH > 23 || offH > 23 || onM > 59 || offM > 59) return null;
    groups.push({
      enabled: !!(flags & 0x01),
      on: hmText(onH, onM), off: hmText(offH, offM),
      days: daysFromMask(mask, LOCAL_DAY_BITS),
      onSwitch: !!(flags & 0x02),
      offSwitch: !!(flags & 0x04),
      _rawFlags: flags
    });
  }
  return { master: groups.some((g) => g.enabled), groups };
}
export function defaultLocal() {
  return {
    master: false,
    groups: [
      { enabled: false, on: '06:30', off: '08:45', days: [false, false, false, false, false, false, false], onSwitch: true, offSwitch: false },
      { enabled: false, on: '12:15', off: '14:20', days: [false, false, false, false, false, false, false], onSwitch: true, offSwitch: false },
      { enabled: false, on: '18:00', off: '23:30', days: [false, false, false, false, false, false, false], onSwitch: true, offSwitch: false }
    ]
  };
}

/* ---------- 面板灯勿扰（8 字节） ---------- */
export function encodeDnd(d) {
  if (!d) return null;
  const s = parseHM(d.start), e = parseHM(d.end);
  if (!s || !e) return null;
  const b = [0xaa, 0x06, d.enabled ? 1 : 0, s[0], s[1], e[0], e[1]];
  b.push(sumBytes(b, 1, b.length - 1));
  return bytesToHex(b);
}
export function decodeDnd(hex) {
  const b = hexToBytes(hex);
  if (!b || b.length !== 8 || b[0] !== 0xaa || b[1] !== 0x06) return null;
  if (sumBytes(b, 1, 6) !== b[7]) return null;
  if (b[2] !== 0 && b[2] !== 1) return null;
  if (b[3] > 23 || b[5] > 23 || b[4] > 59 || b[6] > 59) return null;
  return { enabled: b[2] === 1, start: hmText(b[3], b[4]), end: hmText(b[5], b[6]) };
}
export function defaultDnd() {
  return { enabled: false, start: '23:00', end: '07:00' };
}

/* ---------- 点动模式（uint32） ---------- */
export function encodeMomentary(m) {
  if (!m) return null;
  const sec = toInt(m.seconds);
  if (!Number.isInteger(sec) || sec < 0 || sec > 65535) return null;
  const flags = (m.enabled ? 0x0100 : 0) | (m.defaultClosed ? 0x0001 : 0);
  return ((flags << 16) | sec) >>> 0;
}
export function decodeMomentary(v) {
  const n = Number(v);
  if (!Number.isInteger(n) || n < 0 || n > 0xffffffff) return null;
  const flags = (n >>> 16) & 0xffff;
  return { enabled: !!(flags & 0x0100), defaultClosed: !!(flags & 0x0001), seconds: n & 0xffff };
}
export function momentaryHex(v) {
  const n = Number(v);
  return Number.isFinite(n) ? '0x' + (n >>> 0).toString(16).toUpperCase().padStart(8, '0') : '—';
}
export function defaultMomentary() {
  return { enabled: false, defaultClosed: false, seconds: 0 };
}

/* ---------- 结构化属性解码 ---------- */
const STRUCTURED = ['cycle_timer', 'local_timer', 'indicator_dnd', 'momentary_mode'];
export function isStructuredKey(key) { return STRUCTURED.indexOf(key) >= 0; }

export function decodeStructured(key, raw) {
  switch (key) {
    case 'cycle_timer': return decodeCycle(raw);
    case 'local_timer': return decodeLocal(raw);
    case 'indicator_dnd': return decodeDnd(raw);
    case 'momentary_mode': return decodeMomentary(raw);
    default: return null;
  }
}
export function structuredDefault(key) {
  switch (key) {
    case 'cycle_timer': return defaultCycle();
    case 'local_timer': return defaultLocal();
    case 'indicator_dnd': return defaultDnd();
    case 'momentary_mode': return defaultMomentary();
    default: return null;
  }
}
/* 属性原始值 → 界面用的值。结构化项解析失败返回 null（不可用）。 */
export function decodeAttr(key, raw) {
  if (isStructuredKey(key)) return decodeStructured(key, raw);
  return raw;
}

/* 客户端前置校验（真正的合法性以服务端为准） */
export function validateRawValue(def, value) {
  const bounds = { uint8: [0, 255], uint16: [0, 65535], uint32: [0, 4294967295] };
  if (!def) return null;
  if (def.type === 'bool') {
    if (typeof value !== 'boolean') return '应为 true / false';
  } else if (bounds[def.type]) {
    if (!Number.isInteger(value) || value < bounds[def.type][0] || value > bounds[def.type][1]) {
      return '应为 ' + def.type + ' 整数 ' + bounds[def.type].join('..');
    }
    if (def.range && (value < def.range[0] || value > def.range[1])) {
      return '应在 ' + def.range.join('..') + (def.unit ? ' ' + def.unit : '');
    }
    if (def.values && !def.values.some((v) => v.value === value)) {
      return '应为枚举之一 ' + def.values.map((v) => v.value).join(',');
    }
  } else if (def.type === 'string') {
    if (typeof value !== 'string' || value.length > 4096) return '应为不超过 4096 字符的字符串';
  }
  return null;
}
