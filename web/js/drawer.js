/* 详情抽屉：头部电源条、四个分区（控制 / 定时 / 属性 / 记录）。渲染函数只生成 HTML。 */
import {
  state, devices, deviceById, currentDevice, draft, resetDrafts, statusOf, STATUS_TEXT,
  isActiveCountdown, countdownRemaining, attrOf, propKnown, MAX_HISTORY_ITEMS
} from './state.js';
import { esc, icon, formatClock, formatDuration, formatRemaining, formatFullStamp, pad2 } from './util.js';
import { describeError, errorShort, errorEnvelopeJson, ERROR_DEFS } from './errors.js';
import { statusPill, powerTrace } from './components.js';
import { timersPanelInner, syncTimersUI } from './timers.js';
import { propsPanelHtml, draftOutText } from './propsPanel.js';
import {
  historyItems, historyCount, newestFirst, ACTION_LABELS, historyDetailText, formatHistoryTime
} from './history.js';
import { $, $$ } from './util.js';

export const TABS = [
  { id: 'control', label: '控制' },
  { id: 'timers', label: '定时' },
  { id: 'props', label: '属性' },
  { id: 'history', label: '记录' }
];

export function activeTab() {
  return TABS.some((t) => t.id === state.drawer.tab) ? state.drawer.tab : 'control';
}

function tabCount(t, d) {
  if (t.id === 'control') return '';
  if (t.id === 'timers') return '3';
  if (t.id === 'props') return String(state.properties.length || '—');
  if (t.id === 'history') return String(historyCount(d ? d.id : null));
  return '';
}

function bannerHtml(d) {
  const parts = [];
  if (d.lastFailure) {
    const f = d.lastFailure, raw = f.err, e = describeError(raw);
    const json = errorEnvelopeJson(raw);
    parts.push('<div class="alert" role="alert">' +
      '<span class="alert__icon" aria-hidden="true">!</span>' +
      '<div class="alert__main">' +
        '<p class="alert__title">' + esc(f.title) + '</p>' +
        '<p class="alert__msg">' + esc(e.text) + '</p>' +
        (e.message && e.message !== e.text ? '<p class="alert__sub">服务端消息：' + esc(e.message) + '</p>' : '') +
        '<div class="alert__tags">' +
          '<span class="tag tag--code">' + esc(e.code) + '</span>' +
          '<span class="tag ' + (e.retryable ? 'tag--retry' : 'tag--stop') + '">' + (e.retryable ? '可以重试' : '不可重试') + '</span>' +
          (e.request_id ? '<span class="tag">' + esc(e.request_id) + '</span>' : '<span class="tag">未发送请求</span>') +
        '</div>' +
        '<details><summary>错误结构（code / message / device_id / retryable / detail / request_id）</summary><pre>' + esc(json) + '</pre></details>' +
        '<div class="alert__actions">' +
          (e.retryable && typeof f.retry === 'function' ? '<button class="btn btn--small btn--primary" type="button" data-action="retry" data-focus="alert-retry">' + icon('refresh') + '重试</button>' : '') +
          '<button class="btn btn--small btn--ghost" type="button" data-action="dismiss-error" data-focus="alert-dismiss">关闭提示</button>' +
        '</div>' +
      '</div>' +
      '</div>');
  }
  if (d.readError) {
    const e = describeError(d.readError);
    parts.push('<div class="notice" role="status">' +
      '<span class="notice__main"><strong>最近一次状态回读失败 · ' + esc(e.code) + '</strong><p>' + esc(e.text) + '</p></span>' +
      '<button class="btn btn--small btn--ghost" type="button" data-action="read-state" data-device="' + esc(d.id) + '" data-focus="read-state-retry"' + (d.busy ? ' disabled' : '') + '>' + icon('refresh') + '重新回读</button>' +
      '</div>');
  }
  if (d.propsError && !(d.readError && d.readError.code === d.propsError.code)) {
    const e = describeError(d.propsError);
    parts.push('<div class="notice" role="status">' +
      '<span class="notice__main"><strong>属性回读失败 · ' + esc(e.code) + '</strong><p>' + esc(e.text) + '</p></span>' +
      '<button class="btn btn--small btn--ghost" type="button" data-action="refresh-props" data-focus="props-error-retry"' + (d.propsLoading ? ' disabled' : '') + '>' + icon('refresh') + '重新读取属性</button>' +
      '</div>');
  }
  if (d.countdownError && !(d.readError && d.readError.code === d.countdownError.code)) {
    const e = describeError(d.countdownError);
    parts.push('<div class="notice" role="status">' +
      '<span class="notice__main"><strong>倒计时状态读取失败 · ' + esc(e.code) + '</strong><p>' + esc(e.text) + '</p></span>' +
      '<button class="btn btn--small btn--ghost" type="button" data-action="read-countdown" data-device="' + esc(d.id) + '" data-focus="countdown-error-retry"' + (d.countdownLoading ? ' disabled' : '') + '>重试</button>' +
      '</div>');
  }
  return parts.join('');
}

