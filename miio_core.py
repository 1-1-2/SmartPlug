#!/usr/bin/env python3
"""miio_core.py — 协议适配层：复用 plug.py 的 miio 纯函数，提供无全局状态的命令接口。

设计要点（对照契约 2.3 / 7.4）：
- 直接复用 plug.py 的纯函数（build_hello / build_packet / parse_response /
  udp_transaction / encrypt_payload / discover / 四类异常），字节级一致。
- 彻底消除 plug.py 的模块级 _device_ts：每条命令在函数内完成 hello→发包，
  设备时间戳作为局部变量传递，天然支持多设备并发、互不串包。
- req_id 用线程安全的单调计数器生成，避免 time.time()*1000 并发碰撞。
- 按设备 id 的 threading.Lock 仅在写路径（set/toggle）串行化，防止读改写竞态。
  Lock 是并发控制原语，不是持久化状态，不破坏无状态语义。
- 若设备 IP 直连失败，按 DID 广播发现在「本次请求内」自愈：返回使用中的 IP，
  但不写回配置文件（持久化交给显式 PATCH 接口）。
"""

import itertools
import threading
import time

import plug

# 复用 plug 的异常类，向上原样抛出，由 server 层统一映射到 HTTP 错误码
NetworkError = plug.NetworkError
AuthError = plug.AuthError
CommandError = plug.CommandError
PlugError = plug.PlugError


class DeviceOfflineError(NetworkError):
    """直连失败且按 DID 也未在局域网内发现设备（映射 DEVICE_OFFLINE 503）。"""

    def __init__(self, message, did=None, responses=0):
        super().__init__(message)
        self.did = did
        self.responses = responses


class VerificationError(CommandError):
    """开关后回读不一致（映射 VERIFY_FAILED 409）。"""

    def __init__(self, message, expected=None, actual=None):
        super().__init__(message)
        self.expected = expected
        self.actual = actual


class TokenAuthSuspectedError(AuthError):
    """hello 成功但加密命令连续超时——token 疑似错误。

    根因：plug.py 的 hello 响应无 payload 不校验 checksum，错误 token 下
    hello 仍成功；但加密命令因 checksum 不符被设备静默丢弃，udp_transaction
    超时抛 NetworkError，AuthError 分支不可达。故在命令路径以「本次 hello 成功」
    为前提做启发式映射。继承 AuthError，server 层自动映射为 AUTH_FAILED 502。
    """

    def __init__(self, message=None):
        super().__init__(message or "设备认证失败：请核对 devices.json 中该设备 token")


# ---------- 线程安全基础设施 ----------

_req_counter = itertools.count(1)
_req_lock = threading.Lock()
_locks_guard = threading.Lock()
_device_locks = {}


def _next_req_id():
    """请求内唯一的整型 id（取模 1e6，与 plug.py 协议一致）。"""
    with _req_lock:
        return next(_req_counter) % 1000000


def device_lock(device_id):
    """返回该设备的专用可重入锁（按 id 惰性创建，进程内常驻）。

    实测：单插座对并发 UDP 会话处理能力弱，故同一设备的「全部协议会话」
    （读/写/toggle 回读写）都在 core 层用本锁串行化，避免串包与误判离线。
    可重入是为了让 toggle 的 read-modify-write 复合操作持锁调用 get/set。
    """
    with _locks_guard:
        lock = _device_locks.get(device_id)
        if lock is None:
            lock = threading.RLock()
            _device_locks[device_id] = lock
        return lock


# ---------- 单次协议操作（无全局状态） ----------

def _hello(cfg, ip=None):
    """发 hello 包并解析，返回 (did, device_ts, ip)。不写任何全局状态。"""
    token = bytes.fromhex(cfg["token"])
    target = ip or cfg["ip"]
    data, addr = plug.udp_transaction(plug.build_hello(), target, cfg["timeout"])
    did, ts, _payload = plug.parse_response(data, token)
    return did, ts, addr


def _command_once(cfg, method, params, ts, ip=None):
    """用给定设备时间戳发一条命令，返回 (result, response_ts)。"""
    token = bytes.fromhex(cfg["token"])
    did = int(cfg["did"])
    target = ip or cfg["ip"]
    req_id = _next_req_id()
    obj = {"id": req_id, "method": method, "params": params}
    packet = plug.build_packet(
        plug.encrypt_payload(obj, token), did, token, ts=ts + 1
    )
    data, _addr = plug.udp_transaction(packet, target, cfg["timeout"])
    _r_did, r_ts, decoded = plug.parse_response(data, token)
    if decoded is None:
        raise CommandError("空响应")
    if decoded.get("id") != req_id:
        raise NetworkError("响应 ID 不匹配（可能串包）")
    if "error" in decoded:
        raise CommandError("设备返回错误: %s" % decoded["error"])
    return decoded.get("result"), r_ts


