/* 业务动作：读设备/属性/倒计时、开关、写属性、倒计时、刷新 IP、发现、轮询。 */
import {
  state, devices, deviceById, currentDevice, draft, setDraft, resetDrafts, makeDevice,
  setPropertyDefs, findProp, propKnown, normalizeCountdown, isActiveCountdown,
  savePollSetting, attrOf
} from './state.js';
import { api, enc, qs } from './api.js';
import { describeError, makeClientError, errorShort } from './errors.js';
import { recordHistory } from './history.js';
import { clone, toInt, formatDuration, formatClock, detailValueText } from './util.js';
import { encodeCycle, encodeLocal, encodeDnd, encodeMomentary, decodeAttr } from './codec.js';
import { rerender } from './app.js';
import { toast, announce, captureFocus } from './ui.js';
import { $, $$ } from './util.js';

const OFFLINE_CODES = { DEVICE_OFFLINE: 1, DEVICE_TIMEOUT: 1, NETWORK: 1, TIMEOUT: 1 };
let pollingStates = false;
let pollingCountdowns = false;

function isOfflineCode(code) { return !!OFFLINE_CODES[code]; }

function focusDrawerAlert() {
  if (!state.drawer.open) return;
  const el = document.querySelector('#drawer .alert [data-action="retry"]') ||
    document.querySelector('#drawer .alert [data-action="dismiss-error"]') ||
    document.querySelector('#drawer .alert details summary') ||
    document.querySelector('#drawer .notice [data-action="read-state"]') ||
    document.querySelector('#drawerTitle');
  if (el) el.focus({ preventScroll: true });
}

/* ---------- 健康与能力清单 ---------- */
async function fetchHealth() {
  try {
    const data = await api('/api/health');
    state.health = { ok: data.status === 'ok', data, error: data.status === 'ok' ? null : String(data.status || '状态异常') };
  } catch (err) {
    state.health = { ok: false, data: null, error: errorShort(err) };
  }
}
export async function loadHealth(opts) {
  await fetchHealth();
  if (!(opts && opts.silent)) rerender();
}

async function fetchCapabilities() {
  try {
    const data = await api('/api/capabilities/properties');
    setPropertyDefs(data.properties || []);
    state.propertiesStatus = 'ready';
    state.propertiesError = null;
    return true;
  } catch (err) {
    state.propertiesStatus = 'error';
    state.propertiesError = describeError(err);
    return false;
  }
}
export async function loadCapabilities(opts) {
  const ok = await fetchCapabilities();
  if (ok && devices.length && !(opts && opts.silent)) {
    await Promise.all(devices.map((d) => (d.enabled && !d.propsLoaded ? loadDeviceProperties(d, { silent: true }) : null)));
  }
  if (!(opts && opts.silent)) rerender();
  return ok;
}

/* ---------- 设备清单 ---------- */
function reconcileDevices(list) {
  const prev = {};
  devices.forEach((d) => { prev[d.id] = d; });
  const next = list.map((dto) => {
    const old = prev[String(dto.id)];
    if (!old) return makeDevice(dto);
    old.name = dto.name || dto.id;
    old.model = dto.model || '';
    old.did = dto.did;
    old.ip = dto.ip || '';
    old.mac = dto.mac || '';
    old.enabled = dto.enabled !== false;
    old.token_masked = dto.token_masked || '';
    old.has_token = !!dto.has_token;
    return old;
  });
  devices.length = 0;
  Array.prototype.push.apply(devices, next);
}

async function fetchDeviceList() {
  const payload = await api('/api/devices?include_disabled=true');
  reconcileDevices(Array.isArray(payload.devices) ? payload.devices : []);
}

async function loadAllDeviceData() {
  const jobs = [];
  devices.forEach((d) => {
    if (d.enabled) jobs.push(loadDeviceState(d, { silent: true }));
    if (!d.enabled) d.propsSkipped = true;
    jobs.push(loadDeviceCountdown(d, { silent: true, announce: false }));
    if (d.enabled && state.propertiesStatus === 'ready') jobs.push(loadDeviceProperties(d, { silent: true }));
  });
  await Promise.allSettled(jobs);
}

export async function loadDevices(opts) {
  state.devicesLoading = true;
  state.devicesError = null;
  rerender();
  try {
    await fetchDeviceList();
  } catch (err) {
    state.devicesLoading = false;
    state.devicesError = describeError(err);
    rerender();
    return { ok: false, err };
  }
  state.devicesLoading = false;
  rerender();
  await loadAllDeviceData();
  rerender();
  return { ok: true };
}

