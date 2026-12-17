/* 时间轴：从各设备已保存的计划推演未来事件、画状态带与卡内小时间轴。
   只画自动动作：设备本地定时、循环定时、服务端倒计时。手动开关/设备本地倒计时/勿扰不排班。 */
import { state, devices, isActiveCountdown } from './state.js';
import { esc, pad2, fmtAbs, hmOf, clockText, relWith } from './util.js';
import { parseHM } from './codec.js';

export const TIMELINE_HOURS = 24;
export const TIMELINE_WINDOW_MS = TIMELINE_HOURS * 3600000;
export const TIMELINE_MARK_GAP = 17.5;
export const CARD_MARKER_LIMIT = 12;
export const BOARD_MARKER_LIMIT = 16;
const DAY_MS = 86400000;

export function serverNow() { return Date.now() + state.timeline.serverOffset; }
export function relTo(t, now) { return relWith(Math.max(0, t - now)); }

function startOfDay(ts) { const d = new Date(ts); d.setHours(0, 0, 0, 0); return d.getTime(); }
function weekdayIdx(ts) { return (new Date(ts).getDay() + 6) % 7; }
export function hmToMinutes(text) { const v = parseHM(text); return v ? v[0] * 60 + v[1] : null; }
export function stateAtStart(dev) {
  if (!dev.enabled) return 'disabled';
  if (dev.power === 'on') return 'on';
  if (dev.power === 'off') return 'off';
  return 'unknown';
}
export function actionWord(action) { return action === 'on' ? '开启' : '关闭'; }
export function kindWord(kind) { return kind === 'cycle' ? '循环' : '定时'; }

function occurrencesOf(days, minutes, from, to) {
  const out = [];
  const oneShot = !days.some(Boolean);
  const base = startOfDay(from);
  for (let k = 0; k <= 2; k++) {
    const day = base + k * DAY_MS;
    const t = day + minutes * 60000;
    if (t <= from || t > to) continue;
    if (!oneShot && !days[weekdayIdx(day)]) continue;
    out.push(t);
    if (oneShot) break;
  }
  return out;
}

function pushLocalEvents(dev, from, to, out) {
  const loc = dev.attrs.local_timer;
  if (!loc || !Array.isArray(loc.groups)) return;
  if (loc.master === false) return;   // 定时总开关关闭时，各组不执行
  loc.groups.forEach((g, i) => {
    if (!g.enabled) return;
    const acts = [];
    if (g.onSwitch) acts.push(['on', g.on]);
    if (g.offSwitch) acts.push(['off', g.off]);
    acts.forEach((pair) => {
      const mins = hmToMinutes(pair[1]);
      if (mins == null) return;
      occurrencesOf(g.days, mins, from, to).forEach((t) => {
        out.push({
          deviceId: dev.id, time: t, kind: 'timed', action: pair[0],
          source: '设备本地定时 · 组 ' + (i + 1),
          detail: '设备本地定时 组 ' + (i + 1) + ' 到点 → ' + actionWord(pair[0])
        });
      });
    });
  });
}