function powerbarHtml(d) {
  const locked = !d.enabled || d.busy;
  const disOn = locked || d.power === 'on';
  const disOff = locked || d.power === 'off';
  const reason = !d.enabled ? '设备已禁用，无法控制' : (d.busy ? '正在处理上一步操作' : '');
  const title = (disabled, why) => disabled ? esc(reason || why) : '';
  return '<section class="powerbar" aria-label="电源控制">' +
    '<div class="powerbar__state">' +
      '<span class="powerbar__label">当前状态</span>' +
      statusPill(d, 'status--big') +
      '<span class="powerbar__trace' + (d.busy ? ' is-busy' : '') + '">' + esc(powerTrace(d)) + '</span>' +
    '</div>' +
    '<div class="powerbar__actions">' +
      '<button class="btn" type="button" data-action="power" data-cmd="on" data-focus="power-on" aria-label="开启电源"' + (disOn ? ' disabled' : '') + ' title="' + title(disOn, d.power === 'on' ? '当前已是开启状态' : '开启并回读') + '">开启</button>' +
      '<button class="btn" type="button" data-action="power" data-cmd="off" data-focus="power-off" aria-label="关闭电源"' + (disOff ? ' disabled' : '') + ' title="' + title(disOff, d.power === 'off' ? '当前已是关闭状态' : '关闭并回读') + '">关闭</button>' +
      '<button class="btn" type="button" data-action="power" data-cmd="toggle" data-focus="power-toggle" aria-label="翻转电源"' + (locked ? ' disabled' : '') + ' title="' + title(locked, '翻转并回读') + '">翻转</button>' +
      '<button class="iconbtn" type="button" data-action="read-state" data-device="' + esc(d.id) + '" data-focus="read-state" aria-label="回读设备状态" title="' + title(locked, '回读设备状态') + '"' + (locked ? ' disabled' : '') + '>' + icon('refresh') + '</button>' +
    '</div>' +
    (d.enabled ? '' : '<p class="powerbar__note">已禁用：devices.json 中 enabled=false。所有控制都会被拒绝（DEVICE_DISABLED，不可重试）。</p>') +
    '</section>';
}

function drawerTabsHtml(d) {
  const tab = activeTab();
  return '<div class="tabs" role="tablist" aria-label="设备详情分区">' +
    TABS.map((t) => '<button type="button" role="tab" id="tab-' + t.id + '" aria-controls="panel-' + t.id + '" aria-selected="' + (t.id === tab) + '" tabindex="' + (t.id === tab ? '0' : '-1') + '" data-action="switch-tab" data-tab="' + t.id + '" data-focus="tab-' + t.id + '">' + t.label +
      (tabCount(t, d) ? ' <span class="tab__count">' + esc(tabCount(t, d)) + '</span>' : '') + '</button>').join('') +
    '</div>';
}

function countdownErrorLine(task) {
  const le = task && task.last_error;
  if (!le) return '';
  const code = typeof le === 'string' ? le : (le.code || 'UNKNOWN');
  const meta = ERROR_DEFS[code];
  return meta ? meta.text : String(code);
}

function serverStamp(v) {
  if (!v) return '';
  const ms = typeof v === 'number' ? (v < 1e12 ? v * 1000 : v) : Date.parse(v);
  return isNaN(ms) ? String(v) : formatClock(ms);
}

