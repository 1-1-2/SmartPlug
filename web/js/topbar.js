/* 顶栏与页头摘要：服务状态、模式切换、扩展时间轴速览、记录数。 */
import { state, devices, isActiveCountdown } from './state.js';
import { $, $$, esc } from './util.js';
import { historyCount } from './history.js';

export function renderTopbar() {
  const count = $('#historyCount');
  if (count) count.textContent = String(historyCount());

  const refreshBtn = $('#refreshAll');
  if (refreshBtn) {
    const busy = state.refreshingAll;
    refreshBtn.disabled = busy;
    refreshBtn.setAttribute('aria-busy', busy ? 'true' : 'false');
    refreshBtn.innerHTML = (busy ? '<span class="spinner" aria-hidden="true"></span>刷新中…' : '刷新全部');
  }

  const enabled = devices.filter((d) => d.enabled);
  const offline = enabled.filter((d) => d.online === false).length;
  const activeCds = devices.filter((d) => d.enabled && isActiveCountdown(d.countdown)).length;
  const narrow = window.innerWidth < 720;
  const service = $('#serviceText');
  const pulse = $('.topbar .pulse');
  if (state.health.ok === false) {
    if (service) service.textContent = narrow ? '服务不可用' : ('服务不可用 · ' + (state.health.error || '请检查服务是否在运行'));
    if (pulse) pulse.className = 'pulse pulse--bad';
  } else if (state.health.ok === true) {
    let text = '服务正常';
    if (!state.devicesLoading) {
      if (narrow) {
        text += ' · ' + devices.length + ' 台';
        if (offline) text += ' · ' + offline + ' 离线';
        if (activeCds) text += ' · ' + activeCds + ' 定时';
      } else {
        text += ' · ' + devices.length + ' 台设备';
        if (offline) text += ' · ' + offline + ' 台离线';
        if (activeCds) text += ' · ' + activeCds + ' 个倒计时';
      }
    }
    if (service) service.textContent = text;
    if (pulse) pulse.className = 'pulse' + (offline ? ' pulse--warn' : '');
  } else if (service) {
    service.textContent = '正在检查服务…';
  }

  const summary = $('#summaryText');
  if (summary) {
    const counts = { on: 0, off: 0, unknown: 0, disabled: 0 };
    devices.forEach((d) => { counts[statusKey(d)] += 1; });
    if (state.devicesLoading && !devices.length) {
      summary.textContent = '正在读取设备清单…';
    } else if (state.devicesError) {
      summary.textContent = '设备清单读取失败';
    } else {
      summary.textContent = devices.length + ' 台设备 · 已开启 ' + counts.on + ' · 已关闭 ' + counts.off +
        ' · 状态未知 ' + counts.unknown + (counts.disabled ? ' · 已禁用 ' + counts.disabled : '') +
        (offline ? ' · 离线 ' + offline : '');
    }
  }

  const tlBtn = $('#topbarTimeline');
  if (tlBtn) {
    const inBoard = state.view === 'board';
    const label = inBoard ? '切换到插座墙' : '切换到看板';
    tlBtn.textContent = label;
    tlBtn.setAttribute('aria-label', label);
    tlBtn.setAttribute('aria-pressed', inBoard ? 'true' : 'false');
    tlBtn.title = inBoard ? '切回插座墙（卡片墙）' : '切到看板（全屏时间轴）';
  }
  const expandBtn = $('#topbarExpand');
  if (expandBtn) {
    expandBtn.setAttribute('aria-checked', state.timeline.expanded ? 'true' : 'false');
    const label = expandBtn.querySelector('b');
    if (label) label.textContent = state.timeline.expanded ? '开' : '关';
    expandBtn.title = state.timeline.expanded ? '每张卡的小时间轴已展开；再点一次收起' : '展开每张卡的小时间轴';
  }
}

function statusKey(d) {
  if (!d.enabled) return 'disabled';
  return (d.power === 'on' || d.power === 'off') ? d.power : 'unknown';
}

/* 供事件处理与调试使用 */
export function topbarLabel() {
  const s = $('#serviceText');
  return s ? s.textContent : '';
}