def _open_session(cfg):
    """建立一次请求内会话：直连 hello，失败则按 DID 广播发现在本次请求内自愈。

    返回 (ip, ts)，并校验握手 DID 与配置一致。不写配置文件。
    """
    configured = cfg.get("ip", "")
    if configured:
        # 直连握手做短重试：UDP 偶发丢包（并发/网络抖动）不应被误判为离线
        for attempt in range(3):
            try:
                did, ts, _addr = _hello(cfg, configured)
                if did != int(cfg["did"]):
                    raise AuthError(
                        "DID 不符：期望 %s，实际 %s（token 或设备配置错误）"
                        % (cfg["did"], did)
                    )
                return configured, ts
            except AuthError:
                raise
            except NetworkError:
                if attempt < 2:
                    time.sleep(0.2)
        # 直连彻底失败，尝试按 DID 广播发现
    # 直连失败或配置无 IP —— 广播发现
    probe = dict(cfg)
    probe["timeout"] = cfg.get("discover_timeout", 2.0)
    found = plug.discover(probe)
    target = found.get(int(cfg["did"]))
    if not target:
        raise DeviceOfflineError(
            "未在局域网内发现 DID=%s 的设备（收到 %d 个响应）"
            % (cfg["did"], len(found)),
            did=cfg["did"], responses=len(found),
        )
    did, ts, _addr = _hello(cfg, target)
    if did != int(cfg["did"]):
        raise AuthError(
            "DID 不符：期望 %s，实际 %s（token 或设备配置错误）"
            % (cfg["did"], did)
        )
    return target, ts


def _read_state(cfg, ip, ts):
    """读取电源状态，返回 (power_bool, mode, used_ip, ts)。含 MIoT→legacy 回退。"""
    siid, piid = cfg["power_siid"], cfg["power_piid"]
    try:
        result, ts = _command_once(
            cfg, "get_properties", [{"siid": siid, "piid": piid}], ts, ip
        )
        if isinstance(result, list) and result:
            item = result[0]
            if item.get("code", 0) == 0:
                return bool(item["value"]), "miot", ip, ts
            raise CommandError("get_properties code=%s" % item.get("code"))
    except CommandError:
        pass
    # legacy 回退
    result, ts = _command_once(cfg, "get_prop", ["power"], ts, ip)
    value = result[0] if isinstance(result, list) and result else result
    if isinstance(value, str):
        return value.lower() in ("on", "true", "1"), "legacy", ip, ts
    return bool(value), "legacy", ip, ts


# ---------- 对外业务接口 ----------

def discover(cfg):
    """按契约的广播窗口发现局域网内所有 miio 设备，返回 {did: ip}。"""
    probe = dict(cfg)
    probe["timeout"] = cfg.get("discover_timeout", 2.0)
    return plug.discover(probe)


def refresh(cfg):
    """按 DID 发现当前 IP，返回 (discovered_ip, configured_ip, all_found)。

    纯报告，不写盘、不改变传入 cfg。
    """
    found = discover(cfg)
    discovered = found.get(int(cfg["did"]))
    return discovered, cfg.get("ip", ""), found


def _get_state_unlocked(cfg):
    """无锁版本：返回 (power_bool, mode, used_ip)。每次实时读，不缓存。"""
    retries = cfg["retry"]
    last = None
    for attempt in range(retries + 1):
        session_ok = False  # 本次 attempt 是否成功 hello 拿到 did/ts（严格前提）
        try:
            ip, ts = _open_session(cfg)
            session_ok = True  # 只有握手成功走到这里才算本次 hello 成功
            power, mode, used_ip, _ts = _read_state(cfg, ip, ts)
            return power, mode, used_ip
        except (AuthError, DeviceOfflineError):
            raise  # 认证错/设备离线重试无意义
        except (ValueError, KeyError, UnicodeDecodeError) as e:
            last = CommandError("响应解析失败: %s" % e)
        except NetworkError as e:
            # 仅当「本次 hello 成功」但加密命令超时，才判为 token 疑似错误；
            # hello 阶段就失败的网络问题保持原样（504/503），绝不误判。
            last = TokenAuthSuspectedError() if session_ok else e
        except PlugError as e:
            last = e
        if attempt < retries:
            time.sleep(0.3)
    raise last