function controlPanelInner(d) {
  const cd = d.countdown;
  let cdHtml = '';
  if (cd) {
    if (isActiveCountdown(cd)) {
      const rem = countdownRemaining(cd);
      const dur = Number(cd.duration_seconds) || 0;
      const pct = dur ? Math.min(100, Math.max(0, (1 - rem / dur) * 100)) : 0;
      cdHtml = '<div class="cd cd--live">' +
        '<div class="cd__clock" data-cd-clock="' + esc(d.id) + '" aria-label="剩余时间">' + formatRemaining(rem) + '</div>' +
        '<div class="cd__info">' +
          '<div class="cd__title">' + (cd.status === 'firing' ? '正在到点关闭…（结果以回读为准）' : (cd.status === 'retrying' ? '到点关闭失败，服务正在重试' : '进行中 · 到 ' + esc(formatClock(cd._endsAt)) + ' 关闭')) + '</div>' +
          '<div class="cd__meta">任务 <span class="mono">' + esc(cd.id) + '</span> · 已持久化到 countdowns.json，关浏览器或重启服务后仍会到点触发</div>' +
          (cd.last_error ? '<div class="cd__meta">上次失败：' + esc(countdownErrorLine(cd)) + '</div>' : '') +
          '<div class="cd__meta" data-cd-calib="' + esc(d.id) + '">对时：' + (cd._syncedAt ? formatClock(cd._syncedAt) : '—') + '（每 30 秒自动校准）</div>' +
          '<div class="cd__bar" aria-hidden="true"><span data-cd-bar="' + esc(d.id) + '" style="width:' + pct.toFixed(1) + '%"></span></div>' +
        '</div>' +
        '<button class="btn btn--small" type="button" data-action="countdown-calibrate" data-focus="cd-calibrate" aria-label="立即向服务端对时"' + (d.busy ? ' disabled' : '') + '>立即对时</button>' +
        '<button class="btn btn--small btn--danger" type="button" data-action="countdown-cancel" data-focus="cd-cancel" aria-label="取消服务端倒计时"' + (d.busy ? ' disabled' : '') + '>取消</button>' +
        '</div>';
    } else {
      const meta = {
        fired: { cls: 'cd--done', title: '上次倒计时 · 已到点关闭', tag: '成功' },
        completed: { cls: 'cd--done', title: '上次倒计时 · 已到点关闭', tag: '成功' },
        cancelled: { cls: '', title: '上次倒计时', tag: '已取消' },
        failed: { cls: 'cd--failed', title: '上次倒计时 · 到点关闭失败', tag: '失败' }
      }[cd.status] || { cls: '', title: '上次倒计时 · ' + cd.status, tag: String(cd.status || '未知') };
      const when = cd.finished_at || cd.cancelled_at;
      cdHtml = '<div class="cd ' + meta.cls + '">' +
        '<div class="cd__info">' +
          '<div class="cd__title">' + esc(meta.title) + ' <span class="badge">' + esc(meta.tag) + '</span></div>' +
          '<div class="cd__meta">' + (cd.duration_seconds ? '时长 ' + esc(formatDuration(cd.duration_seconds)) + ' · ' : '') +
            (when ? '时间 ' + esc(serverStamp(when)) + ' · ' : '') + '任务 <span class="mono">' + esc(cd.id) + '</span></div>' +
          (cd.last_error ? '<div class="cd__meta">' + esc(countdownErrorLine(cd)) + '</div>' : '') +
          (cd.status === 'completed' ? '<div class="cd__meta">到点后由服务端下发关闭并回读；设备状态以回读为准。</div>' : '') +
          (cd.status === 'fired' ? '<div class="cd__meta">到点后由服务端下发关闭并回读；设备状态以回读为准。</div>' : '') +
        '</div>' +
        '</div>';
    }
  } else if (d.countdownError) {
    const e = describeError(d.countdownError);
    cdHtml = '<p class="cd__empty">倒计时状态还没读到（' + esc(e.code) + '）：' + esc(e.text) + '。用上面的「重试」重新读取。</p>';
  } else if (d.countdownLoading) {
    cdHtml = '<p class="cd__empty">正在读取倒计时状态…</p>';
  } else {
    cdHtml = '<p class="cd__empty">当前没有服务端倒计时。选一个快捷时长，或填自定义时长。</p>';
  }

  const active = cd && isActiveCountdown(cd);
  const unit = state.cdUnit === 'sec' ? 'sec' : 'min';
  const unitMax = unit === 'sec' ? 86400 : 1440;

  const refreshNotice = d.lastRefresh
    ? '<p class="notice' + (d.lastRefresh.changed ? ' notice--warn' : '') + '"><span class="notice__main"><strong>' +
      (d.lastRefresh.error ? '刷新 IP 失败' : (d.lastRefresh.changed ? 'IP 已变化' : 'IP 未变化')) + '</strong><p>' +
      esc(d.lastRefresh.text || '') + '</p></span>' +
      '<button class="btn btn--small btn--ghost" type="button" data-action="dismiss-refresh" data-focus="dismiss-refresh">知道了</button></p>'
    : '';

  return '' +
    '<section class="block" aria-labelledby="cdTitle">' +
      '<div class="block__head">' +
        '<div><p class="eyebrow">SERVICE-SIDE · 服务端</p><h3 id="cdTitle">服务端倒计时 <span class="badge badge--accent">稍后关闭</span></h3></div>' +
        '<span class="badge">countdowns.json</span>' +
      '</div>' +
      '<p class="lead">由服务端计时并落盘。关掉浏览器或重启服务，到点仍会关闭设备；剩余时间以服务端为准，每 30 秒对时一次。同一台设备只保留一个活动倒计时，再次创建会覆盖旧的。</p>' +
      (d.enabled ? '' : '<p class="hint">设备已禁用：创建倒计时也会被服务端拒绝（DEVICE_DISABLED，不可重试）。</p>') +
      cdHtml +
      '<div class="quick">' +
        '<span class="quick__label">快捷时长' + (active ? '（点一下会覆盖当前倒计时）' : '') + '</span>' +
        '<div class="quick__row">' +
          '<button class="btn btn--small" type="button" data-action="countdown-quick" data-seconds="300" data-focus="cd-quick-300"' + (d.enabled && !d.busy ? '' : ' disabled') + '>5 分钟</button>' +
          '<button class="btn btn--small" type="button" data-action="countdown-quick" data-seconds="600" data-focus="cd-quick-600"' + (d.enabled && !d.busy ? '' : ' disabled') + '>10 分钟</button>' +
          '<button class="btn btn--small" type="button" data-action="countdown-quick" data-seconds="1800" data-focus="cd-quick-1800"' + (d.enabled && !d.busy ? '' : ' disabled') + '>30 分钟</button>' +
          '<button class="btn btn--small" type="button" data-action="countdown-quick" data-seconds="3600" data-focus="cd-quick-3600"' + (d.enabled && !d.busy ? '' : ' disabled') + '>1 小时</button>' +
          '<button class="btn btn--small" type="button" data-action="countdown-quick" data-seconds="7200" data-focus="cd-quick-7200"' + (d.enabled && !d.busy ? '' : ' disabled') + '>2 小时</button>' +
        '</div>' +
      '</div>' +
      '<div class="cd-form">' +
        '<label class="field" for="cdCustom">自定义时长（1–' + unitMax + '）' +
          '<input id="cdCustom" type="number" aria-label="自定义倒计时时长" min="1" max="' + unitMax + '" step="1" inputmode="numeric" value="' + esc(state.cdCustom == null ? '10' : state.cdCustom) + '" data-focus="cd-custom">' +
        '</label>' +
        '<label class="field" for="cdUnit" style="flex:0 0 96px">单位' +
          '<select id="cdUnit" aria-label="倒计时时长单位" data-focus="cd-unit">' +
            '<option value="min"' + (unit === 'min' ? ' selected' : '') + '>分钟</option>' +
            '<option value="sec"' + (unit === 'sec' ? ' selected' : '') + '>秒</option>' +
          '</select>' +
        '</label>' +
        '<button class="btn btn--primary btn--small" type="button" data-action="countdown-custom" data-focus="cd-create"' + (d.enabled && !d.busy ? '' : ' disabled') + '>' + (active ? '重新开始（覆盖）' : '开始倒计时') + '</button>' +
      '</div>' +
      '<p class="hint">真实接口的时长范围是 1–86400 秒（1 分钟到 24 小时）；界面可以按分钟或秒输入，提交前统一换算成秒。</p>' +
    '</section>' +
    '<section class="block" aria-labelledby="deviceFileTitle">' +
      '<div class="block__head"><h3 id="deviceFileTitle">设备档案</h3><span class="badge">来自 devices.json</span></div>' +
      refreshNotice +
      '<dl class="kv">' +
        '<div><dt>设备 ID</dt><dd><span class="mono">' + esc(d.id) + '</span></dd></div>' +
        (d.did !== undefined && d.did !== null ? '<div><dt>设备 DID</dt><dd><span class="mono">' + esc(d.did) + '</span></dd></div>' : '') +
        '<div><dt>型号</dt><dd class="mono">' + esc(d.model || '—') + '</dd></div>' +
        '<div><dt>IP 地址</dt><dd><span class="mono">' + esc(d.ip || '自动发现') + '</span><button class="btn btn--ghost btn--small" type="button" data-action="refresh-ip" data-device="' + esc(d.id) + '" data-focus="refresh-ip"' + (d.busy ? ' disabled' : '') + '>刷新 IP</button></dd></div>' +
        '<div><dt>凭证</dt><dd>' + icon('lock') + '<span class="mono">' + esc(d.token_masked || (d.has_token ? '—' : '未配置')) + '</span><span class="tag tag--lock">已脱敏</span></dd></div>' +
        '<div><dt>配置</dt><dd><span class="mono">' + (d.enabled ? 'enabled: true' : 'enabled: false') + '</span><span class="sep">·</span><span>来源 devices.json</span></dd></div>' +
        '<div><dt>最近回读</dt><dd>' + (d.lastVerified ? esc(formatClock(d.lastVerified)) + ' · 以设备实时读取为准' : '尚未成功回读') + '</dd></div>' +
        '<div><dt>属性读取</dt><dd>' + (d.propsCheckedAt ? esc(formatClock(d.propsCheckedAt)) + ' · ' + (d.propsError ? '有失败' : '成功') : '尚未读取') + '</dd></div>' +
      '</dl>' +
      '<p class="hint">开 / 关 / 翻转都会先下发、再立即回读设备确认；任何失败都会在抽屉顶部显示原因、错误码与能否重试。设备清单来自配置文件，不在界面里硬编码。</p>' +
    '</section>';
}

