/* 「属性」区：10 项按能力清单渲染；结构化项走草稿编辑，低风险项写入即回读。 */
import { state, draft, propKnown, propCode, attrOf } from './state.js';
import { esc, icon, same, formatClock } from './util.js';
import {
  encodeDnd, encodeMomentary, momentaryHex, formatHex
} from './codec.js';
import { switchHtml, confirmBar, localSummary } from './components.js';

function hintOf(p) {
  switch (p.key) {
    case 'power': return '在抽屉顶部电源条操作：开启 / 关闭 / 翻转，每次下发后立即回读确认。';
    case 'power_memory': return '断电再来电后，设备自己恢复到哪一种状态。';
    case 'fault': return '只读：设备上报的原始值，0 通常表示无故障。';
    case 'indicator': return 'false = 常亮；true = 仅断电亮（断电亮、通电灭）。';
    case 'indicator_dnd': return '面板灯勿扰时段；启用后在这段时间内不亮。';
    case 'cycle_timer': return '设备内的按周循环开关（13 字节 hex）；在「定时」区编辑。';
    case 'double_click_countdown': return '设备本地倒计时（分钟），在「定时」区编辑；和服务端倒计时不是一回事。';
    case 'momentary_mode': return '设备保持常开或常关，按下后在设定时长内切换再恢复。保存后立即生效，写错可能让设备误动作。';
    case 'child_lock': return '开启后，设备实体按键不会触发通断。';
    case 'local_timer': return '设备内的三组定时（21 字节 hex）；在「定时」区编辑。';
    default: return p.hint || '';
  }
}

function displayRaw(raw) {
  if (raw === undefined) return '未读取';
  if (raw === null) return 'null';
  if (typeof raw === 'string') {
    const clean = raw.replace(/\s+/g, '');
    if (clean.length > 8 && /^[0-9a-fA-F]+$/.test(clean) && clean.length % 2 === 0) return formatHex(clean);
    return raw;
  }
  return String(raw);
}

function rawNow(d, p) {
  if (p.key === 'power') return d.power === 'on';
  return d.raw[p.key];
}

function techLine(d, p) {
  if (!state.drawer.showTech) return '';
  const rawText = p.key === 'power' ? (d.power === 'on' ? 'on' : d.power) : displayRaw(d.raw[p.key]);
  return '<div class="prop__tech">siid ' + esc(p.siid) + ' · piid ' + esc(p.piid) + ' · ' + esc(p.type) + ' · access ' + esc(p.access) +
    (p.range ? ' · range ' + esc(p.range.join('..')) : '') +
    (p.values ? ' · values ' + esc(p.values.map((v) => v.value).join(',')) : '') +
    ' · raw ' + esc(rawText) + '</div>';
}

function unknownHtml(d, p) {
  const code = propCode(d, p.key);
  let msg;
  if (!d.propsLoaded) {
    if (d.propsLoading) msg = '读取中…';
    else if (d.propsError) msg = '读取失败，请重新读取。';
    else msg = '尚未读取到这一项。';
  } else if (code == null) {
    msg = '设备没有返回这一项。';
  } else if (code !== 0) {
    msg = '设备返回 code ' + code + '，这一项没读到。';
  } else {
    msg = '设备返回的值无法解析，可在「显示协议细节」里看原始值。';
  }
  return '<span class="pvalue pvalue--warn">' + esc(msg) + '</span>' +
    '<button class="btn btn--ghost btn--small" type="button" data-action="refresh-props" data-focus="prop-refresh-' + esc(p.key) + '"' + (d.propsLoading ? ' disabled' : '') + '>重新读取</button>';
}

function powerMemoryControl(d, p, locked) {
  const can = !locked && propKnown(d, 'power_memory');
  const cur = attrOf(d, 'power_memory');
  const options = (p.values || []).map((v) =>
    '<option value="' + esc(v.value) + '"' + (cur === v.value ? ' selected' : '') + '>' + esc(v.label) + '</option>').join('');
  return '<label class="field" style="flex:1 1 180px;max-width:300px">通电后状态' +
    '<select aria-label="通电后状态（断电记忆）" data-prop="power_memory" data-type="num" data-focus="prop-power_memory"' + (can ? '' : ' disabled') + '>' + options + '</select></label>' +
    (can ? '' : '<span class="hint">先读取到该项后才能修改。</span>');
}

