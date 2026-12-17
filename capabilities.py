#!/usr/bin/env python3
"""capabilities.py — 本地可执行属性清单（白名单）+ 写请求入参校验。

零第三方依赖。清单是静态常量（不是设备运行态、不是配置），由
GET /api/capabilities/properties 原样暴露给前端，前端据此动态渲染控件，
不在 JS 里硬编码 siid/piid/枚举。

校验纪律：
- 先校验、后下发；任何一项不合法则整个请求拒绝，一项都不碰设备。
- bool 是 int 的子类：整数校验必须优先排除 bool，否则 true 会被当成 1。
- 只读属性（access=="r"）写入直接 PROPERTY_READ_ONLY。
"""

MODEL = "yutai.plug.socn1"

# 属性清单表：siid/piid/类型/范围来自实测，顺序即前端渲染顺序。
PROPERTIES = [
    {
        "key": "power", "name": "电源开关",
        "siid": 2, "piid": 1, "type": "bool", "access": "rw",
        "values": None, "range": None,
        "hint": "已有专用 /state 接口，写操作建议用它",
    },
    {
        "key": "power_memory", "name": "通电后状态/断电记忆",
        "siid": 2, "piid": 2, "type": "uint8", "access": "rw",
        "values": [
            {"value": 0, "label": "断电记忆"},
            {"value": 1, "label": "上电关"},
            {"value": 2, "label": "上电开"},
        ],
        "range": None, "hint": None,
    },
    {
        "key": "fault", "name": "设备故障",
        "siid": 2, "piid": 3, "type": "uint8", "access": "r",
        "values": None, "range": None,
        "hint": "只读，返回原始值",
    },
    {
        "key": "indicator", "name": "面板灯",
        "siid": 4, "piid": 1, "type": "bool", "access": "rw",
        "values": None, "range": None, "hint": None,
    },
    {
        "key": "indicator_dnd", "name": "面板灯勿扰模式",
        "siid": 7, "piid": 1, "type": "string", "access": "rw",
        "values": None, "range": None,
        "hint": "字符串原样透传，格式由设备协议定义",
    },
    {
        "key": "cycle_timer", "name": "循环定时",
        "siid": 7, "piid": 2, "type": "string", "access": "rw",
        "values": None, "range": None,
        "hint": (
            "循环定时（编码已实测确认）：本面板提供结构化控件，可设置总开关、结束状态（关闭/开启/保持原来状态）、"
            "开启与关闭时间、开启与关闭时长、按周重复；保存时自动拼成 13 字节 hex 并计算校验和。"
            "周几掩码 bit0=周日…bit6=周六（与本地定时位序不同）。"
            "保存后立即下发到设备，填错可能导致定时错乱，请确认后再操作。"
        ),
    },
    {
        "key": "double_click_countdown", "name": "双击倒计时关闭",
        "siid": 7, "piid": 4, "type": "uint16", "access": "rw",
        "values": None, "range": [0, 1439], "unit": "分钟",
        "hint": "设备本地倒计时，区别于服务端倒计时",
    },
    {
        "key": "momentary_mode", "name": "点动模式",
        "siid": 7, "piid": 6, "type": "uint32", "access": "rw",
        "values": None, "range": [0, 4294967295],
        "hint": (
            "点动模式（uint32 编码已实测确认）：uint32 = (标志位 << 16) | 按下持续秒数（低 16 位，直存不缩放）。"
            "标志位 bit8（0x0100）=启用：1=开启、0=关闭；bit0（0x0001）=默认状态：1=常关闭、0=常开启。"
            "例：0x0001005A=关闭/常关闭/90 秒；0x01010096=开启/常关闭/150 秒；0x01000096=开启/常开启/150 秒。"
            "设备按设置保持常开或常关，按下后在设定时长内切换、到时自动恢复，适用于电动门等场景。"
            "注意：保存后立即下发到设备，设置错误可能导致功能失效或设备误动作，请确认后再操作。"
        ),
    },
    {
        "key": "child_lock", "name": "童锁",
        "siid": 7, "piid": 7, "type": "bool", "access": "rw",
        "values": None, "range": None, "hint": None,
    },
    {
        "key": "local_timer", "name": "本地定时",
        "siid": 7, "piid": 8, "type": "string", "access": "rw",
        "values": None, "range": None,
        "hint": (
            "本地定时（21 字节 hex）：本面板提供结构化控件，可设置定时总开关、3 组各自的开关、"
            "开启/关闭子开关、开启/关闭时间与按周重复；位序按米家 App 实际显示校准。"
            "保存时自动拼成 21 字节 hex 并计算校验和。"
            "周几掩码 bit1=周一…bit6=周六、bit7=周日（与循环定时位序不同）。"
            "保存后立即下发到设备，填错可能导致定时错乱，请确认后再操作。"
        ),
    },
]

_BY_SI_PI = {(p["siid"], p["piid"]): p for p in PROPERTIES}


class PropertyError(Exception):
    """属性校验失败：code 为 server.ERR_TABLE 中的新增错误码。"""

    def __init__(self, code, message=None, detail=None):
        super().__init__(message or code)
        self.code = code
        self.message = message or code
        self.detail = detail


