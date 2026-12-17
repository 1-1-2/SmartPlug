/* 视图编排：抽屉开合、模式切换、统一重渲染与焦点保持。 */
import {
  state, devices, deviceById, currentDevice, draft, setDraft, resetDrafts
} from './state.js';
import { $, $$, prefersReduced } from './util.js';
import { captureFocus, restoreFocus, announce } from './ui.js';
import { renderTopbar } from './topbar.js';
import { renderWall } from './wall.js';
import { renderDrawer, TABS, activeTab } from './drawer.js';
import { renderBoardViews } from './board.js';
import { clearMorph, captureRects, runSwitchMorph, revealIncoming, currentMorphRun } from './morph.js';
import { updateRelTimes } from './timeline.js';
import { loadDeviceProperties, loadDeviceCountdown, syncServerClock } from './actions.js';
import { renderOpenDialogs } from './dialogs.js';
import { setRerender, rerender as busRerender } from './app.js';
import { historyPanelHtml } from './drawer.js';

let drawerHideTimer = null;

export function syncDrawerModality() {
  const el = $('#drawer');
  if (!el) return;
  const narrow = window.innerWidth < 960 && state.view !== 'board';
  el.setAttribute('aria-modal', narrow ? 'true' : 'false');
  const page = $('#main'), topbar = $('.topbar'), scrim = $('#drawerScrim');
  const modal = narrow && state.drawer.open;
  if (page) page.inert = modal;
  if (topbar) topbar.inert = modal;
  if (scrim) scrim.hidden = !modal;
  document.body.classList.toggle('drawer-modal-open', modal);
}

function showDrawerShell() {
  clearTimeout(drawerHideTimer);
  const el = $('#drawer');
  if (!el) return;
  el.hidden = false;
  el.inert = false;
  document.body.classList.add('drawer-open');
  state.drawer.open = true;
  syncDrawerModality();
  void el.offsetWidth;
  el.classList.add('is-open');
}

export function openDrawer(deviceId, opts) {
  const o = opts || {};
  const d = deviceById(deviceId);
  if (!d) return;
  if (state.view === 'board') switchView('wall', { instant: true });
  const wasOpen = state.drawer.open;
  const changed = state.drawer.deviceId !== deviceId;
  if (!wasOpen) {
    state.drawer.lastFocusKey = o.returnFocusKey || captureFocus() || ('detail-' + deviceId);
    showDrawerShell();
  }
  state.drawer.mode = 'device';
  state.drawer.deviceId = deviceId;
  if (o.tab && TABS.some((t) => t.id === o.tab)) state.drawer.tab = o.tab;
  else if (!wasOpen || changed) state.drawer.tab = 'control';
  if (!wasOpen || changed) {
    state.drawer.openGroups = [true, false, false];
    state.drawer.confirm = null;
  }
  if (!draft || draft.deviceId !== d.id) resetDrafts(d);
  if (!d.propsLoaded && !d.propsLoading && !d.propsError) loadDeviceProperties(d);
  if (!d.countdownLoaded && !d.countdownLoading && !d.countdownError) loadDeviceCountdown(d);
  renderWall();
  renderDrawer();
  syncDrawerModality();
  announce('正在查看 ' + d.name);
  if (o.focusKey) restoreFocus(o.focusKey);
  else {
    const title = $('#drawerTitle');
    if (title) title.focus({ preventScroll: true });
  }
}

export function closeDrawer() {
  if (!state.drawer.open) return;
  const key = state.drawer.lastFocusKey;
  state.drawer.open = false;
  state.drawer.mode = 'device';
  state.drawer.deviceId = null;
  state.drawer.confirm = null;
  const el = $('#drawer');
  if (el) {
    el.classList.remove('is-open');
    el.inert = true;
  }
  document.body.classList.remove('drawer-open', 'drawer-modal-open');
  const page = $('#main'), topbar = $('.topbar'), scrim = $('#drawerScrim');
  if (page) page.inert = false;
  if (topbar) topbar.inert = false;
  if (scrim) scrim.hidden = true;
  setDraft(null);
  renderWall();
  drawerHideTimer = setTimeout(() => {
    if (!state.drawer.open && el) { el.hidden = true; el.innerHTML = ''; }
  }, prefersReduced() ? 0 : 360);
  if (key) restoreFocus(key);
  state.drawer.lastFocusKey = null;
  announce('已关闭设备详情');
}