function indicatorControl(d, p, locked) {
  const can = !locked && propKnown(d, 'indicator');
  const cur = attrOf(d, 'indicator');
  return '<div class="segment" role="radiogroup" aria-label="面板灯模式">' +
    '<label><input type="radio" name="indicator-' + esc(d.id) + '" aria-label="面板灯 常亮" data-prop="indicator" data-type="bool" value="false" data-focus="prop-indicator-0"' +
    (cur === false ? ' checked' : '') + (can ? '' : ' disabled') + '><span>常亮</span></label>' +
    '<label><input type="radio" name="indicator-' + esc(d.id) + '" aria-label="面板灯 仅断电亮" data-prop="indicator" data-type="bool" value="true" data-focus="prop-indicator-1"' +
    (cur === true ? ' checked' : '') + (can ? '' : ' disabled') + '><span>仅断电亮</span></label>' +
    '</div>';
}

function dndControl(d, locked) {
  if (!draft) return unknownHtml(d, { key: 'indicator_dnd' });
  if (!propKnown(d, 'indicator_dnd')) {
    return '<p class="pvalue pvalue--warn">这项属性还没读到（或设备返回错误码），先重新读取后再编辑，避免用默认值覆盖设备。</p>' +
      '<button class="btn btn--ghost btn--small" type="button" data-action="refresh-props" data-focus="prop-refresh-indicator_dnd"' + (d.propsLoading ? ' disabled' : '') + '>重新读取</button>';
  }
  const v = draft.dnd;
  const dirty = !same(v, d.attrs.indicator_dnd);
  const dis = locked ? ' disabled' : '';
  return '<div class="subform" id="dndBox">' +
    switchHtml({ action: 'draft-toggle', bind: 'dnd.enabled', focus: 'dnd-enabled', checked: v.enabled, label: '启用勿扰时段', stateText: v.enabled ? '已开启' : '已关闭', ariaLabel: '面板灯勿扰模式开关', disabled: locked }) +
    '<div class="form-grid">' +
      '<label class="field">开始时间<input type="time" aria-label="勿扰开始时间" value="' + esc(v.start) + '" data-bind="dnd.start" data-focus="dnd-start"' + dis + '></label>' +
      '<label class="field">结束时间<input type="time" aria-label="勿扰结束时间" value="' + esc(v.end) + '" data-bind="dnd.end" data-focus="dnd-end"' + dis + '></label>' +
    '</div>' +
    '<p class="bitnote">编码预览 <code class="mono" data-out="dnd.hex">' + esc(formatHex(encodeDnd(v) || '')) + '</code> · 8 字节：启用位 + 起止时间 + 校验和。</p>' +
    '<div class="editcard__foot">' +
      '<span class="dirty-state' + (dirty ? ' is-dirty' : '') + '" data-out="dnd.dirty">' + (dirty ? '有未写入的更改' : '与设备一致') + '</span>' +
      '<button class="btn btn--ghost btn--small" type="button" data-action="draft-reset" data-section="dnd" data-focus="dnd-reset"' + dis + '>还原</button>' +
      '<button class="btn btn--primary btn--small" type="button" data-action="save-dnd" data-focus="dnd-save"' + dis + '>保存并回读</button>' +
    '</div>' +
    '</div>';
}

