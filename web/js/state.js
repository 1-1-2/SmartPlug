/* 运行态：设备、属性清单、抽屉/看板/时间轴的界面状态。唯一的数据源在服务端，这里只缓存视图需要的东西。 */
import { clone } from './util.js';
import { defaultCycle, defaultLocal, defaultDnd, defaultMomentary } from './codec.js';

export const HISTORY_KEY = 'miio.history.v1';
export const HISTORY_VERSION = 1;
export const MAX_HISTORY_ITEMS = 200;
export const COUNTDOWN_MAX_SECONDS = 86400;
export const COUNTDOWN_POLL_MS = 30000;
export const ACTIVE_STATUSES = { scheduled: true, retrying: true, firing: true };
export const STATE_POLL_KEY = 'miio.statePoll.v1';
export const STATE_POLL_CHOICES = [10, 30, 60, 0];

export function isActiveStatus(status) { return ACTIVE_STATUSES[status] === true; }
export function isActiveCountdown(cd) { return !!cd && isActiveStatus(cd.status); }

/* 服务端任务的本地投影：收到任务时记下 sync 时刻与 remaining_seconds，本地只做平滑递减显示。 */
export function normalizeCountdown(task) {
  if (!task) return null;
  const now = Date.now();
  const remaining = typeof task.remaining_seconds === 'number'
    ? Math.max(0, Math.ceil(task.remaining_seconds))
    : (task.fire_at_ts ? Math.max(0, Math.ceil(task.fire_at_ts - now / 1000)) : 0);
  const endsAt = task.fire_at_ts ? Number(task.fire_at_ts) * 1000 : now + remaining * 1000;
  return Object.assign({}, task, { _syncedAt: now, _remaining: remaining, _endsAt: endsAt });
}
export function countdownRemaining(cd, nowLocal) {
  if (!cd) return 0;
  const now = nowLocal == null ? Date.now() : nowLocal;
  if (typeof cd._remaining === 'number' && cd._syncedAt) {
    return Math.max(0, cd._remaining - Math.floor((now - cd._syncedAt) / 1000));
  }
  return Math.max(0, Math.ceil((cd._endsAt - now) / 1000));
}

export const state = {
  view: 'wall',
  devicesLoading: true,
  devicesError: null,
  properties: [],
  propertiesStatus: 'loading',
  propertiesError: null,
  health: { ok: null, data: null, error: null },
  serviceText: '正在检查服务…',
  refreshingAll: false,
  pollSeconds: 10,
  cdCustom: '10',
  cdUnit: 'min',
  timeline: { expanded: false, openEventKey: null, serverOffset: 0, syncedAt: Date.now(), renderedAt: Date.now() },
  board: { windowHours: 24, filter: 'all', selectedDeviceId: null, openEventKey: null, renderedAt: Date.now() },
  drawer: {
    open: false, mode: 'device', deviceId: null, tab: 'control', histScope: 'device',
    showTech: false, confirm: null, openGroups: [true, false, false], lastFocusKey: null
  },
  discover: { phase: 'idle', results: null, error: null, refreshing: {}, resultsAt: null },
  historyDialog: { open: false }
};

export const devices = [];
const propByKey = {};
const propBySi = {};

export function deviceById(id) { return devices.find((d) => d.id === id) || null; }
export function currentDevice() {
  return state.drawer.mode === 'device' && state.drawer.deviceId ? deviceById(state.drawer.deviceId) : null;
}
export function statusOf(d) {
  if (!d) return 'unknown';
  if (!d.enabled) return 'disabled';
  return (d.power === 'on' || d.power === 'off') ? d.power : 'unknown';
}
export const STATUS_TEXT = { on: '已开启', off: '已关闭', unknown: '状态未知', disabled: '已禁用' };
export const POWER_CMD_TEXT = { on: '开启', off: '关闭', toggle: '翻转' };