export async function refreshAll() {
  if (state.refreshingAll) return;
  state.refreshingAll = true;
  rerender({ focusKey: 'topbar-refresh' });
  await loadHealth({ silent: true });
  await loadCapabilities({ silent: true });
  try {
    await fetchDeviceList();
  } catch (err) {
    state.devicesError = describeError(err);
    state.refreshingAll = false;
    rerender();
    toast('刷新失败：' + describeError(err).text, 'error');
    return;
  }
  state.devicesLoading = false;
  state.devicesError = null;
  await loadAllDeviceData();
  await syncServerClock({ silent: true });
  state.refreshingAll = false;
  rerender({ focusKey: 'topbar-refresh' });
  const bad = devices.filter((d) => d.enabled && (d.readError || d.propsError || d.countdownError));
  if (bad.length) {
    toast('已刷新 ' + devices.length + ' 台设备；' + bad.length + ' 台有读取失败（' + bad.map((d) => d.name).join('、') + '）', 'warn', 7000);
  } else {
    toast('已刷新 ' + devices.length + ' 台设备', 'ok');
  }
}

export async function loadDeviceState(d, opts) {
  const o = opts || {};
  if (!d || d.stateLoading) return { ok: false, skipped: true };
  if (!d.enabled) return { ok: false, skipped: true };
  d.stateLoading = true;
  try {
    const data = await api('/api/devices/' + enc(d.id) + '/state');
    const nextPower = data.power === 'on' || data.power === 'off' ? data.power : 'unknown';
    const prevPower = d.power;
    d.power = nextPower;
    d.stateMode = data.mode || null;
    d.readError = null;
    d.lastVerified = Date.now();
    d.lastReadReq = data.request_id || null;
    d.online = true;
    d.stateLoading = false;
    if (!o.poll && !o.keepFailure) d.lastFailure = null;
    if (o.poll && !o.silent) {
      if ((prevPower === 'on' || prevPower === 'off') && (nextPower === 'on' || nextPower === 'off') && prevPower !== nextPower) {
        d.flashUntil = Date.now() + 1600;
        toast('设备状态已变更：' + d.name + ' → ' + (nextPower === 'on' ? '已开启' : '已关闭'), 'info', 3200);
        announce(d.name + ' 状态变为' + (nextPower === 'on' ? '已开启' : '已关闭'));
      }
    }
    if (!o.silent) rerender();
    const validChange = (prevPower === 'on' || prevPower === 'off') && (nextPower === 'on' || nextPower === 'off') && prevPower !== nextPower;
    return { ok: true, data, changed: !!o.poll && validChange };
  } catch (err) {
    d.stateLoading = false;
    if (o.poll) return { ok: false, err };
    d.readError = err;
    if (isOfflineCode(err.code)) d.online = false;
    if (!o.silent) rerender();
    return { ok: false, err };
  }
}

export async function pollStates() {
  if (pollingStates || document.hidden || state.devicesLoading) return;
  pollingStates = true;
  try {
    const targets = devices.filter((d) => d.enabled && !d.busy && !d.stateLoading);
    const changed = [];
    await Promise.all(targets.map(async (d) => {
      const res = await loadDeviceState(d, { silent: true, poll: true, keepFailure: true });
      if (res.ok && res.changed) changed.push(d);
    }));
    if (changed.length) {
      changed.forEach((d) => {
        d.flashUntil = Date.now() + 1600;
        toast('设备状态已变更：' + d.name + ' → ' + (d.power === 'on' ? '已开启' : '已关闭'), 'info', 3200);
        announce(d.name + ' 状态变为' + (d.power === 'on' ? '已开启' : '已关闭'));
        const id = d.id;
        setTimeout(() => {
          $$('.card[data-device-id]').forEach((el) => { if (el.dataset.deviceId === id) el.classList.remove('is-flash'); });
        }, 1700);
      });
      rerender();
    }
  } finally {
    pollingStates = false;
  }
}

