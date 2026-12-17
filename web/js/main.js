/* 入口：事件委托、定时器、首屏加载。 */
import {
  state, devices, deviceById, currentDevice, draft, loadPollSetting, isActiveCountdown, countdownRemaining,
  findProp, setDraftValue, getDraftValue
} from './state.js';
import { $, $$, formatRemaining, formatClock } from './util.js';
import { makeClientError, describeError } from './errors.js';
import {
  loadHealth, loadCapabilities, loadDevices, refreshAll, runPower, refreshDeviceState,
  writeProperty, startCountdown, cancelCountdown, calibrateCountdown, loadDeviceCountdown,
  refreshIp, scanNetwork, syncServerClock, resyncClock, pollStates, pollCountdowns,
  setPollSeconds, refreshDeviceProperties, reloadDevices, reloadCapabilities,
  commitCycle, commitLocal, commitDnd, commitMomentary, commitDeviceTimer, resetDraftSection
} from './actions.js';
import {
  initViews, openDrawer, closeDrawer, switchTab, gotoTimer, switchDevice, switchView,
  openHistoryDialog, closeHistoryDialog, syncDrawerModality
} from './views.js';
import { openDiscoverDialog, openSettingsDialog, closeDialog } from './dialogs.js';
import { syncDraftUI, activeTab, TABS } from './drawer.js';
import { clearHistory } from './history.js';
import { toast, announce, captureFocus, restoreFocus } from './ui.js';
import { updateRelTimes, gridHasFocus, boardHasFocus } from './timeline.js';
import { renderBoardViews } from './board.js';
import { renderWall } from './wall.js';
import { rerender } from './app.js';
import { renderTopbar } from './topbar.js';

let resizeTimer = null;

