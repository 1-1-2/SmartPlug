/* 本机弹窗：发现设备与刷新 IP、本机设置、本机操作记录（看板/墙两种模式都可用）。 */
import { state, devices, findProp } from './state.js';
import { $, esc, icon, formatDuration } from './util.js';
import { describeError } from './errors.js';
import { historyPanelHtml } from './drawer.js';
import { scanNetwork, setPollSeconds } from './actions.js';

function discoverBodyHtml() {
  const phase = state.discover.phase;
  const scanning = phase === 'scanning';
  const configured = devices.map((d) => {
    const busy = !!state.discover.refreshing[d.id];
    return '<li class="found__item">' +
      '<div><strong>' + esc(d.name) + '</strong><span class="found__sub">' + esc(d.id) + ' · DID ' + esc(d.did) + (d.model ? ' · ' + esc(d.model) : '') + '</span></div>' +
      '<div class="found__ip mono">' + esc(d.ip || '自动发现') + '</div>' +
      (d.enabled ? '' : '<span class="tag tag--stop">已禁用</span>') +
      '<button class="btn btn--small" type="button" data-action="refresh-ip" data-device="' + esc(d.id) + '" data-focus="discover-refresh-' + esc(d.id) + '"' + (busy || d.busy || !d.enabled ? ' disabled' : '') + '>' +
        (busy ? '刷新中…' : '刷新 IP') + '</button>' +
      '</li>';
  }).join('');

  let resultsHtml = '';
  if (scanning) {
    resultsHtml = '<div class="scanning" role="status" aria-live="polite">' +
      '<div class="scanbar" aria-hidden="true"><span></span></div>' +
      '<p>正在局域网内发现设备…（UDP 广播，通常几秒内返回）</p></div>';
  } else if (state.discover.error) {
    const e = describeError(state.discover.error);
    resultsHtml = '<div class="list-error" role="alert"><strong>扫描失败 · ' + esc(e.code) + '</strong><p>' + esc(e.text) + '</p>' +
      '<button class="btn btn--small" type="button" data-action="discover-scan" data-focus="discover-scan-retry">重试扫描</button></div>';
  } else if (Array.isArray(state.discover.results)) {
    const list = state.discover.results;
    if (!list.length) {
      resultsHtml = '<p class="empty">这次扫描没有发现任何设备。<br>部分路由器会拦截 UDP 广播；直连 IP 的读取与开关不受影响。</p>';
    } else {
      resultsHtml = '<ul class="found">' + list.map((item) => {
        const hit = devices.find((d) => String(d.did) === String(item.did));
        return '<li class="found__item' + (hit ? '' : ' found__item--new') + '">' +
          '<div><strong>' + esc(hit ? hit.name : '未配置的设备') + '</strong><span class="found__sub">DID ' + esc(item.did) + '</span></div>' +
          '<div class="found__ip mono">' + esc(item.ip) + '</div>' +
          '<span class="tag ' + (hit ? 'tag--ok' : 'tag--lock') + '">' + (hit ? '已在清单' : '未在 devices.json') + '</span>' +
          '</li>';
      }).join('') + '</ul>' +
      '<p class="hint">扫描结果只读，不会修改 devices.json。新设备请在 devices.json 的 devices 里追加一条（含 token）后重启服务。</p>';
    }
  }

  const refreshed = devices.filter((d) => d.lastRefresh).map((d) =>
    '<li class="found__item found__item--new">' +
      '<div><strong>' + esc(d.name) + '</strong><span class="found__sub">刷新 IP 结果</span></div>' +
      '<div class="found__ip">' + esc(d.lastRefresh.text || '') + '</div>' +
    '</li>').join('');

  return '' +
    '<p class="lead">扫描只返回局域网内设备的 IP 与设备标识（DID）；凭证仍以 <code>devices.json</code> 为准。刷新 IP 只探测并回显结果，<strong>不会写回配置</strong>。</p>' +
    '<div class="modal__actions">' +
      '<button class="btn btn--small btn--primary" type="button" data-action="discover-scan" data-focus="discover-scan"' + (scanning ? ' disabled' : '') + '>' + icon('wifi') + (scanning ? '扫描中…' : '扫描局域网') + '</button>' +
      '<span class="hint">扫描依赖设备应答 UDP 广播；个别路由器会丢弃广播包。</span>' +
    '</div>' +
    resultsHtml +
    '<section aria-labelledby="discoverConfigured"><h3 id="discoverConfigured" class="modal__subtitle">已配置的设备</h3>' +
      (configured ? '<ul class="found">' + configured + '</ul>' : '<p class="empty">devices.json 里还没有设备。</p>') +
    '</section>' +
    (refreshed ? '<section><h3 class="modal__subtitle">最近刷新结果</h3><ul class="found">' + refreshed + '</ul></section>' : '') +
    '<p class="hint">若发现新 IP：手工编辑 devices.json 中对应设备的 ip 字段并重启服务，或按 API 文档调用 PATCH /api/devices/{id}（会原子写回配置）。刷新接口本身不会改配置。</p>';
}

