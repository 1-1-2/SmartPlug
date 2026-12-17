"""api.py — API 契约层：错误映射、REST handlers、路由表与统一分发。

零第三方依赖。对外只暴露 handle()：输入方法/路径/查询/请求体/request_id，
输出 (status, payload)。HTTP 传输（线程服务、静态托管、CORS 响应头）在 server.py。

对外行为见 docs/architecture.md 与 docs/data-model.md；本模块不触碰协议层
（miio_core / plug），时间戳、串行化、定时编码仍由设备层负责。
"""
import os
import re
import time

import capabilities
import config as config_mod
import miio_core
import timer_manager

HERE = os.path.dirname(os.path.abspath(__file__))
DEFAULT_CONFIG = os.path.join(HERE, "devices.json")
DEFAULT_STATIC = os.path.join(HERE, "web")
DEFAULT_COUNTDOWNS = os.path.join(HERE, "countdowns.json")

# 契约 4.5 错误码表：(HTTP 状态码, code, 默认 message, retryable)
ERR_TABLE = {
    "BAD_REQUEST": (400, "BAD_REQUEST", "请求参数非法", False),
    "DEVICE_NOT_FOUND": (404, "DEVICE_NOT_FOUND", "设备不存在", False),
    "NOT_FOUND": (404, "NOT_FOUND", "资源不存在", False),
    "METHOD_NOT_ALLOWED": (405, "METHOD_NOT_ALLOWED", "方法不允许", False),
    "CONFIG_ERROR": (500, "CONFIG_ERROR", "服务端配置错误", False),
    "DEVICE_DISABLED": (409, "DEVICE_DISABLED", "设备已禁用", False),
    "VERIFY_FAILED": (409, "VERIFY_FAILED", "开关后状态回读不一致", True),
    "DEVICE_TIMEOUT": (504, "DEVICE_TIMEOUT", "设备响应超时", True),
    "DEVICE_OFFLINE": (503, "DEVICE_OFFLINE", "设备离线或未在局域网内发现", True),
    "DISCOVERY_FAILED": (503, "DISCOVERY_FAILED", "未在局域网内发现设备", True),
    "AUTH_FAILED": (502, "AUTH_FAILED", "设备认证失败，请检查 token 配置", False),
    "COMMAND_FAILED": (502, "COMMAND_FAILED", "设备命令执行失败", False),
    "PROPERTY_NOT_SUPPORTED": (400, "PROPERTY_NOT_SUPPORTED", "属性不在本地可执行清单中", False),
    "PROPERTY_READ_ONLY": (409, "PROPERTY_READ_ONLY", "该属性为只读，不可设置", False),
    "INVALID_PROPERTY_VALUE": (400, "INVALID_PROPERTY_VALUE", "属性值类型或范围非法", False),
    "COUNTDOWN_NOT_FOUND": (404, "COUNTDOWN_NOT_FOUND", "该设备没有倒计时任务", False),
    "INVALID_DURATION": (400, "INVALID_DURATION", "倒计时时长须为 1..86400 秒", False),
    "INTERNAL_ERROR": (500, "INTERNAL_ERROR", "服务端内部错误", True),
}


class ApiError(Exception):
    """应用错误：携带 code / 可选 message 覆盖 / 可选 detail。"""

    def __init__(self, code, message=None, device_id=None, detail=None):
        super().__init__(message or ERR_TABLE.get(code, ERR_TABLE["INTERNAL_ERROR"])[2])
        self.code = code
        self.message = message or ERR_TABLE.get(code, ERR_TABLE["INTERNAL_ERROR"])[2]
        self.device_id = device_id
        self.detail = detail

    def to_payload(self, request_id):
        status = ERR_TABLE.get(self.code, ERR_TABLE["INTERNAL_ERROR"])[0]
        retryable = ERR_TABLE.get(self.code, ERR_TABLE["INTERNAL_ERROR"])[3]
        err = {
            "code": self.code,
            "message": self.message,
            "device_id": self.device_id,
            "retryable": retryable,
        }
        if self.detail is not None:
            err["detail"] = self.detail
        return status, {"error": err, "request_id": request_id}


