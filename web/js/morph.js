/* 模式切换的变形过渡：设备按 id 配对，从卡片矩形飞到泳道矩形（代理牌）。 */
import { deviceById, statusOf, STATUS_TEXT } from './state.js';
import { esc } from './util.js';

let morphRun = 0;

export function deviceElsFor(view) {
  const scope = view === 'board' ? '#boardPage' : '#deviceGrid';
  const sel = view === 'board' ? '.lane[data-device]' : '.card[data-device-id]';
  const map = {};
  document.querySelectorAll(scope + ' ' + sel).forEach((el) => {
    const id = el.dataset.device || el.dataset.deviceId;
    if (id) map[id] = el;
  });
  return map;
}

export function rectMap(map) {
  const out = {};
  Object.keys(map).forEach((id) => {
    const r = map[id].getBoundingClientRect();
    out[id] = { left: r.left, top: r.top, width: r.width, height: r.height };
  });
  return out;
}

export function clearMorph() {
  morphRun += 1;
  document.body.classList.remove('morphing');
  document.querySelectorAll('.morphplate').forEach((p) => p.remove());
  ['#boardPage', '#main'].forEach((sel) => {
    const el = document.querySelector(sel);
    if (el) {
      el.classList.remove('view-reveal');
      el.style.transition = '';
      el.style.opacity = '';
    }
  });
}

export function captureRects(view) {
  return rectMap(deviceElsFor(view));
}

export function runSwitchMorph(srcRects, nextView, done) {
  const dstRects = rectMap(deviceElsFor(nextView));
  const ids = Object.keys(srcRects);
  if (!ids.length) { if (done) done([]); return; }
  const plates = [];
  let left = ids.length;
  const reduce = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  ids.forEach((id, i) => {
    const dev = deviceById(id);
    const s = srcRects[id];
    const t = dstRects[id] || null;
    const end = t || { left: s.left + 30, top: s.top, width: s.width, height: s.height };
    const plate = document.createElement('div');
    plate.className = 'morphplate';
    plate.setAttribute('data-state', dev ? statusOf(dev) : 'unknown');
    plate.setAttribute('aria-hidden', 'true');
    plate.style.left = s.left + 'px';
    plate.style.top = s.top + 'px';
    plate.style.width = s.width + 'px';
    plate.style.height = s.height + 'px';
    plate.innerHTML = '<span class="morphplate__name">' + esc(dev ? dev.name : id) + '</span>' +
      '<span class="morphplate__meta">' + esc(dev ? (STATUS_TEXT[statusOf(dev)] + ' · ' + (dev.enabled ? (dev.ip || '自动发现') : 'enabled: false')) : '') + '</span>';
    document.body.appendChild(plate);
    plates.push(plate);
    let anim = null;
    if (!reduce) {
      try {
        anim = plate.animate([
          { left: s.left + 'px', top: s.top + 'px', width: s.width + 'px', height: s.height + 'px', opacity: 1 },
          { left: end.left + 'px', top: end.top + 'px', width: end.width + 'px', height: end.height + 'px', opacity: t ? 1 : 0 }
        ], { duration: 480, delay: i * 45, easing: 'cubic-bezier(.22,.8,.24,1)', fill: 'both' });
      } catch (err) { anim = null; }
    }
    const settle = () => {
      plate.style.left = end.left + 'px';
      plate.style.top = end.top + 'px';
      plate.style.width = end.width + 'px';
      plate.style.height = end.height + 'px';
      plate.style.opacity = t ? '1' : '0';
      if (anim) { try { anim.cancel(); } catch (err2) { /* ignore */ } }
      left -= 1;
      if (left === 0 && done) done(plates);
    };
    if (reduce) settle();
    else if (anim && anim.finished && anim.finished.then) anim.finished.then(settle, settle);
    else setTimeout(settle, 480 + i * 45 + 60);
  });
}

export function revealIncoming(nextView, run) {
  if (run !== morphRun) return;
  document.body.classList.remove('morphing');
  const incoming = nextView === 'board' ? document.querySelector('#boardPage') : document.querySelector('#main');
  if (incoming) {
    incoming.classList.add('view-reveal');
    setTimeout(() => incoming.classList.remove('view-reveal'), 260);
  }
  document.querySelectorAll('.morphplate').forEach((p) => {
    p.style.transition = 'opacity .18s ease-out';
    p.style.opacity = '0';
  });
  setTimeout(() => { document.querySelectorAll('.morphplate').forEach((p) => p.remove()); }, 220);
}

export function currentMorphRun() { return morphRun; }