function momentaryControl(d, locked) {
  if (!draft) return unknownHtml(d, { key: 'momentary_mode' });
  if (!propKnown(d, 'momentary_mode')) {
    return '<p class="pvalue pvalue--warn">这项属性还没读到（或设备返回错误码），先重新读取后再编辑，避免用默认值覆盖设备。</p>' +
      '<button class="btn btn--ghost btn--small" type="button" data-action="refresh-props" data-focus="prop-refresh-momentary_mode"' + (d.propsLoading ? ' disabled' : '') + '>重新读取</button>';
  }
  const m = draft.momentary;
  const dirty = !same(m, d.attrs.momentary_mode);
  const val = encodeMomentary(m);
  const dis = locked ? ' disabled' : '';
  return '<div class="subform" id="momentaryBox">' +
    switchHtml({ action: 'draft-toggle', bind: 'momentary.enabled', focus: 'mom-enabled', checked: !!m.enabled, label: '启用点动模式', stateText: m.enabled ? '已开启' : '已关闭', ariaLabel: '点动模式开关', disabled: locked }) +
    '<div class="form-grid">' +
      '<fieldset class="field"><legend>常态（按下时切到另一状态）</legend>' +
        '<div class="segment" role="radiogroup" aria-label="点动常态">' +
          '<label><input type="radio" name="mom-' + esc(d.id) + '" aria-label="点动常态 常开启" data-bind="momentary.defaultClosed" data-type="bool" value="false" data-focus="mom-open"' + (!m.defaultClosed ? ' checked' : '') + dis + '><span>常开启</span></label>' +
          '<label><input type="radio" name="mom-' + esc(d.id) + '" aria-label="点动常态 常关闭" data-bind="momentary.defaultClosed" data-type="bool" value="true" data-focus="mom-closed"' + (m.defaultClosed ? ' checked' : '') + dis + '><span>常关闭</span></label>' +
        '</div>' +
      '</fieldset>' +
      '<label class="field">按下后持续（秒）<input type="number" aria-label="点动按下后持续秒数" min="0" max="65535" inputmode="numeric" value="' + esc(m.seconds) + '" data-bind="momentary.seconds" data-type="num" data-focus="mom-seconds"' + dis + '></label>' +
    '</div>' +
    '<p class="bitnote">uint32 预览 <code class="mono" data-out="momentary.hex">' + esc(momentaryHex(val == null ? 0 : val)) + '</code> · (标志位 &lt;&lt; 16) | 秒</p>' +
    '<p class="riskwarn"><strong>误改风险</strong>保存后立即写入设备。点动会让设备按设定保持常开或常关，按下后在时长内切到另一状态再自动恢复；设置错误可能造成误动作（例如电动门、热水器），请确认用途和时长后再写入。</p>' +
    '<div class="editcard__foot">' +
      '<span class="dirty-state' + (dirty ? ' is-dirty' : '') + '" data-out="momentary.dirty">' + (dirty ? '有未写入的更改' : '与设备一致') + '</span>' +
      '<button class="btn btn--ghost btn--small" type="button" data-action="draft-reset" data-section="momentary" data-focus="mom-reset"' + dis + '>还原</button>' +
      '<button class="btn btn--primary btn--small" type="button" data-action="ask-save" data-section="momentary" data-focus="mom-save"' + dis + '>保存并回读</button>' +
    '</div>' +
    confirmBar('momentary', '立即写入点动模式并回读？写错会让设备行为异常。') +
    '</div>';
}

function timerLink(d, key, summary, target, actionLabel) {
  if (!propKnown(d, key)) return unknownHtml(d, { key });
  const def = state.properties.find((x) => x.key === key);
  const sum = summary(d.attrs[key]);
  return '<p class="pvalue">' + esc(sum) + '</p>' +
    '<button class="btn btn--ghost btn--small" type="button" data-action="goto-timer" data-target="' + esc(target) + '" data-focus="goto-' + esc(target) + '"' + (def && def.access === 'r' ? ' disabled' : '') + '>' +
    icon('right') + esc(actionLabel) + '</button>';
}

function cycleSummaryLite(c) {
  if (!c) return '';
  if (!c.enabled) return '总开关已关闭';
  const days = c.days.some(Boolean) ? c.days.map((on, i) => on ? '周' + ['一', '二', '三', '四', '五', '六', '日'][i] : null).filter(Boolean).join('、') : '仅执行一次';
  return days + ' · ' + c.on + ' → ' + c.off;
}
function localSummaryLite(l) {
  return localSummary(l);
}

function genericControl(d, p, locked, can) {
  const cur = attrOf(d, p.key);
  const dis = (can ? '' : ' disabled');
  if (p.values) {
    return '<label class="field" style="flex:1 1 180px;max-width:300px">选择值' +
      '<select aria-label="' + esc(p.name) + '" data-prop="' + esc(p.key) + '" data-type="num" data-focus="prop-' + esc(p.key) + '"' + dis + '>' +
      p.values.map((v) => '<option value="' + esc(v.value) + '"' + (cur === v.value ? ' selected' : '') + '>' + esc(v.label) + '</option>').join('') +
      '</select></label>';
  }
  if (p.type === 'bool') {
    return '<label class="check"><input type="checkbox" aria-label="' + esc(p.name) + '" data-prop="' + esc(p.key) + '" data-type="bool" data-focus="prop-' + esc(p.key) + '"' + (cur === true ? ' checked' : '') + dis + '><span class="check__box" aria-hidden="true"></span><span>' + esc(p.name) + '</span></label>';
  }
  if (['uint8', 'uint16', 'uint32', 'int8', 'int16', 'int32'].indexOf(p.type) >= 0) {
    const min = p.range ? p.range[0] : 0;
    const max = p.range ? p.range[1] : 4294967295;
    return '<label class="field" style="flex:1 1 160px;max-width:220px">数值' +
      '<input type="number" aria-label="' + esc(p.name) + '" inputmode="numeric" min="' + min + '" max="' + max + '" step="1" value="' + esc(cur == null ? '' : cur) + '" data-prop="' + esc(p.key) + '" data-type="num" data-focus="prop-' + esc(p.key) + '"' + dis + '></label>' +
      '<span class="hint">改完按回车或离开输入框即写入；范围 ' + min + '–' + max + (p.unit ? ' ' + esc(p.unit) : '') + '。</span>';
  }
  return '<label class="field" style="flex:1 1 200px">文本' +
    '<input type="text" aria-label="' + esc(p.name) + '" value="' + esc(cur == null ? '' : cur) + '" data-prop="' + esc(p.key) + '" data-type="str" data-focus="prop-' + esc(p.key) + '"' + dis + '></label>' +
    '<span class="hint">改完按回车或离开输入框即写入。</span>';
}