/* ---------- 属性读取 ---------- */
export async function loadDeviceProperties(d, opts) {
  const o = opts || {};
  if (!d || d.propsLoading) return { ok: false, skipped: true };
  if (!d.enabled) { d.propsSkipped = true; return { ok: false, skipped: true }; }
  if (state.propertiesStatus !== 'ready') return { ok: false, skipped: true };
  d.propsLoading = true;
  d.propsError = null;
  try {
    const data = await api('/api/devices/' + enc(d.id) + '/properties');
    const values = Array.isArray(data.values) ? data.values : [];
    const map = {};
    values.forEach((v) => { map[Number(v.siid) + '/' + Number(v.piid)] = v; });
    const attrs = {}, raw = {}, codes = {};
    state.properties.forEach((p) => {
      if (p.key === 'power') return;
      const item = map[Number(p.siid) + '/' + Number(p.piid)];
      if (!item) { codes[p.key] = null; return; }
      const code = Number(item.code == null ? 0 : item.code);
      codes[p.key] = code;
      if (code !== 0) return;
      raw[p.key] = item.value;
      const val = decodeAttr(p.key, item.value);
      attrs[p.key] = val === null ? undefined : val;
    });
    d.raw = raw;
    d.attrs = attrs;
    d.propCodes = codes;
    d.propsLoaded = true;
    d.propsLoading = false;
    d.propsCheckedAt = Date.now();
    d.propsMode = data.mode || null;
    d.propsError = null;
    if (draft && draft.deviceId === d.id && !o.preserveDraft) {
      resetDrafts(d);
      draft.fromLoaded = true;
    }
    if (!o.silent) rerender();
    return { ok: true, data };
  } catch (err) {
    d.propsLoading = false;
    d.propsError = err;
    if (!o.silent) rerender();
    return { ok: false, err };
  }
}

export async function refreshDeviceProperties(d) {
  if (!d) return;
  if (d.busy) { toast('正在处理上一步操作，请稍候', 'warn'); return; }
  const key = captureFocus();
  const res = await loadDeviceProperties(d);
  if (res.ok) toast(d.name + ' · 已重新读取属性', 'ok');
  else if (res.err) toast('属性读取失败：' + describeError(res.err).text, 'error');
  if (key) rerender({ focusKey: key });
  return res;
}

/* ---------- 倒计时 ---------- */
export async function loadDeviceCountdown(d, opts) {
  const o = opts || {};
  if (!d || d.countdownLoading) return { ok: false, skipped: true };
  d.countdownLoading = true;
  const prevActive = isActiveCountdown(d.countdown);
  try {
    const task = await api('/api/devices/' + enc(d.id) + '/countdown');
    d.countdown = normalizeCountdown(task);
    d.countdownLoaded = true;
    d.countdownError = null;
    d.countdownLoading = false;
    if (prevActive && !isActiveCountdown(d.countdown)) {
      await loadDeviceState(d, { silent: true, keepFailure: true });
      if (o.announce !== false) {
        const st = d.countdown && d.countdown.status;
        if (st === 'completed' || st === 'fired') {
          announce('服务端倒计时到点，' + d.name + ' 已关闭，状态回读：' + (d.power === 'on' ? '已开启' : d.power === 'off' ? '已关闭' : '未知'));
          toast('服务端倒计时到点 · ' + d.name + '（回读：' + (d.power === 'on' ? '已开启' : d.power === 'off' ? '已关闭' : '状态未知') + '）', 'ok', 5000);
        } else if (st === 'failed') {
          toast('服务端倒计时到点关闭失败 · ' + d.name, 'error', 7000);
        }
      }
    }
    if (!o.silent) rerender();
    return { ok: true, task: d.countdown };
  } catch (err) {
    d.countdownLoading = false;
    if (err.code === 'COUNTDOWN_NOT_FOUND') {
      d.countdown = null;
      d.countdownLoaded = true;
      d.countdownError = null;
    } else {
      d.countdownError = err;
      d.countdownLoaded = true;
    }
    if (!o.silent) rerender();
    return { ok: false, err };
  }
}

export async function pollCountdowns() {
  if (pollingCountdowns || document.hidden) return;
  pollingCountdowns = true;
  try {
    const targets = devices.filter((d) => isActiveCountdown(d.countdown) && !d.countdownLoading);
    if (!targets.length) return;
    const changed = [];
    await Promise.all(targets.map(async (d) => {
      const before = d.countdown && d.countdown.status;
      const res = await loadDeviceCountdown(d, { silent: true });
      if (res.ok && before !== (d.countdown && d.countdown.status)) changed.push(d);
    }));
    if (changed.length) rerender();
  } finally {
    pollingCountdowns = false;
  }
}