function historyItemHtml(h) {
  const dev = deviceById(h.device_id);
  const name = dev ? dev.name : (h.device_name || h.device_id || '—');
  const detail = historyDetailText(h);
  const failed = h.result !== 'ok';
  const meta = failed
    ? (h.error_code ? '<span class="tag tag--code">' + esc(h.error_code) + '</span>' : '') +
      '<span>' + esc((ERROR_DEFS[h.error_code] && ERROR_DEFS[h.error_code].text) || '操作失败') + '</span>'
    : (h.request_id ? '<span class="mono">' + esc(h.request_id) + '</span>' : '');
  return '<li class="hist__item' + (failed ? ' hist__item--fail' : '') + '">' +
    '<div class="hist__time">' + esc(formatHistoryTime(h.ts)) + '</div>' +
    '<div class="hist__main">' +
      '<div class="hist__title">' + esc(name) + ' <span class="hist__action">' + esc(ACTION_LABELS[h.action] || h.action) + '</span>' +
        (!failed && detail ? ' <span class="hist__detail">· ' + esc(detail) + '</span>' : '') + '</div>' +
      '<div class="hist__meta">' + meta + '</div>' +
    '</div>' +
    '<span class="hist__result ' + (failed ? 'is-fail' : 'is-ok') + '">' + (failed ? '失败' : '成功') + '</span>' +
    '</li>';
}