function pushCycleEvents(dev, from, to, out) {
  const c = dev.attrs.cycle_timer;
  if (!c || !c.enabled) return;
  const on = parseHM(c.on), off = parseHM(c.off);
  if (!on || !off) return;
  const onMs = ((Number(c.onH) || 0) * 60 + (Number(c.onM) || 0)) * 60000;
  const offMs = ((Number(c.offH) || 0) * 60 + (Number(c.offM) || 0)) * 60000;
  if (onMs <= 0) return;
  const oneShot = !c.days.some(Boolean);
  for (let k = 0; k <= 3; k++) {
    const day = startOfDay(from) + k * DAY_MS;
    if (!oneShot && !c.days[weekdayIdx(day)]) continue;
    const start = day + (on[0] * 60 + on[1]) * 60000;
    let close = day + (off[0] * 60 + off[1]) * 60000;
    if (close <= start) close += DAY_MS;
    if (close <= from || start > to) continue;
    let t = start, guard = 0;
    while (t < close && guard < 400) {
      guard += 1;
      const e = Math.min(t + onMs, close);
      if (t > from && t <= to) out.push({ deviceId: dev.id, time: t, kind: 'cycle', action: 'on', source: '循环定时', detail: '循环开始 → 开启' });
      if (e < close && e > from && e <= to) out.push({ deviceId: dev.id, time: e, kind: 'cycle', action: 'off', source: '循环定时', detail: '循环暂停 → 关闭' });
      if (e >= close) break;
      if (offMs <= 0) break;
      t = e + offMs;
    }
    if (close > from && close <= to) {
      if (c.endState === 'on') out.push({ deviceId: dev.id, time: close, kind: 'cycle', action: 'on', source: '循环定时', detail: '循环结束（结束状态：开启）→ 开启' });
      else if (c.endState === 'off') out.push({ deviceId: dev.id, time: close, kind: 'cycle', action: 'off', source: '循环定时', detail: '循环结束（结束状态：关闭）→ 关闭' });
      // endState=keep 不改变状态，不产生事件标志
    }
    if (oneShot) break;
  }
}

export function scheduleFor(from, to) {
  const out = {};
  devices.forEach((dev) => {
    const raw = [];
    if (dev.enabled) {
      const cd = dev.countdown;
      if (cd && (cd.status === 'scheduled' || cd.status === 'retrying') && cd._endsAt > from && cd._endsAt <= to) {
        raw.push({ deviceId: dev.id, time: cd._endsAt, kind: 'timed', action: 'off', source: '服务端倒计时', detail: '服务端倒计时到点 → 关闭' });
      }
      pushLocalEvents(dev, from, to, raw);
      pushCycleEvents(dev, from, to, raw);
    }
    raw.sort((a, b) => (a.time - b.time) || (a.action === 'on' ? -1 : 1));
    const keep = [];
    let st = stateAtStart(dev);
    raw.forEach((ev) => {
      if (ev.time <= from || ev.time > to) return;
      if (ev.action === st) return;     // 不改变状态的计划不画标志，也不切断色带
      keep.push(ev);
      st = ev.action;
    });
    keep.forEach((ev, i) => { ev.key = dev.id + ':' + ev.time + ':' + ev.kind + ':' + ev.action + ':' + i; });
    out[dev.id] = keep;
  });
  return out;
}

/* ---------- 刻度 / 分层 / 色带 ---------- */
export function buildMiniTicks(from, to) {
  const stepH = 6;
  const out = [{ pct: 0, kind: 'now', label: '现在' }];
  let t = Math.ceil(from / 3600000) * 3600000;
  while (t < to - 60000) {
    const pct = ((t - from) / (to - from)) * 100;
    const hour = new Date(t).getHours();
    if (hour % stepH === 0) {
      const isDay = hour === 0;
      const label = (pct > 11 && pct < 92) ? (isDay ? '明天 00:00' : pad2(hour) + ':00') : null;
      if (label) out.push({ pct, kind: isDay ? 'day' : 'std', label });
    }
    t += 3600000;
  }
  return out;
}
export function cardTiers(evs, now, to) {
  const lastPerTier = [];
  const byKey = {};
  let count = 0;
  evs.forEach((ev) => {
    const pct = ((ev.time - now) / (to - now)) * 100;
    let tier = -1;
    for (let i = 0; i < lastPerTier.length; i++) {
      if (pct - lastPerTier[i] >= TIMELINE_MARK_GAP) { tier = i; break; }
    }
    if (tier < 0) { tier = lastPerTier.length; lastPerTier.push(-999); }
    if (tier > 2) tier = 2;
    lastPerTier[tier] = pct;
    byKey[ev.key] = tier;
    count = Math.max(count, tier + 1);
  });
  return { byKey, count };
}
export function buildBands(dev, evs, now, to) {
  const out = [];
  let cur = now;
  let st = stateAtStart(dev);
  evs.forEach((ev) => {
    if (ev.time > cur) out.push({ from: cur, to: ev.time, state: st });
    st = ev.action === 'on' ? 'on' : 'off';
    cur = Math.max(cur, ev.time);
  });
  if (to > cur) out.push({ from: cur, to, state: st });
  return out;
}
export function bandAria(dev, evs, now, hours) {
  if (!dev.enabled) return dev.name + '：在配置中被禁用，不参与任何自动计划。';
  const start = { on: '现在开启', off: '现在关闭', unknown: '现在状态未知', disabled: '现在已禁用' }[stateAtStart(dev)];
  const head = evs.slice(0, 8).map((ev) => fmtAbs(ev.time, now) + ' ' + actionWord(ev.action)).join('，');
  const more = evs.length > 8 ? '，等共 ' + evs.length + ' 个变化' : '';
  const changes = head ? head + more : '';
  return dev.name + '：未来 ' + hours + ' 小时的状态条，' + start + (changes ? '；' + changes : '；没有状态变化') + '。';
}
export function markerAria(ev, dev, now) {
  return kindWord(ev.kind) + ' · ' + actionWord(ev.action) + ' · ' + fmtAbs(ev.time, now) + ' · ' + ev.source + '。点开看这一刻发生了什么。';
}