export async function syncServerClock(opts) {
  const o = opts || {};
  try {
    const data = await api('/api/countdowns?active_only=true');
    if (typeof data.now_ts === 'number') {
      state.timeline.serverOffset = data.now_ts * 1000 - Date.now();
      state.timeline.syncedAt = Date.now();
    }
    if (!o.silent) rerender();
    return true;
  } catch (err) {
    return false;
  }
}

export async function resyncClock() {
  const ok = await syncServerClock({ silent: true });
  rerender();
  if (ok) toast('已按服务端时间对时 · ' + formatClock(Date.now() + state.timeline.serverOffset), 'ok');
  else toast('对时失败：读不到服务端时间', 'warn');
}

/* ---------- 开关 ---------- */
const POWER_ACTION = { on: 'power_on', off: 'power_off', toggle: 'toggle' };

export async function runPower(deviceId, cmd, meta) {
  const m = meta || {};
  const d = deviceById(deviceId);
  if (!d || d.busy) return;
  const originKey = m.originKey || captureFocus();
  if (!d.enabled) {
    const err = makeClientError('DEVICE_DISABLED', d.id, { state: cmd });
    d.lastFailure = { title: (POWER_CMD_TEXT(cmd)) + '失败', err, retry: null, at: Date.now() };
    rerender({ focusKey: originKey });
    toast('不能控制：设备在 devices.json 中已禁用', 'warn');
    return;
  }
  d.lastFailure = null;
  d.busy = true;
  d.busyPhase = '下发指令';
  rerender({ focusKey: null });
  try {
    if (cmd === 'toggle') {
      await api('/api/devices/' + enc(d.id) + '/toggle', { method: 'POST' });
    } else {
      await api('/api/devices/' + enc(d.id) + '/state', { method: 'PUT', body: { power: cmd === 'on' ? 'on' : 'off' } });
    }
    d.busyPhase = '回读状态';
    rerender({ focusKey: null });
    const read = await api('/api/devices/' + enc(d.id) + '/state');
    d.power = read.power === 'on' || read.power === 'off' ? read.power : 'unknown';
    d.stateMode = read.mode || null;
    d.lastVerified = Date.now();
    d.lastReadReq = read.request_id || null;
    d.online = true;
    d.readError = null;
    d.busy = false;
    d.busyPhase = null;
    d.lastFailure = null;
    recordHistory(d, POWER_ACTION[cmd] || 'power_on', 'ok', null, read.request_id);
    rerender({ focusKey: originKey, fallback: state.drawer.open ? '#drawerTitle' : null });
    toast(d.name + ' · ' + (d.power === 'on' ? '已开启' : d.power === 'off' ? '已关闭' : '状态未知') + ' · 已回读确认', 'ok');
  } catch (err) {
    d.busy = false;
    d.busyPhase = null;
    await loadDeviceState(d, { silent: true, keepFailure: true });
    d.lastFailure = { title: (POWER_CMD_TEXT(cmd)) + '失败', err, retry: () => runPower(deviceId, cmd, m), at: Date.now() };
    recordHistory(d, POWER_ACTION[cmd] || 'power_on', 'error', err, err.request_id);
    rerender({ focusKey: originKey, fallback: state.drawer.open ? '#drawerTitle' : null });
    toast((POWER_CMD_TEXT(cmd)) + '失败：' + describeError(err).text, 'error', 7000);
    if (state.drawer.open && state.drawer.deviceId === d.id) {
      const body = $('#drawerBody');
      if (body) body.scrollTop = 0;
      focusDrawerAlert();
    }
  }
}
function POWER_CMD_TEXT(cmd) { return cmd === 'on' ? '开启' : cmd === 'off' ? '关闭' : '翻转'; }

export async function refreshDeviceState(d) {
  if (!d) return;
  const res = await loadDeviceState(d, { keepFailure: false });
  if (state.drawer.open && state.drawer.deviceId === d.id) {
    await loadDeviceProperties(d, { silent: true });
    rerender();
  }
  if (res.ok) {
    toast(d.name + ' · 已回读 · ' + (d.power === 'on' ? '已开启' : d.power === 'off' ? '已关闭' : '状态未知'), 'ok');
  } else if (res.err) {
    toast('回读失败：' + describeError(res.err).text, 'error', 7000);
  }
}

