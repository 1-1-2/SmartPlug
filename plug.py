#!/usr/bin/env python3
"""Yutai WiFi Socket (yutai.plug.socn1) local controller over miio protocol.

Zero third-party dependencies, Python 3.8+.
Usage:
    python plug.py probe      # 探测设备、握手并试读状态
    python plug.py status     # 读取当前开关状态
    python plug.py on         # 打开
    python plug.py off        # 关闭
    python plug.py toggle     # 切换
    python plug.py discover   # 在局域网内按 DID 定位当前 IP

配置保存在同目录 plug_config.json，首次运行自动创建。
"""

import argparse
import hashlib
import json
import os
import socket
import struct
import sys
import time

HERE = os.path.dirname(os.path.abspath(__file__))
CONFIG_PATH = os.path.join(HERE, "plug_config.json")
MAGIC = 0x2131
PORT = 54321
HELLO_BYTES = bytes.fromhex(
    "21310020ffffffffffffffffffffffffffffffffffffffffffffffffffffffff"
)
_device_ts = None

# 默认值只包含协议参数；真实设备 did/token/ip 必须写入 plug_config.json。
DEFAULT_CONFIG = {
    "name": "Yutai Electric WiFi Socket",
    "model": "yutai.plug.socn1",
    "did": 0,
    "mac": "",
    "token": "",
    "ip": "",
    "power_siid": 2,
    "power_piid": 1,
    "indicator_siid": 4,
    "indicator_piid": 1,
    "timeout": 2.0,
    "retry": 2,
}


class PlugError(Exception):
    pass


class NetworkError(PlugError):
    pass


class AuthError(PlugError):
    pass


class CommandError(PlugError):
    pass


# ---------- 纯 Python AES-128（仅标准库） ----------

def _gf_mul(a, b):
    r = 0
    for _ in range(8):
        if b & 1:
            r ^= a
        hi = a & 0x80
        a = (a << 1) & 0xFF
        if hi:
            a ^= 0x1B
        b >>= 1
    return r


def _rotl8(x, n):
    return ((x << n) | (x >> (8 - n))) & 0xFF


def _make_sboxes():
    inv = [0] * 256
    for x in range(1, 256):
        for y in range(1, 256):
            if _gf_mul(x, y) == 1:
                inv[x] = y
                break
    sbox = [0] * 256
    inv_sbox = [0] * 256
    for x in range(256):
        y = inv[x]
        s = y ^ _rotl8(y, 1) ^ _rotl8(y, 2) ^ _rotl8(y, 3) ^ _rotl8(y, 4) ^ 0x63
        sbox[x] = s
        inv_sbox[s] = x
    return sbox, inv_sbox


SBOX, INV_SBOX = _make_sboxes()


def _expand_key(key):
    w = [list(key[i * 4:i * 4 + 4]) for i in range(4)]
    rcon = 1
    for i in range(4, 44):
        t = w[i - 1][:]
        if i % 4 == 0:
            t = t[1:] + t[:1]
            t = [SBOX[b] for b in t]
            t[0] ^= rcon
            rcon = _gf_mul(rcon, 2)
        w.append([w[i - 4][j] ^ t[j] for j in range(4)])
    return w


def _add_round_key(s, w, rnd):
    for i in range(16):
        s[i] ^= w[rnd * 4 + (i >> 2)][i & 3]


def _sub_bytes(s):
    for i in range(16):
        s[i] = SBOX[s[i]]


def _inv_sub_bytes(s):
    for i in range(16):
        s[i] = INV_SBOX[s[i]]


def _shift_rows(s):
    for r in range(1, 4):
        row = [s[r + 4 * c] for c in range(4)]
        for c in range(4):
            s[r + 4 * c] = row[(c + r) % 4]


def _inv_shift_rows(s):
    for r in range(1, 4):
        row = [s[r + 4 * c] for c in range(4)]
        for c in range(4):
            s[r + 4 * c] = row[(c - r) % 4]


def _mix_columns(s):
    for c in range(4):
        i = 4 * c
        a0, a1, a2, a3 = s[i:i + 4]
        s[i] = _gf_mul(a0, 2) ^ _gf_mul(a1, 3) ^ a2 ^ a3
        s[i + 1] = a0 ^ _gf_mul(a1, 2) ^ _gf_mul(a2, 3) ^ a3
        s[i + 2] = a0 ^ a1 ^ _gf_mul(a2, 2) ^ _gf_mul(a3, 3)
        s[i + 3] = _gf_mul(a0, 3) ^ a1 ^ a2 ^ _gf_mul(a3, 2)