def _map_exception(exc, device_id=None):
    """把底层异常映射为 ApiError（契约 4.5 / 7）。"""
    if isinstance(exc, ApiError):
        return exc
    if isinstance(exc, capabilities.PropertyError):
        return ApiError(exc.code, exc.message, None, exc.detail)
    if isinstance(exc, config_mod.ConfigError):
        return ApiError("CONFIG_ERROR", str(exc), device_id)
    if isinstance(exc, miio_core.AuthError):
        return ApiError("AUTH_FAILED", None, device_id)
    if isinstance(exc, miio_core.DeviceOfflineError):
        return ApiError("DEVICE_OFFLINE", str(exc), device_id)
    if isinstance(exc, miio_core.VerificationError):
        return ApiError(
            "VERIFY_FAILED", str(exc), device_id,
            detail={"expected": exc.expected, "actual": exc.actual},
        )
    if isinstance(exc, miio_core.NetworkError):
        return ApiError("DEVICE_TIMEOUT", str(exc), device_id)
    if isinstance(exc, miio_core.CommandError):
        return ApiError("COMMAND_FAILED", str(exc), device_id)
    # 未预期异常：不吐堆栈
    return ApiError("INTERNAL_ERROR", "服务端内部错误", device_id)

# ---------- 业务处理（返回 (status, dict)） ----------

def h_health(ctx, params, query, body):
    return 200, {
        "status": "ok",
        "device_count": len(ctx.store.devices()),
        "version": 1,
        "countdown_active": ctx.timer_manager.active_count() if ctx.timer_manager else 0,
    }


def h_list_devices(ctx, params, query, body):
    include_disabled = query.get("include_disabled", ["false"])[0].lower() in ("1", "true", "yes")
    devices = [d for d in ctx.store.devices() if include_disabled or d.get("enabled", True)]
    return 200, {"devices": [config_mod.public_device(d) for d in devices]}


def h_get_device(ctx, params, query, body):
    d = ctx.store.find(params["id"])
    if d is None:
        raise ApiError("DEVICE_NOT_FOUND", "设备不存在：%s" % params["id"], params["id"])
    return 200, config_mod.public_device(d)


def _require_device(ctx, device_id):
    d = ctx.store.find(device_id)
    if d is None:
        raise ApiError("DEVICE_NOT_FOUND", "设备不存在：%s" % device_id, device_id)
    return d


def _require_enabled(ctx, device_id):
    d = _require_device(ctx, device_id)
    if not d.get("enabled", True):
        raise ApiError("DEVICE_DISABLED", "设备已禁用：%s" % device_id, device_id)
    return d


def _parse_power(value):
    """power 入参：'on'/'off' 或布尔；兼容 'true'/'false'/'1'/'0'。"""
    if isinstance(value, bool):
        return value
    if isinstance(value, str):
        v = value.strip().lower()
        if v in ("on", "true", "1"):
            return True
        if v in ("off", "false", "0"):
            return False
    raise ApiError("BAD_REQUEST", "power 必须是 on/off 或布尔值")


def h_get_state(ctx, params, query, body):
    d = _require_enabled(ctx, params["id"])
    power, mode, used_ip = miio_core.get_state(d)
    return 200, {
        "id": d["id"],
        "power": "on" if power else "off",
        "mode": mode,
        "reachable": True,
        "ip": used_ip,
        "checked_at": _now_iso(),
    }


def h_set_state(ctx, params, query, body):
    d = _require_enabled(ctx, params["id"])
    if "power" not in body:
        raise ApiError("BAD_REQUEST", "缺少必填字段 power", d["id"])
    target = _parse_power(body["power"])
    verify = d["verify"]
    qv = query.get("verify", [None])[0]
    if qv is not None:
        if qv.lower() not in ("true", "false", "1", "0"):
            raise ApiError("BAD_REQUEST", "verify 查询参数必须是 true/false", d["id"])
        verify = qv.lower() in ("true", "1")
    actual, mode, used_ip = miio_core.set_state(d, target, verify=verify)
    return 200, {
        "id": d["id"],
        "power": "on" if actual else "off",
        "mode": mode,
        "verified": verify,
        "ip": used_ip,
    }


def h_toggle(ctx, params, query, body):
    d = _require_enabled(ctx, params["id"])
    qv = query.get("verify", [None])[0]
    verify = d["verify"] if qv is None else (qv.lower() in ("true", "1"))
    actual, mode, used_ip = miio_core.toggle(d, verify=verify)
    return 200, {
        "id": d["id"],
        "power": "on" if actual else "off",
        "mode": mode,
        "verified": verify,
        "ip": used_ip,
    }


def h_refresh(ctx, params, query, body):
    d = _require_device(ctx, params["id"])
    discovered, configured, _found = miio_core.refresh(d)
    if discovered is None:
        raise ApiError(
            "DISCOVERY_FAILED",
            "未在局域网内发现 DID=%s 的设备" % d["did"],
            d["id"],
        )
    return 200, {
        "id": d["id"],
        "did": d["did"],
        "configured_ip": configured,
        "discovered_ip": discovered,
        "changed": configured != discovered,
        "apply_hint": "如需持久化，请用 PATCH /api/devices/%s 或手工编辑 devices.json" % d["id"],
    }