/* ---------- 属性写入 ---------- */
export async function writeProperty(d, key, wireValue, meta) {
  const m = meta || {};
  const def = findProp(key);
  if (!d || !def) return false;
  if (d.busy) { toast('正在处理上一步操作，请稍候', 'warn'); return false; }
  const originKey = m.originKey || captureFocus();
  d.lastFailure = null;
  state.drawer.confirm = null;
  d.busy = true;
  d.busyPhase = '写入属性';
  rerender({ focusKey: null });
  let wrote = false;
  try {
    const result = await api('/api/devices/' + enc(d.id) + '/properties', {
      method: 'PUT',
      body: { siid: Number(def.siid), piid: Number(def.piid), value: wireValue }
    });
    const item = result && Array.isArray(result.results) ? result.results[0] : null;
    if (item && item.code != null && Number(item.code) !== 0) {
      throw makeClientError('COMMAND_FAILED', d.id, { siid: def.siid, piid: def.piid, code: item.code }, '设备拒绝了这次属性写入（code ' + item.code + '）');
    }
    wrote = true;
    d.busyPhase = '回读属性';
    rerender({ focusKey: null });
    let readErr = null;
    try {
      const res = await api('/api/devices/' + enc(d.id) + '/properties?items=' + Number(def.siid) + '/' + Number(def.piid));
      const v = res && Array.isArray(res.values) ? res.values[0] : null;
      if (!v) throw makeClientError('INTERNAL_ERROR', d.id, null, '回读没有返回这一项');
      const code = Number(v.code == null ? 0 : v.code);
      d.propCodes[key] = code;
      if (code === 0) {
        d.raw[key] = v.value;
        const val = decodeAttr(key, v.value);
        d.attrs[key] = val === null ? undefined : val;
      }
      d.propsCheckedAt = Date.now();
      d.propsError = null;
    } catch (e) { readErr = e; d.propsError = e; }
    d.lastWrite = { key, at: Date.now() };
    if (draft && draft.deviceId === d.id) syncDraftAfterWrite(d, key, m);
    d.busy = false;
    d.busyPhase = null;
    const detail = { name: def.name };
    if (m.historyValue !== undefined) detail.value = m.historyValue;
    else if (!['cycle_timer', 'local_timer', 'indicator_dnd', 'momentary_mode'].includes(key)) detail.value = wireValue;
    recordHistory(d, 'property_set', 'ok', detail, result.request_id);
    rerender({ focusKey: originKey, fallback: state.drawer.open ? '#drawerTitle' : null });
    if (readErr) {
      toast((m.label || def.name) + ' · 已写入，但回读失败：' + describeError(readErr).text, 'warn', 7000);
    } else {
      toast((m.label || def.name) + ' · 已写入并回读', 'ok');
    }
    return true;
  } catch (err) {
    d.busy = false;
    d.busyPhase = null;
    if (wrote) {
      d.lastFailure = { title: (m.label || def.name) + '回读失败', err, retry: () => writeProperty(d, key, wireValue, m), at: Date.now() };
    } else {
      d.lastFailure = { title: (m.label || def.name) + '失败', err, retry: m.retry || (() => writeProperty(d, key, wireValue, m)), at: Date.now() };
    }
    recordHistory(d, 'property_set', 'error', err, err.request_id);
    await loadDeviceProperties(d, { silent: true, preserveDraft: true });
    rerender({ focusKey: originKey, fallback: state.drawer.open ? '#drawerTitle' : null });
    if (state.drawer.open && state.drawer.deviceId === d.id) {
      const body = $('#drawerBody');
      if (body) body.scrollTop = 0;
      focusDrawerAlert();
    }
    toast((m.label || def.name) + '失败：' + describeError(err).text, 'error', 7000);
    return false;
  }
}

function syncDraftAfterWrite(d, key, meta) {
  if (!draft) return;
  const path = meta.draftPath;
  if (path === 'cycle' || path === 'local' || path === 'dnd' || path === 'momentary') {
    if (d.attrs[key] !== undefined) draft[path] = clone(d.attrs[key]);
  } else if (path === 'deviceTimer') {
    draft.deviceTimer = d.attrs.double_click_countdown == null ? '' : String(d.attrs.double_click_countdown);
  }
  draft.fromLoaded = true;
}