def _inv_mix_columns(s):
    for c in range(4):
        i = 4 * c
        a0, a1, a2, a3 = s[i:i + 4]
        s[i] = _gf_mul(a0, 14) ^ _gf_mul(a1, 11) ^ _gf_mul(a2, 13) ^ _gf_mul(a3, 9)
        s[i + 1] = _gf_mul(a0, 9) ^ _gf_mul(a1, 14) ^ _gf_mul(a2, 11) ^ _gf_mul(a3, 13)
        s[i + 2] = _gf_mul(a0, 13) ^ _gf_mul(a1, 9) ^ _gf_mul(a2, 14) ^ _gf_mul(a3, 11)
        s[i + 3] = _gf_mul(a0, 11) ^ _gf_mul(a1, 13) ^ _gf_mul(a2, 9) ^ _gf_mul(a3, 14)


def _encrypt_block(block, w):
    s = list(block)
    _add_round_key(s, w, 0)
    for r in range(1, 10):
        _sub_bytes(s)
        _shift_rows(s)
        _mix_columns(s)
        _add_round_key(s, w, r)
    _sub_bytes(s)
    _shift_rows(s)
    _add_round_key(s, w, 10)
    return bytes(s)


def _decrypt_block(block, w):
    s = list(block)
    _add_round_key(s, w, 10)
    for r in range(9, 0, -1):
        _inv_shift_rows(s)
        _inv_sub_bytes(s)
        _add_round_key(s, w, r)
        _inv_mix_columns(s)
    _inv_shift_rows(s)
    _inv_sub_bytes(s)
    _add_round_key(s, w, 0)
    return bytes(s)


def _pkcs7_pad(data):
    n = 16 - (len(data) % 16)
    return data + bytes([n]) * n


def _pkcs7_unpad(data):
    if not data or len(data) % 16:
        raise ValueError("bad padded length")
    n = data[-1]
    if n < 1 or n > 16 or data[-n:] != bytes([n]) * n:
        raise ValueError("bad PKCS7 padding")
    return data[:-n]


def aes_cbc_encrypt(data, key, iv):
    w = _expand_key(key)
    out = bytearray()
    prev = iv
    for i in range(0, len(data), 16):
        block = bytes(a ^ b for a, b in zip(data[i:i + 16], prev))
        prev = _encrypt_block(block, w)
        out += prev
    return bytes(out)


def aes_cbc_decrypt(data, key, iv):
    w = _expand_key(key)
    out = bytearray()
    prev = iv
    for i in range(0, len(data), 16):
        c = data[i:i + 16]
        out += bytes(a ^ b for a, b in zip(_decrypt_block(c, w), prev))
        prev = c
    return bytes(out)


# ---------- miio 协议 ----------

def key_iv(token):
    key = hashlib.md5(token).digest()
    iv = hashlib.md5(key + token).digest()
    return key, iv


def encrypt_payload(obj, token):
    raw = json.dumps(obj, separators=(",", ":")).encode("utf-8") + b"\x00"
    key, iv = key_iv(token)
    return aes_cbc_encrypt(_pkcs7_pad(raw), key, iv)


def decrypt_payload(cipher, token):
    key, iv = key_iv(token)
    raw = _pkcs7_unpad(aes_cbc_decrypt(cipher, key, iv)).rstrip(b"\x00")
    return json.loads(raw.decode("utf-8"))


HELLO_BYTES = bytes.fromhex(
    "21310020ffffffffffffffffffffffffffffffffffffffffffffffffffffffff"
)


def build_hello(device_id=0xFFFFFFFF, ts=None):
    """miio 发现包是固定字节串，时间戳与校验和均为 0xff。"""
    return HELLO_BYTES


def build_packet(payload, device_id, token, ts=None):
    if ts is None:
        ts = int(time.time())
    header = struct.pack("!HHIII", MAGIC, 32 + len(payload), 0, device_id, ts)
    checksum = hashlib.md5(header + token + payload).digest()
    return header + checksum + payload


def parse_response(data, token):
    if len(data) < 32:
        raise ValueError("响应太短: %d bytes" % len(data))
    magic, length, _unknown, did, ts = struct.unpack("!HHIII", data[:16])
    if magic != MAGIC:
        raise ValueError("magic 错误: 0x%04x" % magic)
    checksum = data[16:32]
    payload = data[32:]
    if not payload:
        return did, ts, None
    expect = hashlib.md5(data[:16] + token + payload).digest()
    if checksum != expect:
        raise AuthError("校验失败：TOKEN 可能不正确")
    return did, ts, decrypt_payload(payload, token)