export function historyPanelHtml(d, allMode) {
  const scopeAll = allMode ? true : state.drawer.histScope === 'all';
  const all = historyItems();
  const items = allMode ? all : all.filter((h) => scopeAll || (d && h.device_id === d.id));
  const deviceCount = d ? historyCount(d.id) : all.length;
  const clearArmed = state.drawer.confirm === 'history-clear';
  const clearBtn = '<button class="btn btn--small btn--ghost" type="button" data-action="ask-clear" data-focus="hist-clear">' + icon('trash') + '清空本机历史</button>';
  const bar = allMode
    ? '<div class="panel__bar"><p class="lead" style="flex:1 1 240px">只存在这台浏览器里，成功与失败都记。最多 ' + MAX_HISTORY_ITEMS + ' 条，超出后自动淘汰最旧的一条；清空不可恢复。</p>' + clearBtn + '</div>'
    : '<div class="panel__bar">' +
        '<div class="hist-scope" role="group" aria-label="历史范围">' +
          '<button type="button" data-action="hist-scope" data-scope="device" aria-pressed="' + (state.drawer.histScope !== 'all') + '" data-focus="hist-device">本设备 <span class="tab__count">' + deviceCount + '</span></button>' +
          '<button type="button" data-action="hist-scope" data-scope="all" aria-pressed="' + (state.drawer.histScope === 'all') + '" data-focus="hist-all">全部设备 <span class="tab__count">' + all.length + '</span></button>' +
        '</div>' + clearBtn +
      '</div>';
  return '' +
    bar +
    '<p class="hint">仅保存在本机浏览器（localStorage），以请求为单位记录，成功与失败都记；不记录 token。</p>' +
    (clearArmed
      ? '<div class="confirmbar" role="group" aria-label="确认清空历史"><span>清空全部 ' + all.length + ' 条本机记录？不可恢复。</span>' +
        '<button class="btn btn--primary btn--small" type="button" data-action="confirm-clear" data-focus="hist-clear-confirm">清空记录</button>' +
        '<button class="btn btn--ghost btn--small" type="button" data-action="cancel-clear" data-focus="hist-clear-cancel">取消</button></div>'
      : '') +
    (items.length
      ? '<ol class="hist">' + newestFirst(items).slice(0, 200).map(historyItemHtml).join('') + '</ol>'
      : '<p class="empty">' + (allMode || scopeAll ? '本机还没有操作记录。' : '这台设备还没有操作记录。') + '<br>开关、写入属性或创建服务端倒计时后，会记录在这里。</p>') +
    '<p class="hist-foot"><span>显示 ' + items.length + ' 条</span><span>本机共 ' + all.length + ' 条（上限 ' + MAX_HISTORY_ITEMS + '）</span><span>' + (allMode || scopeAll ? '全部设备' : '只看本设备') + '</span></p>';
}

