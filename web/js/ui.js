/* 轻提示、读屏播报、焦点保持。 */
import { $, icon, prefersReduced } from './util.js';

export function announce(text) {
  const el = $('#srStatus');
  if (el) el.textContent = text;
}

export function captureFocus() {
  const ae = document.activeElement;
  return ae && ae.dataset && ae.dataset.focus ? ae.dataset.focus : null;
}

export function restoreFocus(key) {
  if (!key) return false;
  const sel = '[data-focus="' + String(key).replace(/["\\]/g, '\\$&') + '"]';
  const el = document.querySelector(sel);
  if (el && !el.disabled && el.getClientRects().length) {
    el.focus({ preventScroll: true });
    return true;
  }
  return false;
}

export function focusEl(selector) {
  const el = typeof selector === 'string' ? document.querySelector(selector) : selector;
  if (el && !el.disabled) el.focus({ preventScroll: true });
}

export function toast(message, kind, duration) {
  const host = $('#toasts');
  if (!host) return;
  const el = document.createElement('div');
  el.className = 'toast' + (kind ? ' toast--' + kind : '');
  el.setAttribute('role', kind === 'error' ? 'alert' : 'status');
  const ic = document.createElement('span');
  ic.className = 'toast__icon';
  ic.innerHTML = icon(kind === 'ok' ? 'check' : kind === 'error' || kind === 'warn' ? 'alert' : 'power');
  const text = document.createElement('span');
  text.className = 'toast__text';
  text.textContent = String(message == null ? '' : message);
  const close = document.createElement('button');
  close.type = 'button';
  close.className = 'toast__close';
  close.setAttribute('aria-label', '关闭提示');
  close.textContent = '×';
  close.addEventListener('click', () => dismiss());
  el.appendChild(ic);
  el.appendChild(text);
  el.appendChild(close);
  host.appendChild(el);

  let gone = false;
  const ttl = duration || (kind === 'error' ? 7000 : 3600);
  const timer = setTimeout(dismiss, ttl);
  function dismiss() {
    if (gone) return;
    gone = true;
    clearTimeout(timer);
    el.classList.add('toast--leaving');
    setTimeout(() => { if (el.parentNode) el.parentNode.removeChild(el); }, prefersReduced() ? 0 : 220);
  }
}

/* 把任意错误变成一行可读提示（用于 toast） */
export function toastError(desc, prefix) {
  toast((prefix ? prefix + '：' : '') + desc.text, 'error', 7000);
}
