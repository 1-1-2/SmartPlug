/* 看板模式：全屋「下一站」、6/12/24 小时泳道时间轴、筛选与对时。 */
import { state, devices, deviceById } from './state.js';
import { $, esc, icon, pad2, hmOf, clockText, fmtAbs } from './util.js';
import {
  scheduleFor, serverNow, buildBands, bandAria, markerAria, actionWord, kindWord,
  buildMiniTicks, cardTiers, relTo, updateRelTimes, stateAtStart, BOARD_MARKER_LIMIT
} from './timeline.js';

function timelineCtx() {
  const now = serverNow();
  const hours = state.board.windowHours;
  const to = now + hours * 3600000;
  return { now, to, hours, schedule: scheduleFor(now, to) };
}

function wholeHouseNext(schedule) {
  let best = null;
  Object.keys(schedule).forEach((id) => {
    const ev = schedule[id][0];
    if (ev && (!best || ev.time < best.time)) best = ev;
  });
  return best;
}

function matchesBoardFilter(dev, evs) {
  if (state.board.filter === 'planned') return evs.length > 0;
  if (state.board.filter === 'quiet') return evs.length === 0;
  return true;
}

function buildTicks(from, to, hours) {
  const stepH = hours <= 6 ? 1 : hours <= 12 ? 2 : 3;
  const ticks = [{ t: from, pct: 0, kind: 'now', label: '现在' }];
  let t = Math.ceil(from / 3600000) * 3600000;
  while (t < to - 60000) {
    const pct = ((t - from) / (to - from)) * 100;
    const hour = new Date(t).getHours();
    if (hour % stepH === 0) {
      const isDay = hour === 0;
      const label = (pct > 3 && pct < 94) ? (isDay ? '明天 00:00' : pad2(hour) + ':00') : null;
      ticks.push({ t, pct, kind: isDay ? 'day' : 'std', label });
    }
    t += 3600000;
  }
  return ticks;
}
function boardTiers(evs, now, to) {
  const gap = 7.2;
  const lastPerTier = [];
  const byKey = {};
  let count = 0;
  evs.forEach((ev) => {
    const pct = ((ev.time - now) / (to - now)) * 100;
    let tier = -1;
    for (let i = 0; i < lastPerTier.length; i++) {
      if (pct - lastPerTier[i] >= gap) { tier = i; break; }
    }
    if (tier < 0) { tier = lastPerTier.length; lastPerTier.push(-999); }
    if (tier > 2) tier = 2;
    lastPerTier[tier] = pct;
    byKey[ev.key] = tier;
    count = Math.max(count, tier + 1);
  });
  return { byKey, count };
}

function laneNextHtml(dev, ev, ctx) {
  if (!ev) {
    return '<span class="lane__nextbtn lane__nextbtn--quiet">' + (dev.enabled ? '未来 ' + ctx.hours + ' 小时没有自动动作' : '已禁用 · 不参与排程') + '</span>';
  }
  return '<button class="lane__nextbtn" type="button" data-action="tl-marker" data-event="' + esc(ev.key) + '" data-focus="lane-next-board-' + esc(dev.id) + '" aria-expanded="' + (state.board.openEventKey === ev.key) + '">' +
    '<span class="glyph glyph--' + ev.kind + (ev.action === 'on' ? ' glyph--on' : '') + '" aria-hidden="true"></span>' +
    '<span>下一站 <strong>' + esc(fmtAbs(ev.time, ctx.now)) + ' ' + actionWord(ev.action) + '</strong></span></button>';
}

