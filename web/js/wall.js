/* 卡片墙：每台设备一张卡（状态、快捷开关、卡内 24 小时小时间轴、错误与回读）。 */
import { state, devices, isActiveCountdown, countdownRemaining, countdownRemaining as cdRemain, statusOf, STATUS_TEXT } from './state.js';
import { $, esc, icon, formatClock, formatRemaining } from './util.js';
import { errorShort } from './errors.js';
import { scheduleFor, cardTimelineHtml, serverNow, TIMELINE_WINDOW_MS } from './timeline.js';

function statusKey(d) {
  if (!d.enabled) return 'disabled';
  return (d.power === 'on' || d.power === 'off') ? d.power : 'unknown';
}

function rockerHtml(d) {
  if (!d.enabled) {
    return '<button class="rocker is-locked" type="button" disabled aria-label="' + esc(d.name) + '：设备已禁用，无法切换电源"><span class="rocker__track"></span><span class="rocker__knob">×</span></button>';
  }
  if (d.busy) {
    const pressed = d.power === 'on' || d.power === 'off' ? ' aria-pressed="' + (d.power === 'on') + '"' : '';
    return '<button class="rocker" type="button" disabled' + pressed + ' aria-label="' + esc(d.name) + '：正在' + esc(d.busyPhase || '处理') + '"><span class="rocker__track"></span><span class="rocker__knob">' + (d.power === 'on' ? '开' : d.power === 'off' ? '关' : '?') + '</span></button>';
  }
  if (d.power === 'unknown') {
    return '<button class="rocker is-unknown" type="button" data-action="card-power" data-device="' + esc(d.id) + '" data-focus="rocker-' + esc(d.id) + '" aria-label="' + esc(d.name) + '：电源状态未知，点击尝试开启并回读"><span class="rocker__track"></span><span class="rocker__knob">?</span></button>';
  }
  const on = d.power === 'on';
  return '<button class="rocker" type="button" data-action="card-power" data-device="' + esc(d.id) + '" data-focus="rocker-' + esc(d.id) + '" aria-pressed="' + on + '" aria-label="' + esc(d.name) + '：电源当前' + (on ? '已开启' : '已关闭') + '，点击' + (on ? '关闭' : '开启') + '并回读"><span class="rocker__track"></span><span class="rocker__knob">' + (on ? '开' : '关') + '</span></button>';
}

function chipsHtml(d) {
  const chips = [];
  if (d.busy) {
    chips.push('<span class="chip chip--busy"><span class="spinner" aria-hidden="true"></span>' + esc(d.busyPhase || '处理') + '…</span>');
  }
  if (d.enabled && d.online === false) {
    chips.push('<span class="chip chip--warn">离线</span>');
  }
  if (d.countdown && isActiveCountdown(d.countdown)) {
    chips.push('<span class="chip chip--cd">' + icon('clock') + '服务端倒计时 <span data-cd-clock="' + esc(d.id) + '">' + formatRemaining(countdownRemaining(d.countdown)) + '</span></span>');
  }
  const attrs = d.attrs;
  if (attrs.cycle_timer && attrs.cycle_timer.enabled) chips.push('<span class="chip">循环定时 已开启</span>');
  if (attrs.local_timer && Array.isArray(attrs.local_timer.groups)) {
    const lt = attrs.local_timer;
    const n = lt.groups.filter((g) => g.enabled).length;
    if (n > 0) chips.push('<span class="chip">本地定时 ' + n + ' 组</span>');
  }
  if (Number(attrs.double_click_countdown) > 0) {
    chips.push('<span class="chip">设备本地倒计时 ' + esc(attrs.double_click_countdown) + ' 分</span>');
  }
  return chips.join('');
}

function cardErrorHtml(d) {
  const fail = d.lastFailure || (d.readError ? { title: '状态回读失败', err: d.readError } : null);
  if (!fail) return '';
  const canRetryCommand = !!(d.lastFailure && typeof d.lastFailure.retry === 'function');
  return '<div class="card__err">' +
    '<div class="card__errtext">' +
      '<strong>' + esc(fail.title) + '</strong>' +
      '<span>' + esc(errorShort(fail.err)) + '</span>' +
    '</div>' +
    '<div class="card__erractions">' +
      (canRetryCommand
        ? '<button type="button" data-action="retry" data-device="' + esc(d.id) + '" data-focus="card-retry-' + esc(d.id) + '" aria-label="重试 ' + esc(d.name) + ' 的上一次操作"' + (d.busy ? ' disabled' : '') + '>重试</button>'
        : '<button type="button" data-action="read-state" data-device="' + esc(d.id) + '" data-focus="card-retry-' + esc(d.id) + '" aria-label="重试回读 ' + esc(d.name) + ' 的状态"' + (d.busy ? ' disabled' : '') + '>重试回读</button>') +
      '<button type="button" data-action="open-device" data-device="' + esc(d.id) + '" data-tab="control" data-focus="card-error-' + esc(d.id) + '" aria-label="查看 ' + esc(d.name) + ' 的失败原因">原因</button>' +
    '</div>' +
    '</div>';
}