function propRowHtml(d, p, locked) {
  const can = !locked && propKnown(d, p.key) && p.access !== 'r';
  const known = propKnown(d, p.key);
  let control = '';
  let extra = '';

  if (p.key === 'power') {
    control = '<span class="pvalue">当前电源状态在卡片与抽屉顶部显示；操作用顶部电源条的「开启 / 关闭 / 翻转」。</span>';
  } else if (p.key === 'power_memory') {
    control = known ? powerMemoryControl(d, p, locked) : unknownHtml(d, p);
  } else if (p.key === 'fault') {
    control = known
      ? '<span class="readout mono">' + esc(displayRaw(attrOf(d, 'fault'))) + '</span><span class="pvalue">' + (attrOf(d, 'fault') === 0 ? '0 表示无故障' : '设备返回的原始值，没有映射成文案。') + '</span>'
      : unknownHtml(d, p);
    extra = '只读：不渲染写入控件；直接调接口写会得到 PROPERTY_READ_ONLY。';
  } else if (p.key === 'indicator') {
    control = known ? indicatorControl(d, p, locked) : unknownHtml(d, p);
  } else if (p.key === 'indicator_dnd') {
    control = dndControl(d, locked);
  } else if (p.key === 'cycle_timer') {
    control = known ? timerLink(d, 'cycle_timer', cycleSummaryLite, 'cycleCard', '去「定时」区编辑') : unknownHtml(d, p);
  } else if (p.key === 'double_click_countdown') {
    control = known
      ? '<span class="readout mono">' + esc(attrOf(d, 'double_click_countdown')) + ' 分钟</span>' +
        '<span class="pvalue">这是设备本地倒计时（设备自己计时），不是服务端倒计时。</span>' +
        '<button class="btn btn--ghost btn--small" type="button" data-action="goto-timer" data-target="deviceTimerCard" data-focus="goto-deviceTimer">' + icon('right') + '去「定时」区编辑</button>'
      : unknownHtml(d, p);
  } else if (p.key === 'momentary_mode') {
    control = momentaryControl(d, locked);
  } else if (p.key === 'child_lock') {
    control = known
      ? switchHtml({ action: 'prop-switch', key: 'child_lock', focus: 'prop-child_lock', checked: !!attrOf(d, 'child_lock'), label: '童锁', stateText: attrOf(d, 'child_lock') ? '已开启' : '已关闭', ariaLabel: '童锁开关', disabled: locked })
      : unknownHtml(d, p);
  } else if (p.key === 'local_timer') {
    control = known ? timerLink(d, 'local_timer', localSummaryLite, 'localCard', '去「定时」区编辑') : unknownHtml(d, p);
  } else if (p.access === 'r') {
    control = known ? '<span class="readout mono">' + esc(displayRaw(attrOf(d, p.key))) + '</span>' : unknownHtml(d, p);
  } else {
    control = known ? genericControl(d, p, locked, can) : unknownHtml(d, p);
  }

  const hint = hintOf(p) + (extra ? ' ' + extra : '');
  return '<li class="prop" id="prop-' + esc(p.key) + '">' +
    '<div class="prop__head">' +
      '<div><div class="prop__name">' + esc(p.name) + '</div><div class="prop__hint">' + esc(hint) + '</div></div>' +
      '<div class="prop__meta">' + (p.access === 'r' ? '<span class="tag tag--lock">' + icon('lock') + '只读</span>' : '') + '<span class="mono">' + esc(p.siid) + '/' + esc(p.piid) + '</span></div>' +
    '</div>' +
    '<div class="prop__control">' + control + '</div>' +
    techLine(d, p) +
    '</li>';
}