# ---------- 网络 ----------

def udp_transaction(packet, ip, timeout, broadcast=False):
    sock = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    sock.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
    if broadcast:
        sock.setsockopt(socket.SOL_SOCKET, socket.SO_BROADCAST, 1)
    sock.bind(("", 0))
    sock.settimeout(timeout)
    try:
        sock.sendto(packet, (ip, PORT))
        data, addr = sock.recvfrom(4096)
        return data, addr[0]
    except socket.timeout:
        raise NetworkError("等待 %s:%d 响应超时" % (ip, PORT))
    except OSError as e:
        raise NetworkError("网络错误: %s" % e)
    finally:
        sock.close()


def hello(cfg, timeout=None):
    global _device_ts
    token = bytes.fromhex(cfg["token"])
    timeout = timeout or cfg.get("timeout", 2.0)
    data, ip = udp_transaction(build_hello(), cfg["ip"], timeout)
    did, ts, _ = parse_response(data, token)
    _device_ts = ts
    return did, ts, ip


def discover(cfg, timeout=None):
    """按 DID 在局域网内定位 IP；返回 {did: ip}。"""
    timeout = timeout or cfg.get("timeout", 2.0)
    pkt = build_hello(0xFFFFFFFF)
    sock = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    sock.setsockopt(socket.SOL_SOCKET, socket.SO_BROADCAST, 1)
    sock.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
    sock.bind(("", 0))
    sock.settimeout(timeout)
    found = {}
    try:
        sock.sendto(pkt, ("255.255.255.255", PORT))
        deadline = time.time() + timeout
        while time.time() < deadline:
            try:
                data, addr = sock.recvfrom(4096)
            except socket.timeout:
                break
            if len(data) < 16:
                continue
            _m, _ln, _u, did, _ts = struct.unpack("!HHIII", data[:16])
            found[did] = addr[0]
    except OSError as e:
        raise NetworkError("发现失败: %s" % e)
    finally:
        sock.close()
    return found


def send_command(cfg, method, params, verify_hello=True):
    global _device_ts
    token = bytes.fromhex(cfg["token"])
    did = int(cfg["did"])
    timeout = cfg.get("timeout", 2.0)
    retries = cfg.get("retry", 2)
    last = None
    for attempt in range(retries + 1):
        # 该插座未校时，设备时间远小于本机 epoch，必须用设备时间戳发包
        if _device_ts is None:
            hello(cfg, timeout=timeout)
        req_id = int(time.time() * 1000) % 1000000
        obj = {"id": req_id, "method": method, "params": params}
        pkt = build_packet(
            encrypt_payload(obj, token), did, token, ts=_device_ts + 1
        )
        try:
            data, _ip = udp_transaction(pkt, cfg["ip"], timeout)
            r_did, r_ts, decoded = parse_response(data, token)
            _device_ts = r_ts  # 用设备返回的时间戳持续同步
            if decoded is None:
                raise CommandError("空响应")
            if decoded.get("id") != req_id:
                raise NetworkError("响应 ID 不匹配（可能串包）")
            if "error" in decoded:
                raise CommandError("设备返回错误: %s" % decoded["error"])
            return decoded.get("result")
        except (NetworkError, AuthError) as e:
            last = e
            _device_ts = None  # 失败后重新握手
        except (ValueError, KeyError, UnicodeDecodeError) as e:
            last = CommandError("响应解析失败: %s" % e)
            _device_ts = None
        if attempt < retries:
            time.sleep(0.5)
    raise last


# ---------- 业务逻辑 ----------

def get_state(cfg):
    siid, piid = cfg["power_siid"], cfg["power_piid"]
    try:
        result = send_command(cfg, "get_properties", [{"siid": siid, "piid": piid}])
        if isinstance(result, list) and result:
            item = result[0]
            if item.get("code", 0) == 0:
                return bool(item["value"]), "miot"
            raise CommandError("get_properties code=%s" % item.get("code"))
    except CommandError:
        pass
    result = send_command(cfg, "get_prop", ["power"])
    value = result[0] if isinstance(result, list) else result
    if isinstance(value, str):
        return value.lower() in ("on", "true", "1"), "legacy"
    return bool(value), "legacy"