def h_discover(ctx, params, query, body):
    d = ctx.store.devices()[0]
    found = miio_core.discover(d)
    items = [{"did": int(did), "ip": ip} for did, ip in sorted(found.items())]
    return 200, {"devices": items}


def h_patch_device(ctx, params, query, body):
    d = _require_device(ctx, params["id"])
    if "ip" not in body:
        raise ApiError("BAD_REQUEST", "缺少必填字段 ip", d["id"])
    updated = ctx.store.set_ip(d["id"], body["ip"])
    if updated is None:
        raise ApiError("DEVICE_NOT_FOUND", "设备不存在：%s" % params["id"], params["id"])
    return 200, updated


# ---------- 属性读写 / 倒计时 handlers ----------

def _parse_items_query(raw):
    """?items=2/2,4/1 → item 列表；省略则读清单全部属性。"""
    if raw is None:
        return [
            {"siid": p["siid"], "piid": p["piid"]}
            for p in capabilities.PROPERTIES
        ]
    items = []
    for token in raw.split(","):
        m = re.match(r"^([0-9]+)/([0-9]+)$", token.strip())
        if not m:
            raise ApiError("BAD_REQUEST", "items 格式非法（应为 siid/piid，逗号分隔）：%s" % token)
        items.append({"siid": int(m.group(1)), "piid": int(m.group(2))})
    return items


def h_list_properties(ctx, params, query, body):
    """GET /api/capabilities/properties —— 静态清单元数据，不访问设备。"""
    return 200, capabilities.list_capabilities()


def h_get_properties(ctx, params, query, body):
    """GET /api/devices/{id}/properties —— 一条 get_properties 批量读。"""
    d = _require_enabled(ctx, params["id"])
    items = capabilities.resolve_items(_parse_items_query(query.get("items", [None])[0]))
    values, mode, used_ip = miio_core.get_properties(d, items)
    return 200, {
        "id": d["id"],
        "mode": mode,
        "ip": used_ip,
        "values": values,
        "checked_at": _now_iso(),
    }


def h_set_properties(ctx, params, query, body):
    """PUT /api/devices/{id}/properties —— 先全量校验，再一条 set_properties。"""
    d = _require_enabled(ctx, params["id"])
    has_items = "items" in body
    has_single = any(k in body for k in ("siid", "piid", "value"))
    if has_items and has_single:
        raise ApiError("BAD_REQUEST", "items 与顶层 siid/piid/value 不可同时给出", d["id"])
    if has_items:
        raw_items = body["items"]
        if not isinstance(raw_items, list) or not raw_items:
            raise ApiError("BAD_REQUEST", "items 必须是非空数组", d["id"])
    else:
        if not all(k in body for k in ("siid", "piid", "value")):
            raise ApiError("BAD_REQUEST", "缺少 siid/piid/value 或 items", d["id"])
        raw_items = [{"siid": body["siid"], "piid": body["piid"], "value": body["value"]}]

    verify = False  # 属性写默认不回读，与 /state 默认 true 不同
    qv = query.get("verify", [None])[0]
    if qv is not None:
        if qv.lower() not in ("true", "false", "1", "0"):
            raise ApiError("BAD_REQUEST", "verify 查询参数必须是 true/false", d["id"])
        verify = qv.lower() in ("true", "1")

    items = capabilities.validate_items(raw_items)  # 任一失败则整单拒绝，一项都不下发
    results, mode, _used_ip = miio_core.set_properties(d, items, verify=verify)
    return 200, {"id": d["id"], "mode": mode, "results": results}


def _parse_duration(body):
    """duration_seconds 优先；duration_minutes 换算 60 倍；越界/非整数 → INVALID_DURATION。"""
    if "duration_seconds" in body:
        value = body["duration_seconds"]
    elif "duration_minutes" in body:
        minutes = body["duration_minutes"]
        if not isinstance(minutes, int) or isinstance(minutes, bool):
            raise ApiError("INVALID_DURATION", "duration_minutes 必须是整数")
        value = minutes * 60
    else:
        raise ApiError("BAD_REQUEST", "缺少 duration_seconds 或 duration_minutes")
    if not isinstance(value, int) or isinstance(value, bool) or not (
            timer_manager.MIN_DURATION <= value <= timer_manager.MAX_DURATION):
        raise ApiError("INVALID_DURATION", "倒计时时长须为 1..86400 秒")
    return value


def h_create_countdown(ctx, params, query, body):
    """POST /api/devices/{id}/countdown —— 新建/覆盖该设备的活动倒计时。"""
    d = _require_enabled(ctx, params["id"])
    duration = _parse_duration(body)
    action = body.get("action", "off")
    if action != "off":
        raise ApiError("BAD_REQUEST", "action 当前仅支持 off", d["id"])
    return 200, ctx.timer_manager.create(d["id"], duration, action)


