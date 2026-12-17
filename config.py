#!/usr/bin/env python3
"""config.py — 配置层：加载/校验 devices.json、合并默认值、按 id 查设备、token 脱敏。

零第三方依赖。配置是应用唯一外置状态源；本模块在内存中持有配置镜像，
写回时原子落盘（不保存任何设备运行态）。
"""

import ipaddress
import json
import os
import re
import tempfile
import threading

# 默认值：与 plug.py 的 DEFAULT_CONFIG / 契约 defaults 对齐
DEFAULTS = {
    "model": "yutai.plug.socn1",
    "port": 54321,
    "timeout": 2.0,
    "retry": 2,
    "discover_timeout": 2.0,
    "power_siid": 2,
    "power_piid": 1,
    "verify": True,
}

ID_RE = re.compile(r"^[a-z0-9][a-z0-9-]{0,63}$")
TOKEN_RE = re.compile(r"^[0-9a-fA-F]{32}$")


class ConfigError(Exception):
    """配置缺失、损坏或校验失败。"""


def _is_ipv4(value):
    if not isinstance(value, str):
        return False
    try:
        return ipaddress.ip_address(value).version == 4
    except ValueError:
        return False


def mask_token(token):
    """token 脱敏：前 4 + 星号(len-8) + 后 4。"""
    if not isinstance(token, str) or len(token) < 8:
        return "****"
    return "%s%s%s" % (token[:4], "*" * (len(token) - 8), token[-4:])


def public_device(d):
    """对外展示的设备对象：绝不含明文 token。"""
    return {
        "id": d["id"],
        "name": d["name"],
        "model": d.get("model", DEFAULTS["model"]),
        "did": d["did"],
        "ip": d.get("ip", ""),
        "mac": d.get("mac", ""),
        "enabled": bool(d.get("enabled", True)),
        "token_masked": mask_token(d.get("token", "")),
        "has_token": bool(d.get("token")),
    }


def _merge(defaults, device):
    """设备级字段覆盖 defaults，返回一份独立字典。"""
    merged = dict(defaults)
    merged.update(device)
    return merged


def _validate(defaults, devices):
    """校验合并后的配置，失败抛 ConfigError。"""
    if not devices:
        raise ConfigError("devices 不能为空")
    seen = set()
    for d in devices:
        did = d.get("id")
        if not isinstance(did, str) or not ID_RE.match(did):
            raise ConfigError("设备 id 非法：%r（要求 ^[a-z0-9][a-z0-9-]{0,63}$）" % did)
        if did in seen:
            raise ConfigError("设备 id 重复：%s" % did)
        seen.add(did)
        if not isinstance(d.get("name"), str) or not d["name"].strip():
            raise ConfigError("设备 %s 的 name 必填" % did)
        if not isinstance(d.get("did"), int) or isinstance(d["did"], bool) or d["did"] <= 0:
            raise ConfigError("设备 %s 的 did 必须是正整数" % did)
        if not isinstance(d.get("token"), str) or not TOKEN_RE.match(d["token"]):
            raise ConfigError("设备 %s 的 token 必须是 32 位 hex" % did)
        ip = d.get("ip", "")
        if ip and not _is_ipv4(ip):
            raise ConfigError("设备 %s 的 ip 非法：%r" % (did, ip))
        for key in ("timeout", "discover_timeout"):
            v = d.get(key)
            if not isinstance(v, (int, float)) or isinstance(v, bool) or v <= 0:
                raise ConfigError("设备 %s 的 %s 必须 > 0" % (did, key))
        retry = d.get("retry")
        if not isinstance(retry, int) or isinstance(retry, bool) or not (0 <= retry <= 5):
            raise ConfigError("设备 %s 的 retry 必须是 0..5 的整数" % did)
        for key in ("power_siid", "power_piid", "port"):
            if not isinstance(d.get(key), int) or isinstance(d[key], bool) or d[key] <= 0:
                raise ConfigError("设备 %s 的 %s 必须是正整数" % (did, key))
        if not isinstance(d.get("verify"), bool):
            raise ConfigError("设备 %s 的 verify 必须是布尔" % did)
        if not isinstance(d.get("enabled", True), bool):
            raise ConfigError("设备 %s 的 enabled 必须是布尔" % did)


class ConfigStore:
    """持有配置镜像，提供只读视图与原子写回。线程安全。"""

    def __init__(self, path):
        self.path = os.path.abspath(path)
        self._lock = threading.RLock()
        self._raw = None          # 原始 JSON（保留 defaults 结构）
        self._defaults = None
        self._devices = None      # 合并后的设备列表（按配置顺序）
        self._by_id = None
        self.reload()

    def reload(self):
        with self._lock:
            try:
                with open(self.path, "r", encoding="utf-8") as f:
                    raw = json.load(f)
            except FileNotFoundError:
                raise ConfigError("配置文件不存在：%s" % self.path)
            except json.JSONDecodeError as e:
                raise ConfigError("配置文件 JSON 解析失败：%s" % e)
            if not isinstance(raw, dict):
                raise ConfigError("配置根节点必须是 JSON 对象")
            version = raw.get("version")
            if version != 1:
                raise ConfigError("不支持的配置 version=%r（当前仅支持 1）" % version)
            defaults = dict(DEFAULTS)
            user_defaults = raw.get("defaults", {})
            if not isinstance(user_defaults, dict):
                raise ConfigError("defaults 必须是 JSON 对象")
            defaults.update(user_defaults)
            raw_devices = raw.get("devices")
            if not isinstance(raw_devices, list):
                raise ConfigError("devices 必须是数组")
            devices = [_merge(defaults, d) for d in raw_devices if isinstance(d, dict)]
            _validate(defaults, devices)
            self._raw = raw
            self._defaults = defaults
            self._devices = devices
            self._by_id = {d["id"]: d for d in devices}

    def defaults(self):
        with self._lock:
            return dict(self._defaults)

    def devices(self):
        with self._lock:
            return [dict(d) for d in self._devices]

    def find(self, device_id):
        """返回合并后的设备副本；不存在返回 None。"""
        with self._lock:
            d = self._by_id.get(device_id)
            return dict(d) if d is not None else None

    def all_ids(self):
        with self._lock:
            return list(self._by_id.keys())

    def set_ip(self, device_id, ip):
        """把新 IP 原子写回 devices.json（显式操作），并刷新内存镜像。

        成功返回对外展示对象；设备不存在返回 None；ip 非法抛 ConfigError。
        """
        if not _is_ipv4(ip):
            raise ConfigError("ip 非法：%r" % ip)
        with self._lock:
            if device_id not in self._by_id:
                return None
            raw_devices = self._raw.get("devices", [])
            target = None
            for item in raw_devices:
                if isinstance(item, dict) and item.get("id") == device_id:
                    target = item
                    break
            if target is None:
                return None
            target["ip"] = ip
            # 原子写：同目录临时文件 + os.replace
            directory = os.path.dirname(self.path) or "."
            fd, tmp_path = tempfile.mkstemp(prefix=".devices-", suffix=".json", dir=directory)
            try:
                with os.fdopen(fd, "w", encoding="utf-8") as f:
                    json.dump(self._raw, f, ensure_ascii=False, indent=2)
                    f.write("\n")
                    f.flush()
                    os.fsync(f.fileno())
                os.replace(tmp_path, self.path)
            except Exception:
                if os.path.exists(tmp_path):
                    os.unlink(tmp_path)
                raise
            self.reload()
            return public_device(self.find(device_id))