export function resetDraftSection(section) {
  const d = currentDevice();
  if (!d || !draft) return;
  if (section === 'cycle') draft.cycle = clone(d.attrs.cycle_timer || draft.cycle);
  else if (section === 'local') draft.local = clone(d.attrs.local_timer || draft.local);
  else if (section === 'dnd') draft.dnd = clone(d.attrs.indicator_dnd || draft.dnd);
  else if (section === 'momentary') draft.momentary = clone(d.attrs.momentary_mode || draft.momentary);
  else if (section === 'deviceTimer') draft.deviceTimer = d.attrs.double_click_countdown == null ? '' : String(d.attrs.double_click_countdown);
  state.drawer.confirm = null;
}

function failClient(d, title, code, detail, message, retry) {
  const err = makeClientError(code, d.id, detail, message);
  d.lastFailure = { title, err, retry: retry || null, at: Date.now() };
  rerender({ focusKey: null });
  const body = $('#drawerBody');
  if (body) body.scrollTop = 0;
  focusDrawerAlert();
  toast(title + '：' + describeError(err).text, 'error', 7000);
}

export function commitCycle() {
  const d = currentDevice();
  if (!d || !draft) return;
  const wire = encodeCycle(draft.cycle);
  if (wire == null) {
    failClient(d, '写入循环定时失败', 'INVALID_PROPERTY_VALUE', { expected: '合法的时间 / 时长 / 结束状态', actual: clone(draft.cycle) },
      '循环定时格式不合法：请检查时间是否填全，时长的小时须为 0–23、分钟须为 0–59。');
    return;
  }
  writeProperty(d, 'cycle_timer', wire, { label: '循环定时', draftPath: 'cycle', originKey: 'cycle-save', retry: () => commitCycle() });
}
export function commitLocal() {
  const d = currentDevice();
  if (!d || !draft) return;
  const invalid = draft.local.groups.findIndex((g) => g.enabled && !g.onSwitch && !g.offSwitch);
  if (invalid >= 0) {
    failClient(d, '写入本地定时失败', 'INVALID_PROPERTY_VALUE', { expected: '启用组至少保留一个定时子开关', actual: clone(draft.local.groups[invalid]) },
      '组 ' + (invalid + 1) + ' 已启用时，“定时开启”和“定时关闭”至少要保留一个；米家不会保存两个都关闭的设置。');
    return;
  }
  const wire = encodeLocal(draft.local);
  if (wire == null) {
    failClient(d, '写入本地定时失败', 'INVALID_PROPERTY_VALUE', { expected: '三组合法时间', actual: clone(draft.local) },
      '本地定时格式不合法：请检查三组的开启 / 关闭时间是否都已填写。');
    return;
  }
  writeProperty(d, 'local_timer', wire, { label: '本地定时', draftPath: 'local', originKey: 'local-save', retry: () => commitLocal() });
}
export function commitDnd() {
  const d = currentDevice();
  if (!d || !draft) return;
  const wire = encodeDnd(draft.dnd);
  if (wire == null) {
    failClient(d, '写入面板灯勿扰模式失败', 'INVALID_PROPERTY_VALUE', { expected: '启用位 + 合法起止时间', actual: clone(draft.dnd) },
      '勿扰时段格式不合法：请填写开始与结束时间。');
    return;
  }
  writeProperty(d, 'indicator_dnd', wire, { label: '面板灯勿扰模式', draftPath: 'dnd', originKey: 'dnd-save', retry: () => commitDnd() });
}
export function commitMomentary() {
  const d = currentDevice();
  if (!d || !draft) return;
  const m = draft.momentary;
  const wire = encodeMomentary(m);
  if (wire == null) {
    failClient(d, '写入点动模式失败', 'INVALID_PROPERTY_VALUE', { expected: 'uint32（秒 0..65535）', actual: clone(m) },
      '点动模式格式不合法：持续时长须为 0–65535 的整数秒。');
    return;
  }
  if (m.enabled && Number(m.seconds) < 1) {
    failClient(d, '写入点动模式失败', 'INVALID_PROPERTY_VALUE', { expected: '启用时持续秒数 1..65535', actual: m.seconds },
      '已启用点动模式时，按下后的持续时长须为 1–65535 秒。');
    return;
  }
  writeProperty(d, 'momentary_mode', wire, { label: '点动模式', draftPath: 'momentary', originKey: 'mom-save', retry: () => commitMomentary() });
}
export function commitDeviceTimer() {
  const d = currentDevice();
  if (!d || !draft) return;
  const v = toInt(draft.deviceTimer);
  if (!Number.isInteger(v) || v < 0 || v > 1439) {
    failClient(d, '写入双击倒计时关闭失败', 'INVALID_PROPERTY_VALUE', { expected: 'uint16 0..1439 分钟', actual: draft.deviceTimer },
      '设备本地倒计时的时长须为 0–1439 的整数分钟（0 表示关闭此功能）。');
    return;
  }
  writeProperty(d, 'double_click_countdown', v, { label: '双击倒计时关闭 → ' + v + ' 分钟', draftPath: 'deviceTimer', historyValue: v + ' 分钟', originKey: 'device-timer-save', retry: () => commitDeviceTimer() });
}