export function switchTab(tab) {
  if (!state.drawer.open || state.drawer.mode !== 'device') return;
  if (!TABS.some((t) => t.id === tab) || activeTab() === tab) return;
  state.drawer.tab = tab;
  state.drawer.confirm = null;
  renderDrawer();
  const body = $('#drawerBody');
  if (body) body.scrollTop = 0;
  restoreFocus('tab-' + tab);
  const t = TABS.find((x) => x.id === tab);
  if (t) announce('已切换到' + t.label + '区');
}

export function gotoTimer(target) {
  if (!state.drawer.open || state.drawer.mode !== 'device') return;
  state.drawer.tab = 'timers';
  state.drawer.confirm = null;
  renderDrawer();
  const el = document.getElementById(target);
  const label = target === 'cycleCard' ? '循环定时' : target === 'localCard' ? '本地定时' : target === 'deviceTimerCard' ? '设备本地倒计时' : '定时';
  if (el) {
    el.scrollIntoView({ block: 'start', behavior: prefersReduced() ? 'auto' : 'smooth' });
    announce('已定位到' + label);
  }
  restoreFocus('tab-timers');
}

export function switchDevice(dir) {
  if (!state.drawer.open || state.drawer.mode !== 'device') return;
  const idx = devices.findIndex((d) => d.id === state.drawer.deviceId);
  if (idx < 0) return;
  const next = devices[(idx + dir + devices.length) % devices.length];
  openDrawer(next.id, { focusKey: dir > 0 ? 'nav-next' : 'nav-prev' });
}

export function openHistoryDialog() {
  const dlg = $('#historyDialog');
  const body = $('#historyBody');
  if (!dlg || !body) return;
  body.innerHTML = historyPanelHtml(null, true);
  if (!dlg.open) dlg.showModal();
}

export function closeHistoryDialog() {
  const dlg = $('#historyDialog');
  if (dlg && dlg.open) dlg.close();
}

/* ---------- 模式切换 ---------- */
export function switchView(view, opts) {
  const o = opts || {};
  const next = view === 'board' ? 'board' : 'wall';
  if (state.view === next && !o.force) return;
  const prev = state.view;
  const reduce = prefersReduced() || !!o.instant;
  window.scrollTo(0, 0);
  let srcRects = null;
  if (!reduce) srcRects = captureRects(prev);

  state.view = next;
  document.body.classList.toggle('view-board', next === 'board');
  const skip = $('.skip');
  if (skip) {
    skip.setAttribute('href', next === 'board' ? '#boardPage' : '#main');
    skip.textContent = next === 'board' ? '跳到时间轴看板' : '跳到设备墙';
  }
  syncDrawerModality();
  syncServerClock();
  renderTopbar();
  renderWall();
  renderBoardViews();
  updateRelTimes();

  announce(next === 'board' ? '已切到看板模式' : '已回到插座墙（卡片墙）');
  if (next === 'board') {
    const title = $('#boardTitle');
    if (title) title.focus({ preventScroll: true });
  } else if (state.drawer.open) {
    const t = $('#drawerTitle');
    if (t) t.focus({ preventScroll: true });
  } else {
    const back = $('#topbarTimeline');
    if (back) back.focus({ preventScroll: true });
  }

  clearMorph();
  if (reduce) return;
  const run = currentMorphRun();
  document.body.classList.add('morphing');
  runSwitchMorph(srcRects, next, (plates) => {
    revealIncoming(next, run);
  });
}

/* ---------- 统一重渲染（保持焦点和抽屉滚动位置） ---------- */
function rerenderImpl(opts) {
  const o = opts || {};
  if (state.drawer.open && state.drawer.mode === 'device' && !currentDevice()) {
    closeDrawer();
  }
  const key = 'focusKey' in o ? o.focusKey : captureFocus();
  const body = $('#drawerBody');
  const scrollTop = body ? body.scrollTop : null;
  renderTopbar();
  renderWall();
  if (state.view === 'board') renderBoardViews();
  if (state.drawer.open) {
    renderDrawer();
    const nextBody = $('#drawerBody');
    if (nextBody) {
      if (o.resetScroll) nextBody.scrollTop = 0;
      else if (scrollTop != null) nextBody.scrollTop = scrollTop;
    }
  }
  renderOpenDialogs();
  updateRelTimes();
  const ok = key ? restoreFocus(key) : false;
  if (!ok && o.fallback) {
    const fb = $(o.fallback);
    if (fb) fb.focus({ preventScroll: true });
  }
}

export function initViews() {
  setRerender(rerenderImpl);
}

export { busRerender };