export function makeDevice(dto) {
  return {
    id: String(dto.id),
    name: dto.name || dto.id,
    model: dto.model || '',
    did: dto.did,
    ip: dto.ip || '',
    mac: dto.mac || '',
    enabled: dto.enabled !== false,
    token_masked: dto.token_masked || '',
    has_token: !!dto.has_token,
    power: 'unknown',
    online: null,
    stateMode: null,
    stateLoading: false,
    readError: null,
    lastVerified: null,
    lastReadReq: null,
    busy: false,
    busyPhase: null,
    lastFailure: null,
    raw: {},
    attrs: {},
    propCodes: {},
    propsLoaded: false,
    propsLoading: false,
    propsError: null,
    propsCheckedAt: null,
    propsMode: null,
    countdown: null,
    countdownLoaded: false,
    countdownLoading: false,
    countdownError: null,
    lastWrite: null,
    lastRefresh: null,
    flashUntil: 0
  };
}

/* ---------- 能力清单 ---------- */
export function setPropertyDefs(list) {
  state.properties = Array.isArray(list) ? list : [];
  Object.keys(propByKey).forEach((k) => { delete propByKey[k]; });
  Object.keys(propBySi).forEach((k) => { delete propBySi[k]; });
  state.properties.forEach((p) => {
    if (p.key) propByKey[p.key] = p;
    propBySi[Number(p.siid) + '/' + Number(p.piid)] = p;
  });
}
export function findProp(key) { return propByKey[key] || null; }
export function findPropBySi(siid, piid) { return propBySi[Number(siid) + '/' + Number(piid)] || null; }
export function propName(key) {
  const p = propByKey[key];
  return p && p.name ? p.name : key;
}

/* ---------- 属性可用性 ---------- */
export function propCode(d, key) {
  const c = d && d.propCodes ? d.propCodes[key] : undefined;
  return c === undefined ? null : c;
}
export function propKnown(d, key) {
  return !!(d && d.propsLoaded && propCode(d, key) === 0 && d.attrs && d.attrs[key] !== undefined);
}

/* 取一个属性当前可用值；读不到/解析失败返回 undefined */
export function attrOf(d, key) {
  if (!d || !propKnown(d, key)) return undefined;
  const v = d.attrs[key];
  return v === null ? undefined : v;
}

/* ---------- 草稿（防误改，分区域保存） ---------- */
export let draft = null;
export function setDraft(v) { draft = v; }
export function resetDrafts(d) {
  draft = {
    deviceId: d.id,
    fromLoaded: !!d.propsLoaded,
    cycle: clone(d.attrs.cycle_timer || defaultCycle()),
    local: clone(d.attrs.local_timer || defaultLocal()),
    dnd: clone(d.attrs.indicator_dnd || defaultDnd()),
    momentary: clone(d.attrs.momentary_mode || defaultMomentary()),
    deviceTimer: d.attrs.double_click_countdown == null ? '' : String(d.attrs.double_click_countdown)
  };
}
export function setDraftValue(path, value) {
  if (!draft) return;
  const parts = String(path).split('.');
  let obj = draft;
  for (let i = 0; i < parts.length - 1; i++) {
    const k = parts[i];
    if (obj[k] == null) obj[k] = {};
    obj = obj[k];
  }
  obj[parts[parts.length - 1]] = value;
}
export function getDraftValue(path) {
  return String(path).split('.').reduce((obj, k) => (obj == null ? undefined : obj[k]), draft);
}

/* ---------- 轮询间隔（本机设置） ---------- */
export function loadPollSetting() {
  let v = 10;
  try {
    const raw = window.localStorage ? localStorage.getItem(STATE_POLL_KEY) : null;
    if (raw !== null && STATE_POLL_CHOICES.indexOf(Number(raw)) !== -1) v = Number(raw);
  } catch (e) { /* 隐私模式静默降级 */ }
  return v;
}
export function savePollSetting(v) {
  try { if (window.localStorage) localStorage.setItem(STATE_POLL_KEY, String(v)); } catch (e) { /* ignore */ }
}
