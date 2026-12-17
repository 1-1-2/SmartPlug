/* 统一请求：同源 /api/...、15 秒超时、JSON、契约错误归一化。 */
export const FETCH_TIMEOUT_MS = 15000;

const STATUS_FALLBACK = {
  400: 'BAD_REQUEST',
  404: 'NOT_FOUND',
  405: 'METHOD_NOT_ALLOWED',
  409: 'INTERNAL_ERROR',
  500: 'INTERNAL_ERROR'
};

export function enc(id) {
  return encodeURIComponent(String(id));
}

export function qs(params) {
  const parts = [];
  Object.keys(params || {}).forEach((k) => {
    const v = params[k];
    if (v === undefined || v === null) return;
    parts.push(encodeURIComponent(k) + '=' + encodeURIComponent(String(v)));
  });
  return parts.length ? '?' + parts.join('&') : '';
}

export async function api(path, options) {
  const opts = options || {};
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
  const init = {
    method: opts.method || 'GET',
    headers: { 'Content-Type': 'application/json' },
    signal: controller.signal
  };
  if (opts.body !== undefined) init.body = JSON.stringify(opts.body);
  let response;
  try {
    response = await fetch(path, init);
  } catch (err) {
    clearTimeout(timer);
    if (err && (err.name === 'AbortError' || err.code === 'TIMEOUT')) {
      throw { code: 'TIMEOUT', message: '请求超时', retryable: true, detail: { method: init.method, path }, request_id: null };
    }
    throw { code: 'NETWORK', message: '网络请求失败', retryable: true, detail: { method: init.method, path }, request_id: null };
  }
  clearTimeout(timer);
  let payload = null;
  try { payload = await response.json(); } catch (e) { payload = null; }
  if (!response.ok || (payload && payload.error)) {
    const bodyError = payload && payload.error;
    const requestId = payload && payload.request_id != null ? payload.request_id : null;
    if (bodyError && bodyError.code) {
      throw {
        code: bodyError.code,
        message: bodyError.message || bodyError.code,
        device_id: bodyError.device_id == null ? null : bodyError.device_id,
        retryable: typeof bodyError.retryable === 'boolean' ? bodyError.retryable : undefined,
        detail: bodyError.detail == null ? null : bodyError.detail,
        request_id: requestId
      };
    }
    throw {
      code: STATUS_FALLBACK[response.status] || 'INTERNAL_ERROR',
      message: 'HTTP ' + response.status,
      retryable: true,
      detail: null,
      request_id: requestId
    };
  }
  return payload;
}
