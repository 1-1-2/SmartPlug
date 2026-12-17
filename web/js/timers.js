/* 「定时」区：循环定时、本地定时、设备本地倒计时（双击）——三套计时分开说清楚。 */
import { state, draft, propKnown } from './state.js';
import { esc, icon, same, toInt } from './util.js';
import { encodeCycle, encodeLocal, encodeDnd, formatHex } from './codec.js';
import {
  switchHtml, confirmBar, writeStamp, dayChecksHtml, cycleSummary, localGroupSummary, localSummary,
  cycleMaskHtml, localMaskHtml
} from './components.js';

function blockedHtml(p, d) {
  return '<div class="editcard"><div class="list-error"><strong>' + esc(p.name) + ' 暂时读不到</strong>' +
    '<p>设备的这项属性还没读到（或返回了错误码）。先重新读取，避免用默认值覆盖设备。</p>' +
    '<button class="btn btn--small" type="button" data-action="refresh-props" data-focus="timer-refresh-' + esc(p.key) + '"' + (d.propsLoading ? ' disabled' : '') + '>重新读取属性</button></div></div>';
}

function localGroupHtml(i, g, locked) {
  const id = 'loc' + i;
  const sw = '<fieldset class="days"><legend>定时子开关</legend><div class="days__row" style="gap:0 10px">' +
      '<label class="check"><input type="checkbox" aria-label="本地定时 组 ' + (i + 1) + ' 定时开启" data-bind="local.groups.' + i + '.onSwitch" data-type="bool" data-focus="' + id + '-onsw"' + (g.onSwitch ? ' checked' : '') + (locked ? ' disabled' : '') + '><span class="check__box" aria-hidden="true"></span><span>定时开启</span></label>' +
      '<label class="check"><input type="checkbox" aria-label="本地定时 组 ' + (i + 1) + ' 定时关闭" data-bind="local.groups.' + i + '.offSwitch" data-type="bool" data-focus="' + id + '-offsw"' + (g.offSwitch ? ' checked' : '') + (locked ? ' disabled' : '') + '><span class="check__box" aria-hidden="true"></span><span>定时关闭</span></label>' +
    '</div></fieldset>';
  return '<details class="group" data-group="' + i + '"' + (state.drawer.openGroups[i] ? ' open' : '') + '>' +
    '<summary>' +
      '<span class="group__name">组 ' + (i + 1) + '</span>' +
      '<span class="group__sum" data-out="local.summary.' + i + '">' + esc(localGroupSummary(g, i)) + '</span>' +
      '<span class="group__state' + (g.enabled ? ' is-on' : '') + '" data-out="local.state.' + i + '">' + (g.enabled ? '启用' : '停用') + '</span>' +
    '</summary>' +
    '<div class="group__body">' +
      switchHtml({ action: 'draft-toggle', bind: 'local.groups.' + i + '.enabled', focus: id + '-enabled', checked: g.enabled, label: '启用本组', stateText: g.enabled ? '启用' : '停用', onText: '启用', offText: '停用', ariaLabel: '本地定时 组 ' + (i + 1) + ' 启用开关', disabled: locked }) +
      '<div class="form-grid">' +
        '<label class="field">开启时间<input type="time" aria-label="本地定时 组 ' + (i + 1) + ' 开启时间" value="' + esc(g.on) + '" data-bind="local.groups.' + i + '.on" data-focus="' + id + '-on"' + (locked ? ' disabled' : '') + '></label>' +
        '<label class="field">关闭时间<input type="time" aria-label="本地定时 组 ' + (i + 1) + ' 关闭时间" value="' + esc(g.off) + '" data-bind="local.groups.' + i + '.off" data-focus="' + id + '-off"' + (locked ? ' disabled' : '') + '></label>' +
      '</div>' +
      '<fieldset class="days"><legend>重复（周几，可多选）</legend><div class="days__row">' + dayChecksHtml('local.groups.' + i + '.days', g.days, id, locked) + '</div></fieldset>' +
      sw +
      '<p class="bitnote" data-out="local.mask.' + i + '">' + localMaskHtml(g, i) + '</p>' +
    '</div>' +
    '</details>';
}