function boardEventDetailHtml(ev, dev, ctx) {
  return '<div class="tldetail" role="region" aria-label="这一刻的详情">' +
    '<div class="tldetail__head">' +
      '<span class="glyph glyph--' + ev.kind + (ev.action === 'on' ? ' glyph--on' : '') + '" aria-hidden="true"></span>' +
      '<strong class="tldetail__title">' + kindWord(ev.kind) + ' · ' + actionWord(ev.action) + '</strong>' +
      '<span class="tldetail__time">' + esc(fmtAbs(ev.time, ctx.now)) + ' · <span data-rel-time="' + ev.time + '">' + esc(relTo(ev.time, ctx.now)) + '</span></span>' +
      '<button class="iconbtn iconbtn--xs" type="button" data-action="tl-marker" data-event="' + esc(ev.key) + '" data-focus="tldetail-close-board-' + esc(dev.id) + '" aria-label="收起这一刻的详情">✕</button>' +
    '</div>' +
    '<p class="tldetail__line">' + esc(ev.detail) + ' · 来源：' + esc(ev.source) + '</p>' +
    '<p class="tldetail__note">按设备已保存的计划推演；到点是否真的生效，以那次操作之后的状态回读为准。</p>' +
    ((dev.enabled && dev.online === false) ? '<p class="tldetail__risk">设备最近一次回读失败，到点可能无法执行。</p>' : '') +
    '<button class="btn btn--small" type="button" data-action="goto-device" data-device="' + esc(dev.id) + '" data-focus="tldetail-open-board-' + esc(dev.id) + '">去这台设备的定时区</button>' +
    '</div>';
}

function laneHtml(dev, ctx, ticks) {
  const evs = ctx.schedule[dev.id] || [];
  const shownEvs = evs.slice(0, BOARD_MARKER_LIMIT);
  const tiers = boardTiers(shownEvs, ctx.now, ctx.to);
  const tierCount = shownEvs.length ? Math.max(1, tiers.count) : 0;
  const marksH = tierCount ? tierCount * 48 : 0;
  const selected = state.board.selectedDeviceId === dev.id;
  const openEv = shownEvs.find((ev) => ev.key === state.board.openEventKey) || null;

  const gridLines = ticks.filter((t) => t.pct > 0.6).map((t) =>
    '<i class="' + (t.kind === 'day' ? 'is-day' : '') + '" style="left:' + t.pct.toFixed(3) + '%"></i>').join('');

  const marks = shownEvs.map((ev) => {
    const pct = ((ev.time - ctx.now) / (ctx.to - ctx.now)) * 100;
    const tier = tiers.byKey[ev.key] || 0;
    const stem = Math.max(6, (tierCount - tier) * 48 - 42);
    const open = state.board.openEventKey === ev.key;
    return '<button class="tlmark tlmark--' + ev.kind + ' tlmark--' + ev.action + (open ? ' is-open' : '') + '" type="button"' +
      ' style="left:clamp(22px,' + pct.toFixed(3) + '%,calc(100% - 22px));top:' + (tier * 48) + 'px;--stem:' + stem + 'px"' +
      ' data-action="tl-marker" data-event="' + esc(ev.key) + '" data-focus="tlmark-board-' + esc(ev.key) + '"' +
      ' aria-expanded="' + open + '" aria-label="' + esc(markerAria(ev, dev, ctx.now)) + '">' +
      '<span class="tlmark__shape" aria-hidden="true"></span>' +
      '<span class="tlmark__text" aria-hidden="true">' + actionWord(ev.action) + '</span>' +
      '<span class="tlmark__stem" aria-hidden="true"></span>' +
      '</button>';
  }).join('');

  const bands = buildBands(dev, evs, ctx.now, ctx.to).map((b) => {
    const l = Math.max(0, Math.min(100, ((b.from - ctx.now) / (ctx.to - ctx.now)) * 100));
    const r = Math.max(0, Math.min(100, ((b.to - ctx.now) / (ctx.to - ctx.now)) * 100));
    return '<span class="tlband__seg tlband__seg--' + b.state + '" style="left:' + l.toFixed(3) + '%;width:' + Math.max(r - l, 0.4).toFixed(3) + '%"></span>';
  }).join('');

  return '<div class="lane' + (selected ? ' is-selected' : '') + '" data-device="' + esc(dev.id) + '">' +
    '<div class="lane__side">' +
      '<button class="lane__name" type="button" data-action="tl-select" data-device="' + esc(dev.id) + '" data-focus="lane-name-board-' + esc(dev.id) + '" aria-pressed="' + selected + '" title="' + esc(dev.name) + '"><span>' + esc(dev.name) + '</span></button>' +
      '<div class="lane__meta">' + statusPillLocal(dev) + (dev.enabled && dev.online === false ? '<span class="tag tag--code">离线</span>' : '') + '</div>' +
      laneNextHtml(dev, evs[0] || null, ctx) +
    '</div>' +
    '<div class="lane__track">' +
      '<div class="lane__grid" aria-hidden="true">' + gridLines + '</div>' +
      (marksH ? '<div class="lane__marks" style="height:' + marksH + 'px">' + marks + '</div>' : '') +
      '<div class="tlband" role="img" aria-label="' + esc(bandAria(dev, evs, ctx.now, ctx.hours)) + '">' + bands + '</div>' +
      (evs.length > shownEvs.length ? '<p class="lane__more">本窗口共 ' + evs.length + ' 个自动动作，只标出最早的 ' + shownEvs.length + ' 个；另有 ' + (evs.length - shownEvs.length) + ' 个未画标志。</p>' : '') +
      (openEv ? boardEventDetailHtml(openEv, dev, ctx) : '') +
    '</div>' +
    '</div>';
}