export function renderDrawer() {
  const drawerEl = $('#drawer');
  if (!drawerEl) return;
  if (!state.drawer.open) return;
  const d = currentDevice();
  if (!d) { drawerEl.innerHTML = ''; return; }
  if (!draft || draft.deviceId !== d.id) resetDrafts(d);
  const tab = activeTab();
  let inner = '';
  if (tab === 'control') inner = controlPanelInner(d);
  else if (tab === 'timers') inner = timersPanelInner(d);
  else if (tab === 'props') inner = propsPanelHtml(d);
  else inner = historyPanelHtml(d, false);
  const index = devices.findIndex((x) => x.id === d.id) + 1;
  drawerEl.innerHTML =
    '<div class="drawer__chrome">' +
      '<div class="drawer__head">' +
        '<div class="drawer__titlewrap">' +
          '<p class="drawer__kicker">设备详情 <span>' + pad2(index) + ' / ' + pad2(devices.length) + '</span></p>' +
          '<h2 id="drawerTitle" tabindex="-1">' + esc(d.name) + '</h2>' +
          '<p class="drawer__meta"><span class="mono">' + esc(d.ip || '自动发现') + '</span>' +
            (d.model ? '<span class="sep">·</span><span class="mono">' + esc(d.model) + '</span>' : '') + '</p>' +
        '</div>' +
        '<div class="drawer__nav">' +
          '<button class="iconbtn" type="button" data-action="nav-prev" data-focus="nav-prev" aria-label="查看上一台设备"' + (devices.length < 2 ? ' disabled' : '') + '>' + icon('left') + '</button>' +
          '<button class="iconbtn" type="button" data-action="nav-next" data-focus="nav-next" aria-label="查看下一台设备"' + (devices.length < 2 ? ' disabled' : '') + '>' + icon('right') + '</button>' +
          '<button class="btn btn--small" type="button" data-action="close-drawer" data-focus="close-drawer" aria-label="关闭设备详情">关闭</button>' +
        '</div>' +
      '</div>' +
      powerbarHtml(d) +
      drawerTabsHtml(d) +
    '</div>' +
    '<div class="drawer__body" id="drawerBody">' +
      bannerHtml(d) +
      '<div class="panel" role="tabpanel" id="panel-' + tab + '" aria-labelledby="tab-' + tab + '" tabindex="0">' + inner + '</div>' +
    '</div>';
}

/* 定时/属性区草稿刷新时用（由 timers.js 提供具体实现） */
export function syncDraftUI() {
  const d = currentDevice();
  if (!d || !draft) return;
  if (state.drawer.confirm === 'cycle' || state.drawer.confirm === 'local' || state.drawer.confirm === 'momentary') {
    state.drawer.confirm = null;
    $$('.confirmbar').forEach((n) => n.remove());
  }
  $$('[data-action="draft-toggle"]').forEach((btn) => {
    const on = !!getDraftPath(btn.dataset.bind);
    btn.setAttribute('aria-checked', on ? 'true' : 'false');
    const b = btn.querySelector('.switch__label b');
    if (b) b.textContent = on ? (btn.dataset.onText || '已开启') : (btn.dataset.offText || '已关闭');
  });
  syncTimersUI(d);
  draftOutText(d);
}

function getDraftPath(path) {
  return String(path).split('.').reduce((obj, k) => (obj == null ? undefined : obj[k]), draft);
}