def set_state(cfg, on, verify=True):
    siid, piid = cfg["power_siid"], cfg["power_piid"]
    try:
        result = send_command(cfg, "set_properties", [{"siid": siid, "piid": piid, "value": bool(on)}])
        item = result[0] if isinstance(result, list) else {}
        if item.get("code", 0) != 0:
            raise CommandError("set_properties code=%s" % item.get("code"))
    except CommandError:
        send_command(cfg, "set_power", ["on" if on else "off"])
    if verify:
        actual, _mode = get_state(cfg)
        if actual != bool(on):
            raise CommandError("状态回读不一致：期望 %s，实际 %s" % (on, actual))


# ---------- 配置与 CLI ----------

def load_config():
    if not os.path.exists(CONFIG_PATH):
        save_config(dict(DEFAULT_CONFIG))
        print("已生成配置文件: %s" % CONFIG_PATH, file=sys.stderr)
    with open(CONFIG_PATH, "r", encoding="utf-8") as f:
        cfg = json.load(f)
    for k, v in DEFAULT_CONFIG.items():
        cfg.setdefault(k, v)
    missing = [k for k in ("did", "token", "ip") if not cfg.get(k)]
    if missing:
        raise SystemExit(
            "plug_config.json 缺少必填配置：%s；请先填写设备 did、token、ip"
            % ", ".join(missing)
        )
    return cfg


def save_config(cfg):
    with open(CONFIG_PATH, "w", encoding="utf-8") as f:
        json.dump(cfg, f, ensure_ascii=False, indent=2)
        f.write("\n")


def ensure_ip(cfg):
    """直连失败时按 DID 自动发现并回写 IP。"""
    try:
        hello(cfg, timeout=cfg.get("timeout", 2.0))
        return
    except PlugError:
        pass
    print("直连 %s 失败，按 DID 重新发现..." % cfg["ip"], file=sys.stderr)
    found = discover(cfg)
    target = found.get(int(cfg["did"]))
    if not target:
        raise NetworkError("未在局域网内发现 DID=%s 的设备（收到 %d 个响应）" % (cfg["did"], len(found)))
    cfg["ip"] = target
    save_config(cfg)
    print("已更新 IP 为 %s 并写入配置" % target, file=sys.stderr)


def main():
    parser = argparse.ArgumentParser(description="宇泰 WiFi 插座本地控制（米家 miio 协议）")
    parser.add_argument("action", choices=["probe", "status", "on", "off", "toggle", "discover"])
    parser.add_argument("--no-verify", action="store_true", help="切换后跳过回读校验")
    args = parser.parse_args()

    cfg = load_config()

    try:
        if args.action == "discover":
            found = discover(cfg)
            if not found:
                print("未发现任何 miio 设备")
                return 1
            for did, ip in sorted(found.items()):
                mark = " <== 目标插座" if did == int(cfg["did"]) else ""
                print("DID=%s  IP=%s%s" % (did, ip, mark))
            return 0

        ensure_ip(cfg)

        if args.action == "probe":
            did, ts, ip = hello(cfg)
            state, mode = get_state(cfg)
            print(json.dumps({
                "name": cfg["name"],
                "model": cfg["model"],
                "did": did,
                "expected_did": int(cfg["did"]),
                "ip": cfg["ip"],
                "mac": cfg["mac"],
                "token_ok": did == int(cfg["did"]),
                "ts": ts,
                "power": "on" if state else "off",
                "command_mode": mode,
            }, ensure_ascii=False, indent=2))
            return 0 if did == int(cfg["did"]) else 2

        if args.action == "status":
            state, mode = get_state(cfg)
            print(json.dumps({
                "ip": cfg["ip"],
                "power": "on" if state else "off",
                "command_mode": mode,
            }, ensure_ascii=False))
            return 0

        if args.action == "toggle":
            state, _mode = get_state(cfg)
            set_state(cfg, not state, verify=not args.no_verify)
            print("已切换为 %s" % ("on" if not state else "off"))
            return 0

        on = args.action == "on"
        set_state(cfg, on, verify=not args.no_verify)
        print("已%s" % ("打开" if on else "关闭"))
        return 0

    except AuthError as e:
        print("认证失败: %s" % e, file=sys.stderr)
        print("请重新从米家云提取 token 并更新 plug_config.json", file=sys.stderr)
        return 2
    except NetworkError as e:
        print("网络错误: %s" % e, file=sys.stderr)
        return 1
    except CommandError as e:
        print("切换失败: %s" % e, file=sys.stderr)
        return 3
    except PlugError as e:
        print("错误: %s" % e, file=sys.stderr)
        return 1


if __name__ == "__main__":
    sys.exit(main())