def h_get_countdown(ctx, params, query, body):
    """GET /api/devices/{id}/countdown —— 最近一条任务（含终态）。"""
    d = _require_device(ctx, params["id"])
    task = ctx.timer_manager.get_for_device(d["id"])
    if task is None:
        raise ApiError("COUNTDOWN_NOT_FOUND", "该设备没有倒计时任务", d["id"])
    return 200, task


def h_cancel_countdown(ctx, params, query, body):
    """DELETE /api/devices/{id}/countdown —— 幂等取消。"""
    d = _require_device(ctx, params["id"])
    cancelled, countdown_id, status = ctx.timer_manager.cancel(d["id"])
    return 200, {
        "id": d["id"],
        "cancelled": cancelled,
        "countdown_id": countdown_id,
        "status": status,
    }


def h_list_countdowns(ctx, params, query, body):
    """GET /api/countdowns —— 列出任务，附服务端 now_ts 供前端校准。"""
    active_only = query.get("active_only", ["false"])[0].lower() in ("1", "true", "yes")
    return 200, {
        "countdowns": ctx.timer_manager.list(active_only=active_only),
        "now_ts": int(time.time()),
    }


# 路由表：(method, 正则, handler)
ROUTES = [
    ("GET", re.compile(r"^/api/health$"), h_health),
    ("GET", re.compile(r"^/api/devices$"), h_list_devices),
    ("GET", re.compile(r"^/api/discover$"), h_discover),
    ("GET", re.compile(r"^/api/devices/(?P<id>[^/]+)/state$"), h_get_state),
    ("PUT", re.compile(r"^/api/devices/(?P<id>[^/]+)/state$"), h_set_state),
    ("POST", re.compile(r"^/api/devices/(?P<id>[^/]+)/toggle$"), h_toggle),
    ("POST", re.compile(r"^/api/devices/(?P<id>[^/]+)/refresh$"), h_refresh),
    ("PATCH", re.compile(r"^/api/devices/(?P<id>[^/]+)$"), h_patch_device),
    ("GET", re.compile(r"^/api/devices/(?P<id>[^/]+)$"), h_get_device),
    # 属性读写与倒计时路由
    ("GET", re.compile(r"^/api/capabilities/properties$"), h_list_properties),
    ("GET", re.compile(r"^/api/devices/(?P<id>[^/]+)/properties$"), h_get_properties),
    ("PUT", re.compile(r"^/api/devices/(?P<id>[^/]+)/properties$"), h_set_properties),
    ("POST", re.compile(r"^/api/devices/(?P<id>[^/]+)/countdown$"), h_create_countdown),
    ("GET", re.compile(r"^/api/devices/(?P<id>[^/]+)/countdown$"), h_get_countdown),
    ("DELETE", re.compile(r"^/api/devices/(?P<id>[^/]+)/countdown$"), h_cancel_countdown),
    ("GET", re.compile(r"^/api/countdowns$"), h_list_countdowns),
]


def _now_iso():
    from datetime import datetime, timezone
    return datetime.now(timezone.utc).astimezone().isoformat(timespec="seconds")


class AppContext:
    """应用上下文：持有配置存储、静态目录与倒计时服务（不含设备运行态缓存）。"""

    def __init__(self, store, static_dir, timer_manager=None):
        self.store = store
        self.static_dir = os.path.abspath(static_dir)
        self.timer_manager = timer_manager


def handle(ctx, method, path, query, body, request_id):
    """统一分发 /api/... 请求。返回 (status, payload)。

    ApiError 与未预期异常在此映射为标准错误结构；throw 不外泄。
    非 /api 路径返回 NOT_FOUND。CORS 响应头由传输层按 ctx.cors_origin 添加。
    """
    if not path.startswith("/api/"):
        err = ApiError("NOT_FOUND", "接口不存在：%s" % path)
        return err.to_payload(request_id)
    handler = None
    params = {}
    matched_path = False
    for hmethod, regex, fn in ROUTES:
        m = regex.match(path)
        if m:
            matched_path = True
            if hmethod == method:
                handler = fn
                params = m.groupdict()
                break
    try:
        if handler is None:
            if matched_path:
                raise ApiError("METHOD_NOT_ALLOWED")
            raise ApiError("NOT_FOUND", "接口不存在：%s" % path)
        status, payload = handler(ctx, params, query, body)
        if "request_id" not in payload:
            payload["request_id"] = request_id
        return status, payload
    except Exception as exc:
        return map_error_payload(exc, request_id)


def map_error_payload(exc, request_id):
    """公开入口：把任意异常映射为标准错误 payload，供传输层兜底使用。"""
    return _map_exception(exc).to_payload(request_id)