def list_capabilities():
    """返回 GET /api/capabilities/properties 的 payload（静态元数据，不访问设备）。"""
    return {"model": MODEL, "properties": [dict(p) for p in PROPERTIES]}


def find_property(siid, piid):
    """按 siid/piid 查清单定义；不在白名单返回 None。"""
    return _BY_SI_PI.get((siid, piid))


def resolve_items(raw_items):
    """校验 siid/piid 并归一化，用于读/写两条路径。

    raw_items: 可迭代的 dict（至少含 siid/piid）。
    返回 [{"siid": int, "piid": int, "prop": <定义>}, ...]，保持输入顺序。
    非整数 siid/piid 或组合不在白名单 → PROPERTY_NOT_SUPPORTED。
    """
    if not isinstance(raw_items, (list, tuple)) or not raw_items:
        raise PropertyError("BAD_REQUEST", "items 必须是非空数组")
    resolved = []
    for raw in raw_items:
        if not isinstance(raw, dict):
            raise PropertyError("BAD_REQUEST", "items 的每一项必须是 JSON 对象")
        siid, piid = raw.get("siid"), raw.get("piid")
        # bool 是 int 的子类，必须显式排除
        if (not isinstance(siid, int) or isinstance(siid, bool)
                or not isinstance(piid, int) or isinstance(piid, bool)):
            raise PropertyError(
                "PROPERTY_NOT_SUPPORTED", "siid/piid 必须是整数",
                {"siid": siid, "piid": piid},
            )
        prop = find_property(siid, piid)
        if prop is None:
            raise PropertyError(
                "PROPERTY_NOT_SUPPORTED", "属性不在本地可执行清单中",
                {"siid": siid, "piid": piid},
            )
        resolved.append({"siid": siid, "piid": piid, "prop": prop})
    return resolved


def _expected_text(prop):
    """用于 INVALID_PROPERTY_VALUE.detail.expected 的可读约束描述。"""
    t = prop["type"]
    if t == "bool":
        return "bool true/false"
    if t == "string":
        return "string 长度<=4096"
    if prop.get("values"):
        return "%s 枚举 %s" % (
            t, ",".join(str(v["value"]) for v in prop["values"]),
        )
    if prop.get("range"):
        return "%s %d..%d" % (t, prop["range"][0], prop["range"][1])
    limits = {"uint8": (0, 255), "uint16": (0, 65535), "uint32": (0, 4294967295)}
    lo, hi = limits.get(t, (None, None))
    return "%s %s..%s" % (t, lo, hi)


def _validate_value(item):
    """按清单类型校验单个 value，失败抛 PropertyError(INVALID_PROPERTY_VALUE)。"""
    siid, piid = item["siid"], item["piid"]
    prop = item["prop"]
    value = item["raw"].get("value")
    t = prop["type"]

    bad = lambda: PropertyError(
        "INVALID_PROPERTY_VALUE",
        "属性值类型或范围非法（siid=%d/piid=%d）" % (siid, piid),
        {
            "siid": siid, "piid": piid,
            "expected": _expected_text(prop),
            "actual": value,
        },
    )

    if t == "bool":
        # 严格 JSON 布尔：拒绝 "on"、1、0 等
        if not isinstance(value, bool):
            raise bad()
        return bool(value)

    # 以下均为整数类型：bool 必须优先排除
    if t in ("uint8", "uint16", "uint32"):
        if not isinstance(value, int) or isinstance(value, bool):
            raise bad()
        lo, hi = {"uint8": (0, 255), "uint16": (0, 65535),
                  "uint32": (0, 4294967295)}[t]
        if not (lo <= value <= hi):
            raise bad()
        if prop.get("range") and not (prop["range"][0] <= value <= prop["range"][1]):
            raise bad()
        if prop.get("values") and value not in [v["value"] for v in prop["values"]]:
            raise bad()
        return value

    if t == "string":
        if not isinstance(value, str) or len(value) > 4096:
            raise bad()
        return value  # 原样透传，不解析内容

    raise bad()


def validate_items(items):
    """写请求全量校验（§2.2），返回可直接下发 MIoT 的归一化列表。

    每项形如 {"siid": int, "piid": int, "value": <校验后的合法值>}。
    校验顺序：白名单 → 只读 → 类型/范围；全部通过后才返回，保证原子下发。
    """
    resolved = resolve_items(items)
    # resolve_items 保持输入顺序，直接 zip 对齐 raw 与清单定义
    normalized = []
    for raw, item in zip(items, resolved):
        item["raw"] = raw
        if item["prop"]["access"] == "r":
            raise PropertyError(
                "PROPERTY_READ_ONLY",
                "该属性为只读，不可设置（siid=%d/piid=%d）" % (item["siid"], item["piid"]),
                {"siid": item["siid"], "piid": item["piid"]},
            )
        normalized.append({
            "siid": item["siid"],
            "piid": item["piid"],
            "value": _validate_value(item),
        })
    return normalized