/* ---------- 服务端倒计时动作 ---------- */
export async function startCountdown(d, seconds) {
  if (!d || d.busy) return;
  const originKey = captureFocus();
  if (!Number.isInteger(seconds) || seconds < 1 || seconds > 86400) {
    failClient(d, '创建服务端倒计时失败', 'INVALID_DURATION', { expected: '1..86400 秒', actual: seconds },
      '倒计时时长须为 1 到 86400 秒（1 分钟到 24 小时）。');
    return;
  }
  if (!d.enabled) {
    failClient(d, '创建服务端倒计时失败', 'DEVICE_DISABLED', { state: 'countdown' });
    return;
  }
  const hadActive = isActiveCountdown(d.countdown);
  d.lastFailure = null;
  d.busy = true;
  d.busyPhase = '创建倒计时';
  rerender({ focusKey: null });
  try {
    const task = await api('/api/devices/' + enc(d.id) + '/countdown', {
      method: 'POST', body: { duration_seconds: seconds, action: 'off' }
    });
    d.countdown = normalizeCountdown(task);
    d.countdownLoaded = true;
    d.countdownError = null;
    d.busy = false;
    d.busyPhase = null;
    recordHistory(d, 'countdown_create', 'ok', { duration_seconds: seconds }, task.request_id);
    rerender({ focusKey: originKey, fallback: state.drawer.open ? '#drawerTitle' : null });
    toast('服务端倒计时已创建 · ' + formatDuration(seconds) + ' 后关闭' + (hadActive ? '（已覆盖原倒计时）' : ''), 'ok');
  } catch (err) {
    d.busy = false;
    d.busyPhase = null;
    d.lastFailure = { title: '创建服务端倒计时失败', err, retry: () => startCountdown(d, seconds), at: Date.now() };
    recordHistory(d, 'countdown_create', 'error', err, err.request_id);
    rerender({ focusKey: originKey, fallback: state.drawer.open ? '#drawerTitle' : null });
    toast('倒计时设置失败：' + describeError(err).text, 'error', 7000);
    if (state.drawer.open && state.drawer.deviceId === d.id) {
      const body = $('#drawerBody');
      if (body) body.scrollTop = 0;
      focusDrawerAlert();
    }
  }
}

export async function cancelCountdown(d) {
  if (!d || d.busy) return;
  const originKey = captureFocus();
  d.lastFailure = null;
  d.busy = true;
  d.busyPhase = '取消倒计时';
  rerender({ focusKey: null });
  try {
    const res = await api('/api/devices/' + enc(d.id) + '/countdown', { method: 'DELETE' });
    d.busy = false;
    d.busyPhase = null;
    recordHistory(d, 'countdown_cancel', 'ok', null, res.request_id);
    await loadDeviceCountdown(d, { silent: true, announce: false });
    rerender({ focusKey: originKey, fallback: state.drawer.open ? '#drawerTitle' : null });
    toast(res.cancelled ? '服务端倒计时已取消' : '当前没有可取消的倒计时', res.cancelled ? 'ok' : 'info');
  } catch (err) {
    d.busy = false;
    d.busyPhase = null;
    d.lastFailure = { title: '取消服务端倒计时失败', err, retry: () => cancelCountdown(d), at: Date.now() };
    recordHistory(d, 'countdown_cancel', 'error', err, err.request_id);
    rerender({ focusKey: originKey, fallback: state.drawer.open ? '#drawerTitle' : null });
    toast('取消失败：' + describeError(err).text, 'error', 7000);
    if (state.drawer.open && state.drawer.deviceId === d.id) {
      const body = $('#drawerBody');
      if (body) body.scrollTop = 0;
      focusDrawerAlert();
    }
  }
}