function statusPillLocal(dev) {
  const s = !dev.enabled ? 'disabled' : ((dev.power === 'on' || dev.power === 'off') ? dev.power : 'unknown');
  const text = { on: '已开启', off: '已关闭', unknown: '状态未知', disabled: '已禁用' }[s];
  return '<span class="status status--' + s + '">' + text + '</span>';
}

function timelineHtml(ctx) {
  const ticks = buildTicks(ctx.now, ctx.to, ctx.hours);
  const lanes = devices.filter((d) => matchesBoardFilter(d, ctx.schedule[d.id] || []));
  if (!devices.length) {
    return '<p class="tl__empty">还没有设备。先在 devices.json 里添加插座并重启服务。</p>';
  }
  if (!lanes.length) {
    return '<p class="tl__empty">没有符合当前筛选的设备。把筛选切回「全部设备」就能看到全部泳道。</p>';
  }
  return '<div class="tlscroll" tabindex="0" role="group" aria-label="时间轴，可横向滚动">' +
    '<div class="tl">' +
      '<div class="tl__cap"><span class="tl__caplabel">设备 / 现在</span>' +
        '<div class="tl__axis" aria-hidden="true">' + ticks.map((t) =>
          (t.kind === 'now')
            ? '<span class="tl__tick tl__tick--now" style="left:0"><span data-nowtime>现在 ' + esc(hmOf(ctx.now)) + '</span></span>'
            : (t.label ? '<span class="tl__tick tl__tick--' + t.kind + '" style="left:' + t.pct.toFixed(3) + '%">' + esc(t.label) + '</span>' : '')
        ).join('') +
        '</div>' +
      '</div>' +
      '<div class="tl__lanes">' + lanes.map((d) => laneHtml(d, ctx, ticks)).join('') + '</div>' +
    '</div>' +
    '</div>';
}

function boardControlsHtml() {
  const w = state.board.windowHours, f = state.board.filter;
  const winBtn = (v) => '<label><input type="radio" name="tlwin-board" aria-label="时间窗口 ' + v + ' 小时" data-board-win value="' + v + '"' + (w === v ? ' checked' : '') + ' data-focus="win-board-' + v + '"><span>' + v + ' 小时</span></label>';
  const filBtn = (v, text) => '<label><input type="radio" name="tlfilter-board" aria-label="筛选 ' + text + '" data-board-filter value="' + v + '"' + (f === v ? ' checked' : '') + ' data-focus="filter-board-' + v + '"><span>' + text + '</span></label>';
  return '<div class="boardctl">' +
    '<div class="boardctl__group"><span class="boardctl__label">时间窗口</span>' +
      '<div class="segment" role="radiogroup" aria-label="时间窗口">' + winBtn(6) + winBtn(12) + winBtn(24) + '</div></div>' +
    '<div class="boardctl__group"><span class="boardctl__label">筛选</span>' +
      '<div class="segment" role="radiogroup" aria-label="设备筛选">' + filBtn('all', '全部设备') + filBtn('planned', '有自动计划') + filBtn('quiet', '未来无动作') + '</div></div>' +
    '<div class="boardctl__clock">' +
      '<span>服务端时间 <b data-nowstamp>' + esc(clockText(serverNow())) + '</b></span>' +
      '<span>以服务端 now_ts 为基准 · 校准于 ' + esc(clockText(state.timeline.syncedAt)) + '</span>' +
      '<button class="btn btn--ghost btn--small" type="button" data-action="resync-clock" data-focus="resync-board">' + icon('refresh') + '按 now_ts 对时</button>' +
    '</div>' +
    '</div>';
}