export function timersPanelInner(d) {
  if (!d.enabled) {
    return '<p class="notice"><span class="notice__main"><strong>此设备已禁用</strong><p>devices.json 中 enabled=false。服务端会拒绝读取与写入这些属性（DEVICE_DISABLED），所以这里不显示可编辑控件。</p></span></p>';
  }
  if (!d.propsLoaded) {
    return '<p class="empty">' + (d.propsLoading ? '正在读取设备属性…' : '设备属性还没读到。') + '</p>' +
      '<button class="btn btn--small" type="button" data-action="refresh-props" data-focus="timers-refresh"' + (d.propsLoading ? ' disabled' : '') + '>读取属性</button>';
  }
  if (!draft) return '<p class="empty">正在准备编辑器…</p>';
  const locked = !d.enabled || d.busy;
  const cycleOk = propKnown(d, 'cycle_timer');
  const localOk = propKnown(d, 'local_timer');
  const dtOk = propKnown(d, 'double_click_countdown');
  const c = draft.cycle, l = draft.local;
  const cycleDirty = cycleOk && !same(c, d.attrs.cycle_timer);
  const localDirty = localOk && !same(l, d.attrs.local_timer);
  const dtDirty = dtOk && toInt(draft.deviceTimer) !== d.attrs.double_click_countdown;

  const cycleDef = state.properties.find((p) => p.key === 'cycle_timer') || { key: 'cycle_timer', name: '循环定时', siid: 7, piid: 2 };
  const localDef = state.properties.find((p) => p.key === 'local_timer') || { key: 'local_timer', name: '本地定时', siid: 7, piid: 8 };
  const dtDef = state.properties.find((p) => p.key === 'double_click_countdown') || { key: 'double_click_countdown', name: '双击倒计时关闭', siid: 7, piid: 4 };

  const cycleCard = !cycleOk ? blockedHtml(cycleDef, d) : '' +
    '<section class="editcard" id="cycleCard" aria-labelledby="cycleTitle">' +
      '<div class="editcard__head">' +
        '<div>' +
          '<h3 id="cycleTitle">循环定时 <span class="badge">设备属性 · ' + esc(cycleDef.siid) + ' / ' + esc(cycleDef.piid) + '</span></h3>' +
          '<p class="summary" data-out="cycle.summary">' + esc(cycleSummary(c)) + '</p>' +
        '</div>' +
        switchHtml({ action: 'draft-toggle', bind: 'cycle.enabled', focus: 'cycle-enabled', checked: !!c.enabled, label: '总开关', stateText: c.enabled ? '已开启' : '已关闭', ariaLabel: '循环定时总开关', disabled: locked }) +
      '</div>' +
      '<div class="form-grid">' +
        '<label class="field">结束状态' +
          '<select data-bind="cycle.endState" aria-label="循环定时结束状态" data-focus="cycle-endState"' + (locked ? ' disabled' : '') + '>' +
            '<option value="off"' + (c.endState === 'off' ? ' selected' : '') + '>到点关闭</option>' +
            '<option value="on"' + (c.endState === 'on' ? ' selected' : '') + '>到点开启</option>' +
            '<option value="keep"' + (c.endState === 'keep' ? ' selected' : '') + '>保持原来状态</option>' +
          '</select>' +
        '</label>' +
        '<label class="field">开启时间<input type="time" aria-label="循环定时开启时间" value="' + esc(c.on) + '" data-bind="cycle.on" data-focus="cycle-on"' + (locked ? ' disabled' : '') + '></label>' +
        '<label class="field">关闭时间<input type="time" aria-label="循环定时关闭时间" value="' + esc(c.off) + '" data-bind="cycle.off" data-focus="cycle-off"' + (locked ? ' disabled' : '') + '></label>' +
        '<span class="field">开启时长（时 / 分）' +
          '<span class="dur">' +
            '<input type="number" min="0" max="23" inputmode="numeric" value="' + esc(c.onH) + '" data-bind="cycle.onH" data-type="num" data-focus="cycle-onH" aria-label="开启时长 小时"' + (locked ? ' disabled' : '') + '><span>时</span>' +
            '<input type="number" min="0" max="59" inputmode="numeric" value="' + esc(c.onM) + '" data-bind="cycle.onM" data-type="num" data-focus="cycle-onM" aria-label="开启时长 分钟"' + (locked ? ' disabled' : '') + '><span>分</span>' +
          '</span>' +
        '</span>' +
        '<span class="field">关闭时长（时 / 分）' +
          '<span class="dur">' +
            '<input type="number" min="0" max="23" inputmode="numeric" value="' + esc(c.offH) + '" data-bind="cycle.offH" data-type="num" data-focus="cycle-offH" aria-label="关闭时长 小时"' + (locked ? ' disabled' : '') + '><span>时</span>' +
            '<input type="number" min="0" max="59" inputmode="numeric" value="' + esc(c.offM) + '" data-bind="cycle.offM" data-type="num" data-focus="cycle-offM" aria-label="关闭时长 分钟"' + (locked ? ' disabled' : '') + '><span>分</span>' +
          '</span>' +
        '</span>' +
      '</div>' +
      '<fieldset class="days"><legend>重复（周几，可多选）</legend><div class="days__row">' + dayChecksHtml('cycle.days', c.days, 'cycle', locked) + '</div></fieldset>' +
      '<p class="bitnote" data-out="cycle.mask">' + cycleMaskHtml(c) + '</p>' +
      '<details class="tech"><summary>编码预览（13 字节 hex）</summary><code data-out="cycle.hex">' + esc(formatHex(encodeCycle(c) || '')) + '</code></details>' +
      '<div class="editcard__foot">' +
        '<span class="dirty-state' + (cycleDirty ? ' is-dirty' : '') + '" data-out="cycle.dirty">' + (cycleDirty ? '有未写入的更改' : '与设备一致') + '</span>' +
        '<button class="btn btn--ghost btn--small" type="button" data-action="draft-reset" data-section="cycle" data-focus="cycle-reset"' + (locked ? ' disabled' : '') + '>还原</button>' +
        '<button class="btn btn--primary btn--small" type="button" data-action="ask-save" data-section="cycle" data-focus="cycle-save"' + (locked || !cycleDirty ? ' disabled' : '') + '>保存并回读</button>' +
      '</div>' +
      confirmBar('cycle', '立即写入设备并回读？填错可能让循环定时错乱。') +
      writeStamp(d, 'cycle_timer') +
    '</section>';

  const localCard = !localOk ? blockedHtml(localDef, d) : '' +
    '<section class="editcard" id="localCard" aria-labelledby="localTitle">' +
      '<div class="editcard__head">' +
        '<div>' +
          '<h3 id="localTitle">本地定时 <span class="badge">设备属性 · ' + esc(localDef.siid) + ' / ' + esc(localDef.piid) + '</span></h3>' +
          '<p class="summary" data-out="local.summary">' + esc(localSummary(l)) + '</p>' +
        '</div>' +
      '</div>' +
      '<p class="hint">三组每天的开 / 关计划。周几位序与上方相反：<code>bit1=周一</code> … <code>bit6=周六</code>，<code>bit7=周日</code>。</p>' +
      '<div class="master-row">' +
        switchHtml({ action: 'draft-toggle', bind: 'local.master', focus: 'local-master', checked: !!l.master, label: '定时总开关', stateText: l.master ? '已开启' : '已关闭', onText: '已开启', offText: '已关闭', ariaLabel: '本地定时总开关', disabled: locked || !l.groups.some((g) => g.enabled) }) +
        '<span class="hint">关闭会停用全部组；三组全停用时，请先启用任一组。</span>' +
      '</div>' +
      l.groups.map((g, i) => localGroupHtml(i, g, locked)).join('') +
      '<details class="tech"><summary>编码预览（21 字节 hex）</summary><code data-out="local.hex">' + esc(formatHex(encodeLocal(l) || '')) + '</code></details>' +
      '<div class="editcard__foot">' +
        '<span class="dirty-state' + (localDirty ? ' is-dirty' : '') + '" data-out="local.dirty">' + (localDirty ? '有未写入的更改' : '与设备一致') + '</span>' +
        '<button class="btn btn--ghost btn--small" type="button" data-action="draft-reset" data-section="local" data-focus="local-reset"' + (locked ? ' disabled' : '') + '>还原</button>' +
        '<button class="btn btn--primary btn--small" type="button" data-action="ask-save" data-section="local" data-focus="local-save"' + (locked || !localDirty ? ' disabled' : '') + '>保存并回读</button>' +
      '</div>' +
      confirmBar('local', '立即写入三组本地定时并回读？填错可能让定时错乱。') +
      writeStamp(d, 'local_timer') +
    '</section>';

  const dtCard = !dtOk ? blockedHtml(dtDef, d) : '' +
    '<section class="editcard" id="deviceTimerCard" aria-labelledby="deviceTimerTitle">' +
      '<div class="editcard__head">' +
        '<div>' +
          '<h3 id="deviceTimerTitle">设备本地倒计时 <span class="badge">设备属性 · ' + esc(dtDef.siid) + ' / ' + esc(dtDef.piid) + '</span></h3>' +
          '<p class="summary">在设备上双击触发，按分钟设定；到点由设备自己断电。单位是分钟（0–1439），0 表示关闭。</p>' +
        '</div>' +
      '</div>' +
      '<div class="rawline">' +
        '<label class="field" for="deviceTimerInput">时长（分钟）' +
          '<input id="deviceTimerInput" type="number" min="0" max="1439" step="1" inputmode="numeric" value="' + esc(draft.deviceTimer) + '" data-bind="deviceTimer" data-type="num" data-focus="device-timer"' + (locked ? ' disabled' : '') + '>' +
        '</label>' +
        '<button class="btn btn--primary btn--small" type="button" data-action="save-device-timer" data-focus="device-timer-save"' + (locked || !dtDirty ? ' disabled' : '') + '>保存并回读</button>' +
        '<button class="btn btn--ghost btn--small" type="button" data-action="draft-reset" data-section="deviceTimer" data-focus="device-timer-reset"' + (locked ? ' disabled' : '') + '>还原</button>' +
      '</div>' +
      '<p class="bitnote">这不是服务端倒计时：它存在设备里、由设备计时，服务端查不到，也不受浏览器开关影响。服务端倒计时在「控制」区，由 <code>countdowns.json</code> 持久化。<span class="dirty-state' + (dtDirty ? ' is-dirty' : '') + '" data-out="deviceTimer.dirty" style="display:block;margin-top:5px">' + (dtDirty ? '有未写入的更改' : '与设备一致') + '</span></p>' +
      writeStamp(d, 'double_click_countdown') +
    '</section>';

  return '' +
    '<div class="timer-map" aria-label="三套计时不要混">' +
      '<div><b>循环定时</b><span>设备属性 · 按周循环 · 13 字节</span></div>' +
      '<div><b>本地定时</b><span>设备属性 · 三组每天开关 · 21 字节</span></div>' +
      '<div><b>设备本地倒计时</b><span>双击设定 · 设备自己计时 · 单位分钟</span></div>' +
      '<p>服务端倒计时不在这里——它在「控制」区：由服务端计时并落盘，关掉浏览器或重启服务也会到点关闭。</p>' +
    '</div>' +
    cycleCard + localCard + dtCard;
}