function handleAction(target) {
  const action = target.dataset.action;
  const section = target.dataset.section;
  switch (action) {
    case 'open-device':
      openDrawer(target.dataset.device, {
        tab: target.dataset.tab || null,
        returnFocusKey: target.dataset.focus && target.dataset.focus.indexOf('card-error-') === 0
          ? ('detail-' + target.dataset.device)
          : (target.dataset.focus || null)
      });
      break;
    case 'card-power': {
      const d = deviceById(target.dataset.device);
      if (!d || d.busy) break;
      runPower(d.id, d.power === 'on' ? 'off' : 'on', { from: 'card', originKey: target.dataset.focus });
      break;
    }
    case 'power': {
      const d = currentDevice();
      if (d) runPower(d.id, target.dataset.cmd, { originKey: captureFocus() });
      break;
    }
    case 'read-state': {
      const d = deviceById(target.dataset.device) || currentDevice();
      if (d) refreshDeviceState(d);
      break;
    }
    case 'retry': {
      const d = target.dataset.device ? deviceById(target.dataset.device) : currentDevice();
      const fn = d && d.lastFailure && d.lastFailure.retry;
      if (typeof fn === 'function') fn();
      break;
    }
    case 'dismiss-error': {
      const d = currentDevice();
      if (d) { d.lastFailure = null; rerender({ focusKey: 'alert-dismiss', fallback: '#drawerTitle' }); }
      break;
    }
    case 'dismiss-refresh': {
      const d = currentDevice();
      if (d) { d.lastRefresh = null; rerender({ focusKey: 'refresh-ip' }); }
      break;
    }
    case 'nav-prev': switchDevice(-1); break;
    case 'nav-next': switchDevice(1); break;
    case 'close-drawer': closeDrawer(); break;
    case 'switch-tab': switchTab(target.dataset.tab); break;
    case 'goto-timer': gotoTimer(target.dataset.target); break;
    case 'draft-toggle': {
      if (!draft || target.disabled) break;
      const bind = target.dataset.bind;
      const next = !getDraftValue(bind);
      setDraftValue(bind, next);
      if (bind === 'local.master' && !next) draft.local.groups.forEach((g) => { g.enabled = false; });
      if (draft.local && /^local\.groups\.\d+\.enabled$/.test(bind)) {
        draft.local.master = draft.local.groups.some((g) => g.enabled);
      }
      syncDraftUI();
      break;
    }
    case 'draft-reset': {
      resetDraftSection(section);
      rerender({ focusKey: target.dataset.focus, fallback: '#drawerTitle' });
      break;
    }
    case 'ask-save': {
      if (section === 'cycle' || section === 'local' || section === 'momentary') {
        state.drawer.confirm = section;
        rerender({ focusKey: target.dataset.focus, fallback: '#drawerTitle' });
      }
      break;
    }
    case 'cancel-confirm': {
      state.drawer.confirm = null;
      const map = { cycle: 'cycle-save', local: 'local-save', momentary: 'mom-save' };
      rerender({ focusKey: section && map[section] ? map[section] : 'drawerTitle' });
      break;
    }
    case 'confirm-save': {
      state.drawer.confirm = null;
      if (section === 'cycle') commitCycle();
      else if (section === 'local') commitLocal();
      else if (section === 'momentary') commitMomentary();
      break;
    }
    case 'save-dnd': commitDnd(); break;
    case 'save-device-timer': commitDeviceTimer(); break;
    case 'prop-switch': {
      const d = currentDevice();
      const key = target.dataset.key;
      if (!d || d.busy) break;
      const next = !d.attrs[key];
      const def = findProp(key);
      writeProperty(d, key, next, {
        label: (def ? def.name : key) + ' → ' + (next ? '已开启' : '已关闭'),
        historyValue: next ? '开启' : '关闭',
        originKey: target.dataset.focus
      });
      break;
    }
    case 'toggle-tech': {
      state.drawer.showTech = !state.drawer.showTech;
      rerender({ focusKey: 'tech-toggle', fallback: '#drawerTitle' });
      break;
    }
    case 'refresh-props': {
      const d = currentDevice();
      if (d) refreshDeviceProperties(d);
      break;
    }
    case 'reload-capabilities': reloadCapabilities(); break;
    case 'reload-devices': reloadDevices(); break;
    case 'countdown-quick': {
      const d = currentDevice();
      const secs = Number(target.dataset.seconds);
      if (d && Number.isInteger(secs)) startCountdown(d, secs);
      break;
    }
    case 'countdown-custom': {
      const d = currentDevice();
      if (!d) break;
      const input = $('#cdCustom');
      const unit = state.cdUnit === 'sec' ? 'sec' : 'min';
      const n = input ? Number(input.value) : NaN;
      const max = unit === 'sec' ? 86400 : 1440;
      if (!Number.isInteger(n) || n < 1 || n > max) {
        const err = makeClientError('INVALID_DURATION', d.id, { expected: '1..' + max + ' ' + unit, actual: input ? input.value : null },
          '自定义时长须为 1–' + max + ' 的整数' + (unit === 'sec' ? '秒' : '分钟') + '。');
        d.lastFailure = { title: '创建服务端倒计时失败', err, retry: null, at: Date.now() };
        rerender({ focusKey: null });
        toast('时长不合法：' + describeError(err).text, 'error', 7000);
        break;
      }
      startCountdown(d, unit === 'sec' ? n : n * 60);
      break;
    }
    case 'countdown-cancel': {
      const d = currentDevice();
      if (d) cancelCountdown(d);
      break;
    }
    case 'countdown-calibrate': {
      const d = currentDevice();
      if (d) calibrateCountdown(d);
      break;
    }
    case 'read-countdown': {
      const d = deviceById(target.dataset.device) || currentDevice();
      if (d) loadDeviceCountdown(d).then((res) => {
        if (res && res.ok) toast('已重新读取倒计时状态', 'ok');
        else if (res && res.err) toast('倒计时读取失败：' + (res.err.code || ''), 'error');
      });
      break;
    }
    case 'refresh-ip': {
      const id = target.dataset.device || state.drawer.deviceId;
      if (id) refreshIp(id);
      break;
    }
    case 'hist-scope': {
      state.drawer.histScope = target.dataset.scope === 'all' ? 'all' : 'device';
      rerender({ focusKey: target.dataset.focus, fallback: '#drawerTitle' });
      break;
    }
    case 'ask-clear': {
      state.drawer.confirm = 'history-clear';
      rerender({ focusKey: target.dataset.focus, fallback: '#drawerTitle' });
      break;
    }
    case 'cancel-clear': {
      state.drawer.confirm = null;
      rerender({ focusKey: 'hist-clear' });
      break;
    }
    case 'confirm-clear': {
      clearHistory();
      state.drawer.confirm = null;
      rerender({ focusKey: null });
      toast('本机操作历史已清空', 'ok');
      announce('本机操作历史已清空');
      setTimeout(() => {
        const title = $('#historyDialog') && $('#historyDialog').open ? $('#historyTitle') : $('#drawerTitle');
        if (title) title.focus({ preventScroll: true });
      }, 0);
      break;
    }
    case 'open-history': openHistoryDialog(); break;
    case 'close-history': closeHistoryDialog(); break;
    case 'refresh-all': refreshAll(); break;
    case 'open-discover': openDiscoverDialog(); break;
    case 'close-discover': closeDialog('discoverDialog'); break;
    case 'open-settings': openSettingsDialog(); break;
    case 'close-settings': closeDialog('settingsDialog'); break;
    case 'discover-scan': scanNetwork(); break;
    case 'switch-view': switchView(state.view === 'board' ? 'wall' : 'board'); break;
    case 'toggle-timeline': {
      const want = !state.timeline.expanded;
      state.timeline.expanded = want;
      if (!want) state.timeline.openEventKey = null;
      rerender({ focusKey: 'topbar-expand' });
      announce(want ? '已展开每张卡的小时间轴' : '已收起每张卡的小时间轴');
      break;
    }
    case 'tl-marker': {
      const key = target.dataset.event;
      if (!key) break;
      if (target.closest('#boardPage')) {
        const closing = state.board.openEventKey === key;
        state.board.openEventKey = closing ? null : key;
        renderBoardViews();
        restoreFocus('tlmark-board-' + key) || restoreFocus('lane-next-board-' + key.split(':')[0]);
        announce(closing ? '已收起事件详情' : '已展开这一刻的详情');
      } else {
        const closing = state.timeline.openEventKey === key;
        state.timeline.openEventKey = closing ? null : key;
        renderWall();
        restoreFocus('tlmark-' + key);
        announce(closing ? '已收起事件详情' : '已展开这一刻的详情');
      }
      break;
    }
    case 'tl-select': {
      const id = target.dataset.device;
      if (!id) break;
      state.board.selectedDeviceId = state.board.selectedDeviceId === id ? null : id;
      renderBoardViews();
      restoreFocus('lane-name-board-' + id);
      const d = deviceById(id);
      announce(state.board.selectedDeviceId ? '已选中 ' + (d ? d.name : id) : '已取消选中');
      break;
    }
    case 'goto-device': {
      const id = target.dataset.device;
      if (!id) break;
      if (state.view === 'board') switchView('wall', { instant: true });
      openDrawer(id, { tab: 'timers' });
      break;
    }
    case 'resync-clock': resyncClock(); break;
    default: break;
  }
}

