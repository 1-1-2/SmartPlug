/* 错误码 → 用户可读文案；统一错误对象形状 {code,message,device_id,retryable,detail,request_id}。 */
import { detailValueText } from './util.js';

export const ERROR_DEFS = {
  BAD_REQUEST: { text: '请求参数有误，请检查本次操作后重试。', retryable: false },
  DEVICE_NOT_FOUND: { text: '设备不存在，请核对 devices.json 中的设备 id。', retryable: false },
  NOT_FOUND: { text: '请求的资源不存在。', retryable: false },
  METHOD_NOT_ALLOWED: { text: '服务端不支持该操作。', retryable: false },
  CONFIG_ERROR: { text: '设备配置有误，请检查 devices.json 后重启服务。', retryable: false },
  DEVICE_DISABLED: { text: '设备在 devices.json 中已禁用（enabled: false），无法控制。', retryable: false },
  VERIFY_FAILED: { text: '指令已下发，但回读结果与指令不一致，请确认设备真实状态。', retryable: true },
  DEVICE_TIMEOUT: { text: '设备响应超时，请稍后重试。', retryable: true },
  DEVICE_OFFLINE: { text: '设备可能已断电或不在同一网段，请检查电源与网络后再试。', retryable: true },
  DISCOVERY_FAILED: { text: '局域网内没发现这台设备；路由器可能拦截了广播。直连 IP 的读取不受影响。', retryable: true },
  AUTH_FAILED: { text: '设备鉴权失败，请核对 devices.json 中该设备的 token。', retryable: false },
  COMMAND_FAILED: { text: '设备执行命令失败，请稍后重试，或检查设备是否支持该功能。', retryable: false },
  PROPERTY_NOT_SUPPORTED: { text: '这台设备不支持该属性，请核对属性清单（siid / piid）。', retryable: false },
  PROPERTY_READ_ONLY: { text: '该属性为只读，不能写入。', retryable: false },
  INVALID_PROPERTY_VALUE: { text: '属性值的类型或范围不符合清单定义，请修正后再写入。', retryable: false },
  COUNTDOWN_NOT_FOUND: { text: '这台设备当前没有服务端倒计时。', retryable: false },
  INVALID_DURATION: { text: '倒计时时长须为 1 到 86400 秒（1 分钟到 24 小时）。', retryable: false },
  INTERNAL_ERROR: { text: '服务内部错误，请稍后重试。', retryable: true },
  NETWORK: { text: '连不上服务，请确认服务正在运行、地址与网络正常。', retryable: true },
  TIMEOUT: { text: '请求超过 15 秒未完成，请稍后重试。', retryable: true },
  UNKNOWN: { text: '操作失败，请稍后重试。', retryable: true }
};

export function describeError(err) {
  const e = err || {};
  const code = String(e.code || 'UNKNOWN');
  const meta = ERROR_DEFS[code] || ERROR_DEFS.UNKNOWN;
  let text = meta.text;
  if (code === 'VERIFY_FAILED' && e.detail &&
      e.detail.expected !== undefined && e.detail.actual !== undefined) {
    text += '（期望：' + detailValueText(e.detail.expected) + '，实际：' + detailValueText(e.detail.actual) + '）';
  }
  if (code === 'INVALID_PROPERTY_VALUE' && e.detail) {
    const bits = [];
    if (e.detail.expected !== undefined) bits.push('期望：' + detailValueText(e.detail.expected));
    if (e.detail.actual !== undefined) bits.push('实际：' + detailValueText(e.detail.actual));
    if (bits.length) text += '（' + bits.join('，') + '）';
  }
  if (code === 'COMMAND_FAILED' && e.detail && e.detail.code !== undefined) {
    text += '（设备返回 code ' + detailValueText(e.detail.code) + '）';
  }
  const retryable = typeof e.retryable === 'boolean' ? e.retryable : meta.retryable;
  return {
    code,
    message: e.message ? String(e.message) : text,
    text,
    retryable,
    detail: e.detail == null ? null : e.detail,
    request_id: e.request_id == null ? null : e.request_id,
    device_id: e.device_id == null ? null : e.device_id,
    client: !!e.client
  };
}

export function errorShort(err) {
  const first = String((err && err.message) || '').split(/[，。；]/)[0];
  return (err && err.code ? err.code + ' · ' : '') + first;
}

export function makeClientError(code, deviceId, detail, message) {
  const meta = ERROR_DEFS[code] || ERROR_DEFS.UNKNOWN;
  return {
    code,
    message: message || meta.text,
    device_id: deviceId || null,
    retryable: meta.retryable,
    detail: detail == null ? null : detail,
    request_id: null,
    client: true
  };
}

export function errorEnvelopeJson(e) {
  const d = describeError(e);
  return JSON.stringify({
    code: d.code,
    message: d.message,
    device_id: d.device_id,
    retryable: d.retryable,
    detail: d.detail,
    request_id: d.request_id
  }, null, 2);
}