function legendHtml() {
  return '<ul class="tllegend" aria-label="时间轴图例">' +
    '<li><span class="glyph glyph--timed glyph--on" aria-hidden="true"></span> 方形 = 定时（设备本地定时 / 服务端倒计时）</li>' +
    '<li><span class="glyph glyph--cycle glyph--on" aria-hidden="true"></span> 圆形 = 循环（循环定时）</li>' +
    '<li><span class="glyph glyph--timed glyph--on" aria-hidden="true"></span> 实心 = 开启 ／ <span class="glyph glyph--timed" aria-hidden="true"></span> 空心 = 关闭</li>' +
    '<li><span class="swatch swatch--on" aria-hidden="true"></span> 色带绿 = 开 <span class="swatch swatch--off" aria-hidden="true"></span> 灰 = 关 <span class="swatch swatch--unknown" aria-hidden="true"></span> 斜纹 = 状态未知</li>' +
    '</ul>';
}

function heroHtml(ctx) {
  if (state.devicesLoading && !devices.length) {
    return '<p class="eyebrow">全屋 · 未来 ' + ctx.hours + ' 小时</p>' +
      '<p class="nextcard__abs nextcard__abs--quiet">正在读取设备…</p>';
  }
  const ev = wholeHouseNext(ctx.schedule);
  if (!ev) {
    return '<p class="eyebrow">全屋 · 未来 ' + ctx.hours + ' 小时</p>' +
      '<p class="nextcard__abs nextcard__abs--quiet">接下来很安静</p>' +
      '<p class="nextcard__meta">未来 ' + ctx.hours + ' 小时内，没有任何设备本地定时、循环定时或服务端倒计时会动作。</p>';
  }
  const dev = deviceById(ev.deviceId);
  return '<p class="eyebrow">全屋 · 未来 ' + ctx.hours + ' 小时 · 只显示最近一个</p>' +
    '<p class="nextcard__abs">' +
      '<span class="glyph glyph--' + ev.kind + (ev.action === 'on' ? ' glyph--on' : '') + '" aria-hidden="true"></span>' +
      '<span>' + esc(fmtAbs(ev.time, ctx.now)) + ' ' + actionWord(ev.action) + '</span>' +
    '</p>' +
    '<p class="nextcard__meta"><strong>' + esc(dev ? dev.name : ev.deviceId) + '</strong> · ' + esc(ev.source) + ' · ' +
      '<span data-nowtime>现在 ' + esc(hmOf(ctx.now)) + '</span>，<span data-rel-time="' + ev.time + '">' + esc(relTo(ev.time, ctx.now)) + '</span></p>';
}

export function renderBoardViews() {
  if (state.view !== 'board') return;
  state.board.renderedAt = Date.now();
  const ctx = timelineCtx();
  const ctl = $('#boardCtl'); if (ctl) ctl.innerHTML = boardControlsHtml();
  const hero = $('#boardNext'); if (hero) hero.innerHTML = heroHtml(ctx);
  const legend = $('#boardLegend'); if (legend) legend.innerHTML = legendHtml();
  const tl = $('#boardTimeline'); if (tl) tl.innerHTML = timelineHtml(ctx);
  updateRelTimes();
}