/* ---------- 卡内小时间轴 ---------- */
export function cardTimelineHtml(d, evs, now, to) {
  const segs = buildBands(d, evs, now, to).map((b) => {
    const l = Math.max(0, Math.min(100, ((b.from - now) / (to - now)) * 100));
    const r = Math.max(0, Math.min(100, ((b.to - now) / (to - now)) * 100));
    return '<span class="cardtl__seg cardtl__seg--' + b.state + '" style="left:' + l.toFixed(3) + '%;width:' + Math.max(r - l, 0.6).toFixed(3) + '%"></span>';
  }).join('');
  const bar = '<div class="cardtl__bar" role="img" aria-label="' + esc(bandAria(d, evs, now, TIMELINE_HOURS)) + '">' + segs + '</div>';

  const next = evs[0] || null;
  const nextLine = next
    ? '<p class="cardtl__next"><span class="cardtl__nextk">下一站</span>' +
      '<span class="glyph glyph--' + next.kind + (next.action === 'on' ? ' glyph--on' : '') + '" aria-hidden="true"></span>' +
      '<strong>' + esc(fmtAbs(next.time, now)) + ' ' + actionWord(next.action) + '</strong>' +
      '<span class="cardtl__nextrel" data-rel-time="' + next.time + '">' + esc(relTo(next.time, now)) + '</span></p>'
    : '<p class="cardtl__next cardtl__next--quiet"><span class="cardtl__nextk">下一站</span>' +
      (d.enabled ? '接下来很安静' : '已禁用 · 不参与排程') + '</p>';

  if (!state.timeline.expanded) {
    return '<div class="cardtl" data-expanded="0">' + bar + nextLine + '</div>';
  }

  const ticks = buildMiniTicks(now, to);
  const shownEvs = evs.slice(0, CARD_MARKER_LIMIT);
  const tiers = cardTiers(shownEvs, now, to);
  const tierCount = shownEvs.length ? Math.max(1, tiers.count) : 0;
  const openEv = shownEvs.find((ev) => ev.key === state.timeline.openEventKey) || null;

  const marks = shownEvs.map((ev) => {
    const pct = ((ev.time - now) / (to - now)) * 100;
    const tier = tiers.byKey[ev.key] || 0;
    const open = state.timeline.openEventKey === ev.key;
    const stem = Math.max(6, (tierCount - tier) * 44 - 40);
    return '<button type="button" class="tlmark tlmark--' + ev.kind + ' tlmark--' + ev.action + (open ? ' is-open' : '') + '"' +
      ' style="left:clamp(22px,' + pct.toFixed(3) + '%,calc(100% - 22px));top:' + (tier * 44) + 'px;--stem:' + stem + 'px"' +
      ' data-action="tl-marker" data-event="' + esc(ev.key) + '" data-focus="tlmark-' + esc(ev.key) + '"' +
      ' aria-expanded="' + open + '" aria-label="' + esc(markerAria(ev, d, now)) + '">' +
      '<span class="tlmark__shape" aria-hidden="true"></span>' +
      '<span class="tlmark__stem" aria-hidden="true"></span>' +
      '</button>';
  }).join('');

  const tickHtml = ticks.map((t) =>
    (t.kind === 'now')
      ? '<span class="cardtl__tick cardtl__tick--now" style="left:0">' + esc(t.label) + '</span>'
      : '<span class="cardtl__tick cardtl__tick--' + t.kind + '" style="left:' + t.pct.toFixed(3) + '%">' + esc(t.label) + '</span>'
  ).join('');

  return '<div class="cardtl cardtl--open" data-expanded="1">' +
    (tierCount ? '<div class="cardtl__marks" style="height:' + (tierCount * 44) + 'px">' + marks + '</div>' : '') +
    bar +
    '<div class="cardtl__ticks" aria-hidden="true">' + tickHtml + '</div>' +
    nextLine +
    (evs.length > shownEvs.length ? '<p class="cardtl__more">本窗口共 ' + evs.length + ' 个自动动作，只标出最早的 ' + shownEvs.length + ' 个。</p>' : '') +
    (openEv ? cardEventDetailHtml(openEv, d, now) : '') +
    '</div>';
}
export function cardEventDetailHtml(ev, d, now) {
  return '<div class="cardtl__detail" role="region" aria-label="这一刻的详情">' +
    '<div class="cardtl__dhead">' +
    '<span class="glyph glyph--' + ev.kind + (ev.action === 'on' ? ' glyph--on' : '') + '" aria-hidden="true"></span>' +
    '<strong class="cardtl__dtitle">' + kindWord(ev.kind) + ' · ' + actionWord(ev.action) + '</strong>' +
    '<span class="cardtl__dtime">' + esc(fmtAbs(ev.time, now)) + ' · <span data-rel-time="' + ev.time + '">' + esc(relTo(ev.time, now)) + '</span></span>' +
    '<button class="iconbtn iconbtn--xs" type="button" data-action="tl-marker" data-event="' + esc(ev.key) + '" data-focus="tldetail-close-' + esc(d.id) + '" aria-label="收起这一刻的详情">✕</button>' +
    '</div>' +
    '<p class="cardtl__dline">' + esc(ev.detail) + ' · 来源：' + esc(ev.source) + '</p>' +
    '<p class="cardtl__dnote">按设备已保存的计划推演；到点是否真的生效，以那次操作之后的状态回读为准。</p>' +
    ((d.enabled && d.online === false) ? '<p class="cardtl__drisk">设备最近一次回读失败，到点可能无法执行。</p>' : '') +
    '<button class="btn btn--small" type="button" data-action="goto-device" data-device="' + esc(d.id) + '" data-focus="tldetail-open-' + esc(d.id) + '">去这台设备的定时区</button>' +
    '</div>';
}

export function updateRelTimes() {
  const now = serverNow();
  document.querySelectorAll('[data-rel-time]').forEach((el) => {
    const t = Number(el.dataset.relTime);
    if (!Number.isFinite(t)) return;
    el.textContent = relTo(t, now);
  });
  document.querySelectorAll('[data-nowstamp]').forEach((el) => { el.textContent = clockText(now); });
  document.querySelectorAll('[data-nowtime]').forEach((el) => { el.textContent = '现在 ' + hmOf(now); });
}

export function gridHasFocus() {
  const ae = document.activeElement;
  if (!ae || !ae.closest) return false;
  return !!ae.closest('#deviceGrid');
}
export function boardHasFocus() {
  const ae = document.activeElement;
  if (!ae || !ae.closest) return false;
  return !!ae.closest('#boardPage');
}
export { isActiveCountdown };