function bindEvents() {
  document.addEventListener('click', (e) => {
    const t = e.target && e.target.closest ? e.target.closest('[data-action]') : null;
    if (t) {
      if (t.disabled) return;
      handleAction(t);
      return;
    }
    const scrim = e.target && e.target.id === 'drawerScrim';
    if (scrim) { closeDrawer(); return; }
    const card = e.target && e.target.closest ? e.target.closest('#deviceGrid .card') : null;
    if (card && !e.target.closest('button, a, input, select, label, details, summary')) {
      openDrawer(card.dataset.deviceId, { returnFocusKey: 'detail-' + card.dataset.deviceId });
    }
  });

  document.addEventListener('change', (e) => {
    const el = e.target;
    if (!el) return;
    if (el.id === 'pollSelect') {
      setPollSeconds(el.value);
      rerender({ focusKey: 'poll-select' });
      return;
    }
    if (el.id === 'cdCustom') { state.cdCustom = el.value; return; }
    if (el.id === 'cdUnit') {
      state.cdUnit = el.value === 'sec' ? 'sec' : 'min';
      rerender({ focusKey: 'cd-unit' });
      return;
    }
    if (el.matches && el.matches('input[data-board-win]')) {
      state.board.windowHours = Number(el.value) === 6 ? 6 : Number(el.value) === 12 ? 12 : 24;
      state.board.openEventKey = null;
      renderBoardViews();
      restoreFocus('win-board-' + state.board.windowHours);
      announce('时间窗口 ' + state.board.windowHours + ' 小时');
      return;
    }
    if (el.matches && el.matches('input[data-board-filter]')) {
      const v = el.value;
      state.board.filter = (v === 'planned' || v === 'quiet') ? v : 'all';
      state.board.openEventKey = null;
      renderBoardViews();
      restoreFocus('filter-board-' + state.board.filter);
      return;
    }
    if (el.matches && el.matches('input[data-bind], select[data-bind]')) {
      const bind = el.dataset.bind;
      let value;
      if (el.type === 'checkbox') value = el.checked;
      else if (el.type === 'radio') value = el.dataset.type === 'bool' ? el.value === 'true' : el.value;
      else if (el.dataset.type === 'num') value = el.value === '' ? '' : Number(el.value);
      else value = el.value;
      setDraftValue(bind, value);
      if (bind === 'local.master' && value === false) draft.local.groups.forEach((g) => { g.enabled = false; });
      if (draft && draft.local && /^local\.groups\.\d+\.enabled$/.test(bind)) {
        draft.local.master = draft.local.groups.some((g) => g.enabled);
      }
      syncDraftUI();
      return;
    }
    if (el.matches && el.matches('[data-prop]')) {
      const d = currentDevice();
      if (!d || d.busy) return;
      const key = el.dataset.prop;
      let value;
      if (el.type === 'checkbox') value = el.checked;
      else if (el.type === 'radio') value = el.dataset.type === 'bool' ? el.value === 'true' : el.value;
      else if (el.dataset.type === 'num') value = Number(el.value);
      else value = el.value;
      const def = findProp(key);
      if (el.dataset.type === 'num') {
        if (!el.value || !Number.isFinite(value) || !Number.isInteger(value)) {
          toast((def ? def.name : key) + '：请输入整数', 'warn');
          rerender({ focusKey: el.dataset.focus });
          return;
        }
      }
      let label = def ? def.name : key;
      let historyValue;
      if (key === 'indicator') {
        label = '面板灯 → ' + (value ? '仅断电亮' : '常亮');
        historyValue = value ? '仅断电亮' : '常亮';
      } else if (key === 'power_memory' && def && def.values) {
        const hit = def.values.find((v) => v.value === value);
        label = '通电后状态 → ' + (hit ? hit.label : String(value));
        historyValue = hit ? hit.label : String(value);
      } else if (typeof value === 'boolean') {
        historyValue = value ? '开启' : '关闭';
      } else {
        historyValue = value;
      }
      writeProperty(d, key, value, { label, historyValue, originKey: el.dataset.focus });
      return;
    }
  });

  document.addEventListener('input', (e) => {
    if (e.target && e.target.id === 'cdCustom') state.cdCustom = e.target.value;
  });

  document.addEventListener('keydown', (e) => {
    const anyDialog = document.querySelector('dialog[open]');
    if (e.key === 'Escape') {
      if (anyDialog) return; // 原生 dialog 自己处理
      if (state.view === 'board' && state.board.openEventKey) {
        e.preventDefault();
        const key = state.board.openEventKey;
        state.board.openEventKey = null;
        renderBoardViews();
        restoreFocus('tlmark-board-' + key);
        announce('已收起事件详情');
        return;
      }
      if (state.timeline.openEventKey) {
        e.preventDefault();
        const key = state.timeline.openEventKey;
        state.timeline.openEventKey = null;
        renderWall();
        restoreFocus('tlmark-' + key);
        announce('已收起事件详情');
        return;
      }
      if (state.drawer.open) { e.preventDefault(); closeDrawer(); }
      return;
    }
    // 窄屏抽屉按模态处理：Tab 只在抽屉内循环
    if (e.key === 'Tab' && state.drawer.open && window.innerWidth < 960 && state.view === 'wall' && !anyDialog) {
      const drawerEl = $('#drawer');
      if (!drawerEl) return;
      const focusables = $$('button:not([disabled]), a[href], input:not([disabled]), select:not([disabled]), summary, [tabindex="0"]', drawerEl)
        .filter((el) => el.getClientRects().length > 0);
      if (focusables.length) {
        const first = focusables[0];
        const last = focusables[focusables.length - 1];
        const active = document.activeElement;
        if (e.shiftKey && (active === first || !drawerEl.contains(active))) {
          e.preventDefault(); last.focus();
        } else if (!e.shiftKey && active === last) {
          e.preventDefault(); first.focus();
        }
      }
    }
    const t = e.target;
    if (t && t.getAttribute && t.getAttribute('role') === 'tab') {
      if (['ArrowLeft', 'ArrowRight', 'Home', 'End'].indexOf(e.key) >= 0) {
        e.preventDefault();
        const idx = TABS.findIndex((x) => x.id === activeTab());
        let next = idx;
        if (e.key === 'ArrowLeft') next = (idx - 1 + TABS.length) % TABS.length;
        if (e.key === 'ArrowRight') next = (idx + 1) % TABS.length;
        if (e.key === 'Home') next = 0;
        if (e.key === 'End') next = TABS.length - 1;
        switchTab(TABS[next].id);
      }
    }
  });

  document.addEventListener('visibilitychange', () => {
    if (document.hidden) return;
    pollStates();
    pollCountdowns();
    syncServerClock({ silent: true }).then(() => updateRelTimes());
  });

  window.addEventListener('resize', () => {
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(() => {
      syncDrawerModality();
      renderTopbar();
    }, 120);
  });
  window.addEventListener('smartplug:poll-changed', setupPollTimer);

  ['discoverDialog', 'settingsDialog', 'historyDialog'].forEach((id) => {
    const dlg = document.getElementById(id);
    if (!dlg) return;
    dlg.addEventListener('click', (e) => { if (e.target === dlg) dlg.close(); });
  });

  const drawerEl = $('#drawer');
  if (drawerEl) {
    drawerEl.addEventListener('toggle', (e) => {
      const det = e.target;
      if (det && det.matches && det.matches('details.group')) {
        const i = Number(det.dataset.group);
        if (i >= 0 && i < 3) state.drawer.openGroups[i] = det.open;
      }
    }, true);
  }
}