function settingsBodyHtml() {
  const options = [
    { v: 10, t: '每 10 秒' }, { v: 30, t: '每 30 秒' }, { v: 60, t: '每 60 秒' }, { v: 0, t: '关闭自动刷新' }
  ].map((o) => '<option value="' + o.v + '"' + (state.pollSeconds === o.v ? ' selected' : '') + '>' + o.t + '</option>').join('');
  return '' +
    '<p class="lead">本机设置只保存在这台浏览器（localStorage），不影响服务端和其他设备。</p>' +
    '<label class="field" for="pollSelect">状态自动刷新间隔' +
      '<select id="pollSelect" aria-label="状态自动刷新间隔" data-setting="poll" data-focus="poll-select">' + options + '</select>' +
    '</label>' +
    '<p class="hint">只刷新每台插座的通断状态（回读），用来发现物理按键造成的变化；不会覆盖你正在做的操作，也不会写入设备。页面在后台时暂停轮询，回到页面会立即刷新一次。</p>' +
    '<div class="modal__actions">' +
      '<button class="btn btn--small btn--ghost" type="button" data-action="resync-clock" data-focus="settings-resync">' + icon('refresh') + '立即按服务端时间对时</button>' +
      '<span class="hint">倒计时每 30 秒自动向服务端校准一次。</span>' +
    '</div>' +
    '<section><h3 class="modal__subtitle">本机数据</h3>' +
      '<p class="hint">操作历史保存在浏览器 localStorage（上限 200 条，可清空）；设备清单与凭证始终来自服务端 devices.json，前端不缓存 token。</p>' +
    '</section>';
}

function renderDiscover() {
  const body = $('#discoverBody');
  if (body) body.innerHTML = discoverBodyHtml();
}
function renderSettings() {
  const body = $('#settingsBody');
  if (body) body.innerHTML = settingsBodyHtml();
}
function renderHistory() {
  const body = $('#historyBody');
  if (body) body.innerHTML = historyPanelHtml(null, true);
}

export function renderOpenDialogs() {
  const d1 = $('#discoverDialog');
  if (d1 && d1.open) renderDiscover();
  const d2 = $('#settingsDialog');
  if (d2 && d2.open) renderSettings();
  const d3 = $('#historyDialog');
  if (d3 && d3.open) renderHistory();
}

export function openDiscoverDialog() {
  const dlg = $('#discoverDialog');
  if (!dlg || dlg.open) return;
  renderDiscover();
  dlg.showModal();
  const btn = $('[data-focus="discover-close"]', dlg);
  if (btn) btn.focus({ preventScroll: true });
}

export function openSettingsDialog() {
  const dlg = $('#settingsDialog');
  if (!dlg || dlg.open) return;
  renderSettings();
  dlg.showModal();
  const sel = $('#pollSelect', dlg);
  if (sel) sel.focus({ preventScroll: true });
}

export function closeDialog(id) {
  const dlg = document.getElementById(id);
  if (dlg && dlg.open) dlg.close();
}