export async function calibrateCountdown(d) {
  if (!d || d.busy) return;
  const originKey = captureFocus();
  d.busy = true;
  d.busyPhase = '对时';
  rerender({ focusKey: null });
  const res = await loadDeviceCountdown(d, { silent: true, announce: false });
  d.busy = false;
  d.busyPhase = null;
  if (res.ok) {
    rerender({ focusKey: originKey, fallback: state.drawer.open ? '#drawerTitle' : null });
    toast('已向服务端对时 · 剩余 ' + (d.countdown ? formatDuration(Math.ceil((d.countdown._endsAt - Date.now()) / 1000)) : '—'), 'ok');
  } else {
    d.lastFailure = { title: '对时失败', err: res.err, retry: () => calibrateCountdown(d), at: Date.now() };
    rerender({ focusKey: originKey, fallback: state.drawer.open ? '#drawerTitle' : null });
    toast('对时失败：' + (res.err ? describeError(res.err).text : '未知原因'), 'error', 7000);
  }
}

/* ---------- 刷新 IP 与发现 ---------- */
export async function refreshIp(deviceId) {
  const d = deviceById(deviceId);
  if (!d || d.busy) return;
  const originKey = captureFocus();
  d.busy = true;
  d.busyPhase = '刷新 IP';
  d.lastFailure = null;
  rerender({ focusKey: null });
  try {
    const data = await api('/api/devices/' + enc(d.id) + '/refresh', { method: 'POST' });
    d.busy = false;
    d.busyPhase = null;
    const configured = data.configured_ip || '（未配置）';
    const discovered = data.discovered_ip || '（未发现）';
    const text = data.changed
      ? '配置 ' + configured + ' → 发现 ' + discovered + '。' + (data.apply_hint || '请手工更新 devices.json 中该设备的 ip。')
      : 'IP 未变化（当前：' + discovered + '）。';
    d.lastRefresh = { changed: !!data.changed, text, at: Date.now() };
    recordHistory(d, 'refresh_ip', 'ok', { changed: !!data.changed, configured_ip: data.configured_ip || null, discovered_ip: data.discovered_ip || null }, data.request_id);
    rerender({ focusKey: originKey, fallback: state.drawer.open ? '#drawerTitle' : null });
    toast(data.changed ? 'IP 已变化，请查看提示' : 'IP 未变化', data.changed ? 'warn' : 'ok');
  } catch (err) {
    d.busy = false;
    d.busyPhase = null;
    d.lastRefresh = { changed: false, error: true, text: describeError(err).text + '（' + err.code + '）', at: Date.now() };
    d.lastFailure = { title: '刷新 IP 失败', err, retry: () => refreshIp(d.id), at: Date.now() };
    recordHistory(d, 'refresh_ip', 'error', err, err.request_id);
    rerender({ focusKey: originKey, fallback: state.drawer.open ? '#drawerTitle' : null });
    toast('刷新 IP 失败：' + describeError(err).text, 'error', 7000);
    if (state.drawer.open && state.drawer.deviceId === d.id) {
      const body = $('#drawerBody');
      if (body) body.scrollTop = 0;
      focusDrawerAlert();
    }
  }
}

export async function scanNetwork() {
  if (state.discover.phase === 'scanning') return;
  state.discover.phase = 'scanning';
  state.discover.error = null;
  rerender();
  try {
    const data = await api('/api/discover');
    state.discover.results = Array.isArray(data.devices) ? data.devices : [];
    state.discover.resultsAt = Date.now();
    state.discover.phase = 'results';
    rerender();
    toast('扫描完成 · 发现 ' + state.discover.results.length + ' 台设备', 'ok');
  } catch (err) {
    state.discover.phase = 'error';
    state.discover.error = err;
    state.discover.results = null;
    rerender();
    toast('扫描失败：' + describeError(err).text, 'error');
  }
}

/* ---------- 本机设置 ---------- */
export function setPollSeconds(v) {
  const n = Number(v);
  state.pollSeconds = [10, 30, 60, 0].includes(n) ? n : 10;
  savePollSetting(state.pollSeconds);
  try { window.dispatchEvent(new CustomEvent('smartplug:poll-changed', { detail: { seconds: state.pollSeconds } })); } catch (e) { /* ignore */ }
  toast(state.pollSeconds ? ('自动刷新已设为每 ' + state.pollSeconds + ' 秒') : '自动刷新已关闭', 'ok');
}

/* ---------- 其它 ---------- */
export function reloadDevices() { return loadDevices(); }
export function reloadCapabilities() { return loadCapabilities().then(() => rerender()); }
export { formatDuration };