def _set_state_unlocked(cfg, on, verify=True):
    """无锁版本：设置开关。verify=True 回读校验，不一致抛 VerificationError。

    返回 (power_bool, mode, used_ip)。
    """
    target = bool(on)
    retries = cfg["retry"]
    last = None
    for attempt in range(retries + 1):
        session_ok = False  # 本次 attempt 是否成功 hello 拿到 did/ts（严格前提）
        try:
            ip, ts = _open_session(cfg)
            session_ok = True
            siid, piid = cfg["power_siid"], cfg["power_piid"]
            try:
                result, ts = _command_once(
                    cfg, "set_properties",
                    [{"siid": siid, "piid": piid, "value": target}], ts, ip,
                )
                item = result[0] if isinstance(result, list) and result else {}
                if item.get("code", 0) != 0:
                    raise CommandError("set_properties code=%s" % item.get("code"))
                mode = "miot"
            except CommandError:
                _command_once(cfg, "set_power", ["on" if target else "off"], ts, ip)
                mode = "legacy"
            if verify:
                actual, _mode, used_ip, _ts = _read_state(cfg, ip, ts)
                if actual != target:
                    raise VerificationError(
                        "状态回读不一致：期望 %s，实际 %s" % (
                            "on" if target else "off",
                            "on" if actual else "off",
                        ),
                        expected="on" if target else "off",
                        actual="on" if actual else "off",
                    )
                return actual, mode, used_ip
            return target, mode, ip
        except (AuthError, DeviceOfflineError, VerificationError):
            raise
        except (ValueError, KeyError, UnicodeDecodeError) as e:
            last = CommandError("响应解析失败: %s" % e)
        except NetworkError as e:
            # 仅当「本次 hello 成功」但加密命令超时，才判为 token 疑似错误
            last = TokenAuthSuspectedError() if session_ok else e
        except PlugError as e:
            last = e
        if attempt < retries:
            time.sleep(0.3)
    raise last


# ---------- 带锁的公开接口（同一设备全部协议会话串行化） ----------

def get_state(cfg):
    """读取状态。返回 (power_bool, mode, used_ip)。"""
    with device_lock(cfg["id"]):
        return _get_state_unlocked(cfg)


def set_state(cfg, on, verify=True):
    """设置开关。返回 (power_bool, mode, used_ip)。"""
    with device_lock(cfg["id"]):
        return _set_state_unlocked(cfg, on, verify=verify)


def toggle(cfg, verify=True):
    """原子翻转：读→取反→设→可选回读，全程持同一设备锁，避免并发竞态。

    返回 (power_bool, mode, used_ip)。
    """
    with device_lock(cfg["id"]):
        current, _mode, _ip = _get_state_unlocked(cfg)
        return _set_state_unlocked(cfg, not current, verify=verify)


# ---------- 通用 MIoT 属性读写 ----------
# 电源状态函数保持独立；属性读写复用同一套设备会话。设计纪律：
# - 一条 get_properties / set_properties 命令带上全部 item（性能红线：不做 N 次 UDP）。
# - per-item code != 0 不是异常，原样返回给 server 层逐项透传。
# - 复用 device_lock / _open_session / 重试策略，不缓存任何值。

def _normalize_property_values(items, result, method):
    """把设备返回的 result 数组按请求顺序归一化。

    设备通常按请求顺序回显 siid/piid；若顺序/条数异常，优先按 (siid,piid) 匹配，
    再退回按位置匹配；缺项以 code=-1 / value=null 表达（通信层仍视为成功）。
    """
    if not isinstance(result, list):
        raise CommandError("%s 返回格式异常：期望数组" % method)
    by_key = {}
    for entry in result:
        if (isinstance(entry, dict)
                and isinstance(entry.get("siid"), int) and not isinstance(entry["siid"], bool)
                and isinstance(entry.get("piid"), int) and not isinstance(entry["piid"], bool)):
            by_key[(entry["siid"], entry["piid"])] = entry
    out = []
    for idx, req in enumerate(items):
        entry = by_key.get((req["siid"], req["piid"]))
        if entry is None and idx < len(result) and isinstance(result[idx], dict):
            entry = result[idx]
        siid, piid = req["siid"], req["piid"]
        if entry is None:
            out.append({"siid": siid, "piid": piid, "code": -1, "value": None})
            continue
        code = entry.get("code", 0)
        if not isinstance(code, int) or isinstance(code, bool):
            code = -1
        out.append({
            "siid": siid, "piid": piid,
            "code": code,
            "value": entry.get("value") if code == 0 else None,
        })
    return out