function cardHtml(d, active, sched, now) {
  const s = statusKey(d);
  const readText = d.busy ? '正在' + (d.busyPhase || '处理') + '…' : d.readError ? '回读失败' : d.lastVerified ? '回读 ' + formatClock(d.lastVerified) : '尚未回读';
  return '<article class="card' + (active ? ' is-active' : '') + (d.busy ? ' is-busy' : '') + (d.flashUntil > Date.now() ? ' is-flash' : '') +
    '" data-device-id="' + esc(d.id) + '" data-state="' + s + '" aria-busy="' + (d.busy ? 'true' : 'false') + '" aria-label="' + esc(d.name + '，' + STATUS_TEXT[s]) + '">' +
    '<div class="card__top">' +
      '<div class="card__ident">' +
        (active ? '<span class="card__flag">正在查看</span>' : '') +
        '<span class="card__id">' + esc(d.id) + '</span>' +
      '</div>' +
      '<span class="status status--' + s + '">' + STATUS_TEXT[s] + '</span>' +
    '</div>' +
    '<h3 class="card__name" title="' + esc(d.name) + '">' + esc(d.name) + '</h3>' +
    '<p class="card__meta"><span class="mono">' + esc(d.ip || '自动发现') + '</span>' +
      (d.model ? '<span class="sep">·</span><span class="mono">' + esc(d.model) + '</span>' : '') +
      (d.enabled ? '' : '<span class="sep">·</span><span>enabled: false</span>') + '</p>' +
    '<p class="card__cred">' + icon('lock') + '<span class="mono">' + esc(d.token_masked || (d.has_token ? '—' : '未配置')) + '</span><span>凭证已脱敏</span></p>' +
    '<div class="card__chips">' + chipsHtml(d) + '</div>' +
    cardErrorHtml(d) +
    cardTimelineHtml(d, sched[d.id] || [], now, now + TIMELINE_WINDOW_MS) +
    '<div class="card__foot">' +
      rockerHtml(d) +
      '<span class="card__read">' + esc(readText) + '</span>' +
      '<button class="card__open" type="button" data-action="open-device" data-device="' + esc(d.id) + '" data-focus="detail-' + esc(d.id) + '" aria-label="查看 ' + esc(d.name) + ' 详情">查看详情' + icon('right') + '</button>' +
    '</div>' +
    '</article>';
}

function skeletonsHtml(n) {
  let out = '';
  for (let i = 0; i < n; i++) {
    out += '<div class="card card--skeleton" aria-hidden="true">' +
      '<div class="sk sk--line sk--short"></div>' +
      '<div class="sk sk--title"></div>' +
      '<div class="sk sk--line"></div>' +
      '<div class="sk sk--block"></div>' +
      '<div class="sk sk--line sk--short"></div>' +
      '</div>';
  }
  return out;
}

export function renderWall() {
  const grid = $('#deviceGrid');
  if (!grid) return;
  if (state.devicesError) {
    grid.setAttribute('aria-busy', 'false');
    grid.innerHTML = '<div class="list-error" role="alert">' +
      '<strong>设备清单读取失败</strong>' +
      '<p>' + esc(state.devicesError.text || state.devicesError.message || '请稍后重试') + '</p>' +
      '<button class="btn btn--small" type="button" data-action="reload-devices" data-focus="reload-devices">重新读取</button>' +
      '</div>';
    return;
  }
  if (state.devicesLoading && !devices.length) {
    grid.setAttribute('aria-busy', 'true');
    grid.innerHTML = skeletonsHtml(3);
    return;
  }
  if (!devices.length) {
    grid.setAttribute('aria-busy', 'false');
    grid.innerHTML = '<div class="list-error list-error--empty">' +
      '<strong>还没有设备</strong>' +
      '<p>在 <code>devices.json</code> 的 <code>devices</code> 里添加插座，保存后重启服务，再点「重新读取」。</p>' +
      '<button class="btn btn--small" type="button" data-action="reload-devices" data-focus="reload-devices">重新读取</button>' +
      '</div>';
    return;
  }
  grid.setAttribute('aria-busy', devices.some((d) => d.busy) ? 'true' : 'false');
  const active = state.drawer.open && state.drawer.mode === 'device' && state.drawer.deviceId;
  const now = serverNow();
  const sched = scheduleFor(now, now + TIMELINE_WINDOW_MS);
  state.timeline.renderedAt = Date.now();
  grid.innerHTML = devices.map((d) => cardHtml(d, d.id === active, sched, now)).join('');
}