/* 草稿编辑时的局部刷新：只改读数与按钮，不重建节点，保持输入焦点和光标 */
export function syncTimersUI(d) {
  if (!draft) return;
  const root = document.querySelector('#drawer');
  if (!root) return;
  const locked = !d.enabled || d.busy;
  const setText = (sel, text) => root.querySelectorAll(sel).forEach((el) => { el.textContent = text; });
  const setHtml = (sel, html) => root.querySelectorAll(sel).forEach((el) => { el.innerHTML = html; });
  const setDirty = (sel, dirty) => root.querySelectorAll(sel).forEach((el) => {
    el.classList.toggle('is-dirty', dirty);
    el.textContent = dirty ? '有未写入的更改' : '与设备一致';
  });
  root.querySelectorAll('[data-action="draft-toggle"]').forEach((btn) => {
    const on = !!getBindValue(btn.dataset.bind);
    btn.setAttribute('aria-checked', on ? 'true' : 'false');
    const b = btn.querySelector('.switch__label b');
    if (b) b.textContent = on ? (btn.dataset.onText || '已开启') : (btn.dataset.offText || '已关闭');
  });
  const c = draft.cycle, l = draft.local;
  const masterButton = root.querySelector('[data-bind="local.master"]');
  if (masterButton) masterButton.disabled = locked || !l.groups.some((g) => g.enabled);
  setText('[data-out="cycle.summary"]', cycleSummary(c));
  setHtml('[data-out="cycle.mask"]', cycleMaskHtml(c));
  setText('[data-out="cycle.hex"]', formatHex(encodeCycle(c) || ''));
  setDirty('[data-out="cycle.dirty"]', !same(c, d.attrs.cycle_timer));
  setText('[data-out="local.summary"]', localSummary(l));
  setText('[data-out="local.hex"]', formatHex(encodeLocal(l) || ''));
  setDirty('[data-out="local.dirty"]', !same(l, d.attrs.local_timer));
  l.groups.forEach((g, i) => {
    setText('[data-out="local.summary.' + i + '"]', localGroupSummary(g, i));
    setHtml('[data-out="local.mask.' + i + '"]', localMaskHtml(g, i));
    root.querySelectorAll('[data-out="local.state.' + i + '"]').forEach((el) => {
      el.textContent = g.enabled ? '启用' : '停用';
      el.classList.toggle('is-on', g.enabled);
    });
  });
  setText('[data-out="dnd.hex"]', formatHex(encodeDnd(draft.dnd) || ''));
  setDirty('[data-out="dnd.dirty"]', !same(draft.dnd, d.attrs.indicator_dnd));
  root.querySelectorAll('[data-out="deviceTimer.dirty"]').forEach((el) => {
    const dirty = toInt(draft.deviceTimer) !== d.attrs.double_click_countdown;
    el.classList.toggle('is-dirty', dirty);
    el.textContent = dirty ? '有未写入的更改' : '与设备一致';
  });
  /* 保存按钮只在有更改时可用 */
  root.querySelectorAll('[data-action="ask-save"][data-section]').forEach((btn) => {
    const sec = btn.dataset.section;
    const map = { cycle: !same(c, d.attrs.cycle_timer), local: !same(l, d.attrs.local_timer), momentary: !same(draft.momentary, d.attrs.momentary_mode) };
    if (sec in map) btn.disabled = locked || !map[sec];
  });
  root.querySelectorAll('[data-action="save-device-timer"]').forEach((btn) => {
    if (!btn.disabled) btn.disabled = !(toInt(draft.deviceTimer) !== d.attrs.double_click_countdown);
  });
}

function getBindValue(path) {
  return String(path).split('.').reduce((obj, k) => (obj == null ? undefined : obj[k]), draft);
}