def _value_equal(a, b):
    """verify 用的严格比较：bool 与 int 不互相相等（True != 1）。"""
    if isinstance(a, bool) or isinstance(b, bool):
        return isinstance(a, bool) and isinstance(b, bool) and a == b
    return a == b


def _get_properties_unlocked(cfg, items):
    """无锁版本：一条 get_properties 读全部 item，返回 (values, mode, used_ip)。"""
    params = [{"siid": it["siid"], "piid": it["piid"]} for it in items]
    retries = cfg["retry"]
    last = None
    for attempt in range(retries + 1):
        session_ok = False
        try:
            ip, ts = _open_session(cfg)
            session_ok = True
            result, _ts = _command_once(cfg, "get_properties", params, ts, ip)
            values = _normalize_property_values(items, result, "get_properties")
            return values, "miot", ip
        except (AuthError, DeviceOfflineError):
            raise
        except (ValueError, KeyError, UnicodeDecodeError) as e:
            last = CommandError("响应解析失败: %s" % e)
        except NetworkError as e:
            # 仅「本次 hello 成功」但加密命令超时才判 token 疑似错误
            last = TokenAuthSuspectedError() if session_ok else e
        except PlugError as e:
            last = e
        if attempt < retries:
            time.sleep(0.3)
    raise last


def get_properties(cfg, items):
    """批量读属性。items: [{"siid":int,"piid":int}, ...]（须已通过白名单校验）。

    返回 (values, mode, used_ip)；values 每项含 siid/piid/code/value，
    code != 0 表示该项设备侧失败，不当异常抛出。每次实时读，不缓存。
    """
    with device_lock(cfg["id"]):
        return _get_properties_unlocked(cfg, items)


def _set_properties_unlocked(cfg, items, verify=False):
    """无锁版本：一条 set_properties 下发全部 item，返回 (results, mode, used_ip)。"""
    params = [{"siid": it["siid"], "piid": it["piid"], "value": it["value"]} for it in items]
    retries = cfg["retry"]
    last = None
    for attempt in range(retries + 1):
        session_ok = False
        try:
            ip, ts = _open_session(cfg)
            session_ok = True
            result, ts = _command_once(cfg, "set_properties", params, ts, ip)
            # 写响应按请求顺序回显 code；value 用本次下发值（verify 成功即真实值）
            raw_results = _normalize_property_values(items, result, "set_properties")
            results = [
                {"siid": it["siid"], "piid": it["piid"],
                 "code": r["code"], "value": it["value"]}
                for it, r in zip(items, raw_results)
            ]
            if verify:
                values, _mode, used_ip = _get_properties_unlocked(cfg, items)
                by_key = {(v["siid"], v["piid"]): v for v in values}
                for it in items:
                    actual_item = by_key.get((it["siid"], it["piid"]))
                    actual = actual_item["value"] if actual_item else None
                    if (actual_item is None or actual_item["code"] != 0
                            or not _value_equal(actual, it["value"])):
                        raise VerificationError(
                            "属性回读不一致：siid=%s/piid=%s 期望 %r，实际 %r" % (
                                it["siid"], it["piid"], it["value"], actual,
                            ),
                            expected=it["value"], actual=actual,
                        )
                return results, "miot", used_ip
            return results, "miot", ip
        except (AuthError, DeviceOfflineError, VerificationError):
            raise
        except (ValueError, KeyError, UnicodeDecodeError) as e:
            last = CommandError("响应解析失败: %s" % e)
        except NetworkError as e:
            last = TokenAuthSuspectedError() if session_ok else e
        except PlugError as e:
            last = e
        if attempt < retries:
            time.sleep(0.3)
    raise last


def set_properties(cfg, items, verify=False):
    """批量写属性。items: [{"siid","piid","value"}, ...]（须已通过清单校验）。

    默认不回读（verify=False），与 /state 默认 verify=True 不同。
    返回 (results, mode, used_ip)；per-item code 原样透传。
    """
    with device_lock(cfg["id"]):
        return _set_properties_unlocked(cfg, items, verify=verify)