export function propsPanelHtml(d) {
  if (!d.enabled) {
    return '<p class="notice"><span class="notice__main"><strong>此设备已禁用</strong><p>devices.json 中 enabled=false。服务端会拒绝读取与写入属性（DEVICE_DISABLED），所以这里不显示可编辑控件。</p></span></p>';
  }
  if (state.propertiesStatus === 'loading') {
    return '<p class="empty">正在读取属性清单…</p>';
  }
  if (state.propertiesStatus === 'error') {
    return '<div class="list-error"><strong>属性清单读取失败</strong><p>' + esc((state.propertiesError && state.propertiesError.text) || '请稍后重试') + '</p>' +
      '<button class="btn btn--small" type="button" data-action="reload-capabilities" data-focus="reload-props">重新读取清单</button></div>';
  }
  if (!state.properties.length) {
    return '<p class="empty">能力清单里没有可显示的属性。</p>';
  }
  const locked = !d.enabled || d.busy;
  const techSwitch = switchHtml({
    action: 'toggle-tech', checked: state.drawer.showTech, label: '显示协议细节',
    stateText: state.drawer.showTech ? '开' : '关', onText: '开', offText: '关',
    ariaLabel: '显示协议细节', focus: 'tech-toggle'
  });
  const checked = d.propsCheckedAt ? formatClock(d.propsCheckedAt) : '—';
  return '' +
    '<div class="panel__bar">' +
      '<p class="lead" style="flex:1 1 240px">' + state.properties.length + ' 项属性全部由能力清单（<code>capabilities</code>）渲染：名称、类型、枚举、只读 / 可写都来自清单，新增属性不用改界面。</p>' +
      '<div class="panel__tools">' +
        '<button class="btn btn--small btn--ghost" type="button" data-action="refresh-props" data-focus="props-refresh"' + (d.propsLoading ? ' disabled' : '') + '>' + icon('refresh') + (d.propsLoading ? '读取中…' : '重新读取') + '</button>' +
        techSwitch +
      '</div>' +
    '</div>' +
    (d.enabled ? '' : '<p class="notice"><span class="notice__main"><strong>此设备已禁用</strong><p>所有写入都会被拒绝（DEVICE_DISABLED，不可重试）；属性仍可查看。</p></span></p>') +
    (d.propsError ? '<p class="notice"><span class="notice__main"><strong>最近一次属性回读失败 · ' + esc(d.propsError.code || 'UNKNOWN') + '</strong><p>' + esc(d.propsError.text || d.propsError.message || '') + '</p></span></p>' : '') +
    '<p class="hint">读取时间：' + esc(checked) + ' · 每次读取都会实时问设备；写入后自动回读。</p>' +
    '<ul class="props">' + state.properties.map((p) => propRowHtml(d, p, locked)).join('') + '</ul>' +
    '<p class="props-note">只读属性不渲染写入控件；直接写会得到 <code>PROPERTY_READ_ONLY</code>。非法值同样会被拒绝：<code>INVALID_PROPERTY_VALUE</code>，并给出期望的类型 / 范围。</p>';
}

/* 供 syncDraftUI 使用：局部刷新草稿相关的读数、摘要与按钮状态 */
export function draftOutText(d) {
  if (!draft) return;
  const dEl = document.querySelector('#drawer');
  if (!dEl) return;
  const setText = (sel, text) => dEl.querySelectorAll(sel).forEach((el) => { el.textContent = text; });
  const setHtml = (sel, html) => dEl.querySelectorAll(sel).forEach((el) => { el.innerHTML = html; });
  if (typeof draft.dnd === 'object') {
    setText('[data-out="dnd.hex"]', formatHex(encodeDnd(draft.dnd) || ''));
    const dirty = !same(draft.dnd, d.attrs.indicator_dnd);
    dEl.querySelectorAll('[data-out="dnd.dirty"]').forEach((el) => {
      el.classList.toggle('is-dirty', dirty);
      el.textContent = dirty ? '有未写入的更改' : '与设备一致';
    });
  }
  if (typeof draft.momentary === 'object') {
    const val = encodeMomentary(draft.momentary);
    setText('[data-out="momentary.hex"]', momentaryHex(val == null ? 0 : val));
    const dirty = !same(draft.momentary, d.attrs.momentary_mode);
    dEl.querySelectorAll('[data-out="momentary.dirty"]').forEach((el) => {
      el.classList.toggle('is-dirty', dirty);
      el.textContent = dirty ? '有未写入的更改' : '与设备一致';
    });
  }
  void setHtml;
}