/* ---------- 定时器 ---------- */
let pollTimer = null;
function setupPollTimer() {
  if (pollTimer) { clearInterval(pollTimer); pollTimer = null; }
  const sec = state.pollSeconds;
  if (sec > 0) pollTimer = setInterval(() => { pollStates(); }, sec * 1000);
}

let lastZeroPoll = 0;
let lastPeriodicRender = Date.now();

function hasFormFocus() {
  const ae = document.activeElement;
  if (!ae) return false;
  return ae.tagName === 'INPUT' || ae.tagName === 'SELECT' || ae.tagName === 'TEXTAREA' || ae.isContentEditable;
}

function tickUi() {
  const nowLocal = Date.now();
  const anyZero = devices.some((d) => isActiveCountdown(d.countdown) && countdownRemaining(d.countdown, nowLocal) <= 0);
  $$('[data-cd-clock]').forEach((el) => {
    const d = deviceById(el.dataset.cdClock);
    const cd = d && d.countdown;
    if (!cd || !isActiveCountdown(cd)) return;
    const rem = countdownRemaining(cd, nowLocal);
    el.textContent = formatRemaining(rem);
    const bars = $$('[data-cd-bar="' + String(d.id).replace(/"/g, '\\"') + '"]');
    bars.forEach((b) => {
      const dur = Number(cd.duration_seconds) || 0;
      const pct = dur ? Math.min(100, Math.max(0, (1 - rem / dur) * 100)) : 0;
      b.style.width = pct.toFixed(1) + '%';
    });
    const calib = $$('[data-cd-calib="' + String(d.id).replace(/"/g, '\\"') + '"]');
    calib.forEach((c) => {
      c.textContent = '对时：' + (cd._syncedAt ? formatClock(cd._syncedAt) : '—') + '（每 30 秒自动校准）';
    });
  });
  updateRelTimes();
  if (anyZero && nowLocal - lastZeroPoll > 3000) {
    lastZeroPoll = nowLocal;
    pollCountdowns();
  }
  if (nowLocal - lastPeriodicRender >= 60000) {
    lastPeriodicRender = nowLocal;
    if (state.view === 'board') {
      if (!boardHasFocus()) renderBoardViews();
    } else if (!gridHasFocus() && !hasFormFocus()) {
      rerender({ focusKey: captureFocus() });
    }
  }
}

function init() {
  initViews();
  state.pollSeconds = loadPollSetting();
  bindEvents();
  window.addEventListener('error', (e) => {
    const msg = '页面脚本出错：' + ((e && e.message) || '未知错误');
    try { toast(msg, 'error', 8000); announce(msg); } catch (err) { /* ignore */ }
  });
  window.addEventListener('unhandledrejection', (e) => {
    const reason = e && e.reason;
    const msg = '操作未完成：' + ((reason && (reason.text || reason.message)) || String(reason || '未知错误'));
    try { toast(msg, 'error', 8000); announce(msg); } catch (err) { /* ignore */ }
  });
  loadHealth();
  loadCapabilities();
  loadDevices().then(() => {
    syncServerClock({ silent: true }).then(() => updateRelTimes());
    startTimers();
  });
}

function startTimers() {
  setupPollTimer();
  setInterval(() => { pollCountdowns(); }, 30000);
  setInterval(() => {
    syncServerClock({ silent: true });
  }, 30000);
  setInterval(tickUi, 500);
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', init);
} else {
  init();
}
