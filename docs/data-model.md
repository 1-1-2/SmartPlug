# 数据结构

这份文档说明 SmartPlug 运行时涉及的主要数据：设备配置、属性、服务端倒计时任务，以及定时类属性在设备里的字节格式。它是当前实现的 AS IS 描述，不是历史变更记录。

## 1. devices.json

`devices.json` 是设备配置的唯一来源，位于项目根目录，默认不提交到 Git。

```json
{
  "version": 1,
  "defaults": {
    "model": "yutai.plug.socn1",
    "port": 54321,
    "timeout": 2.0,
    "retry": 2,
    "discover_timeout": 2.0,
    "power_siid": 2,
    "power_piid": 1,
    "verify": true
  },
  "devices": [
    {
      "id": "living-room-plug",
      "name": "客厅插座",
      "did": 1234567890,
      "token": "<32位十六进制token>",
      "ip": "192.168.1.20",
      "mac": "02:00:00:00:00:01",
      "enabled": true
    }
  ]
}
```

根字段：

| 字段 | 类型 | 说明 |
|---|---|---|
| `version` | integer | 配置格式版本，当前只支持 `1` |
| `defaults` | object | 全局默认值；设备级字段可覆盖同名项 |
| `devices` | array | 至少一项；设备顺序即网页显示顺序 |

设备字段：

| 字段 | 必填 | 说明 |
|---|---|---|
| `id` | 是 | URL 安全且唯一的标识，正则 `^[a-z0-9][a-z0-9-]{0,63}$` |
| `name` | 是 | 显示名称，非空字符串 |
| `did` | 是 | 米家设备 ID，正整数 |
| `token` | 是 | 32 位十六进制字符串；敏感字段 |
| `ip` | 否 | 设备 IPv4；空字符串或 `"auto"` 时运行时尝试广播发现 |
| `mac` | 否 | 展示和诊断用 |
| `enabled` | 否 | 默认 `true`；`false` 时设备仍列出，但拒绝控制 |
| `model` / `port` / `timeout` / `retry` / `discover_timeout` / `power_siid` / `power_piid` / `verify` | 否 | 设备级覆盖；一般继承 `defaults` |

启动校验失败会直接报错退出。`GET /api/devices` 只返回脱敏后的 `token_masked`，不会返回明文 token。

## 2. 属性清单与读写形状

### 2.1 当前型号的 10 项属性

`capabilities.py` 是属性白名单和校验规则的唯一来源；前端通过 `GET /api/capabilities/properties` 动态渲染。

| key | 中文名 | siid / piid | 类型 | 读写 | 范围 / 枚举 |
|---|---|---|---|---|---|
| `power` | 电源开关 | 2 / 1 | bool | rw | `true` / `false`；建议优先用 `/state` |
| `power_memory` | 通电后状态 / 断电记忆 | 2 / 2 | uint8 | rw | `0`=断电记忆，`1`=上电关，`2`=上电开 |
| `fault` | 设备故障 | 2 / 3 | uint8 | r | 只读，返回原始值 |
| `indicator` | 面板灯 | 4 / 1 | bool | rw | `true` / `false` |
| `indicator_dnd` | 面板灯勿扰模式 | 7 / 1 | string | rw | 设备协议定义的字符串 |
| `cycle_timer` | 循环定时 | 7 / 2 | string | rw | 13 字节 hex |
| `double_click_countdown` | 双击倒计时关闭 | 7 / 4 | uint16 | rw | `0..1439`，单位分钟 |
| `momentary_mode` | 点动模式 | 7 / 6 | uint32 | rw | `0..4294967295`；编码见开发文档 |
| `child_lock` | 童锁 | 7 / 7 | bool | rw | `true` / `false` |
| `local_timer` | 本地定时 | 7 / 8 | string | rw | 21 字节 hex |

类型校验规则：

- `bool`：只接受 JSON 布尔值；`"on"`、`"true"`、`1` 都不接受。
- `uint8` / `uint16` / `uint32`：JSON 整数，不能是布尔；有 `values` 时必须是枚举之一，有 `range` 时还要落在范围内。
- `string`：JSON 字符串，长度不超过 4096，后端不解析内容。
- 批量写先做整体校验，任何一项不合法都不会下发。

### 2.2 属性读取响应

```json
{
  "id": "living-room-plug",
  "mode": "miot",
  "ip": "192.168.1.20",
  "values": [
    {"siid": 2, "piid": 1, "code": 0, "value": false},
    {"siid": 4, "piid": 1, "code": 0, "value": true}
  ],
  "checked_at": "2026-12-17T18:18:31+08:00",
  "request_id": "..."
}
```

单个属性失败用 `values[].code != 0` 表示，`value` 为 `null`；通信层成功时 HTTP 仍可能返回 200。通道级错误（设备离线、超时、token 错误等）则走统一错误响应。

## 3. 服务端倒计时 countdowns.json

`countdowns.json` 保存服务端倒计时任务，是运行期唯一的业务状态文件。它由 `timer_manager.py` 原子写入，默认权限收紧为 `0600`。

```json
{
  "version": 1,
  "tasks": [
    {
      "id": "cd-20261217-abcd1234",
      "device_id": "living-room-plug",
      "action": "off",
      "status": "scheduled",
      "created_at": "2026-12-17T18:20:00+08:00",
      "created_ts": 1797502800,
      "fire_at_ts": 1797503100,
      "duration_seconds": 300,
      "attempts": 0,
      "last_error": null,
      "next_retry_at": null,
      "next_retry_at_ts": null,
      "finished_at": null
    }
  ]
}
```

任务字段：

| 字段 | 说明 |
|---|---|
| `id` | 任务唯一标识，`cd-日期-随机串` |
| `device_id` | 目标设备 id |
| `action` | 当前仅支持 `off` |
| `status` | `scheduled` / `retrying` / `firing` / `fired` / `failed` / `cancelled` |
| `created_at` / `created_ts` | 创建时间（展示用 ISO 字符串 / 判定用 epoch 秒） |
| `fire_at_ts` | 计划触发时间，epoch 秒 |
| `duration_seconds` | 创建时的时长，`1..86400` 秒 |
| `attempts` | 已尝试次数，最多 3 次 |
| `last_error` | 最近一次失败的错误码 |
| `next_retry_at` / `next_retry_at_ts` | 退避重试时间 |
| `finished_at` | 终态时间；活动任务为 `null` |

行为要点：

- 同一设备最多一个活动任务；重新创建会覆盖旧活动任务。
- 到点后调用设备关闭命令；任务 `fired` 只表示命令成功，不代表设备状态一定已变化；真实状态以 `GET /state` 为准。
- 失败按 `30 / 60 / 120` 秒退避重试，最多 3 次。
- 服务重启会恢复活动任务；文件损坏或版本不符时降级为空任务启动，不阻断核心控制。
- 只保留最多 100 条历史任务，活动任务不会因淘汰被删除。

## 4. 定时属性编码

四个结构化属性在设备里是 hex 字符串或整数。详细的字节级规格和校验和算法见 [开发参考：定时编码](development/timer-codec.md)。

### 4.1 本地定时 `local_timer`（7/8，21 字节）

```text
AA 13 [组1 6字节] [组2 6字节] [组3 6字节] SUM
```

每组 6 字节：

```text
[标志][开启时][开启分][关闭时][关闭分][星期掩码]
```

标志位：

- `bit0`：本组启用；
- `bit1`：定时开启子开关；
- `bit2`：定时关闭子开关；
- 高位保留，读回时原样保留。

星期掩码：

- `bit1`=周一，`bit2`=周二，`bit3`=周三，`bit4`=周四，`bit5`=周五，`bit6`=周六，`bit7`=周日；
- `bit0` 未用于星期；`0x00` 表示不重复（执行一次）。

总开关不是独立存储位：任一组的 `bit0` 为 1 时 App 显示总开关开；关闭总开关会清除三组的 `bit0`；三组全停用时不能直接打开总开关，启用任一组会自动打开。

### 4.2 循环定时 `cycle_timer`（7/2，13 字节）

```text
AA 0C [标志][开启时][开启分][关闭时][关闭分][开启时长时][开启时长分][关闭时长时][关闭时长分][星期掩码] SUM
```

- 标志 `bit0`：定时总开关；
- 标志 `bit1..bit2`：结束状态（关闭 / 开启 / 保持原来状态）；
- 星期掩码：`bit0`=周日、`bit1`=周一……`bit6`=周六；注意它与本地定时的星期位序不同。

### 4.3 其他结构化属性

- `indicator_dnd`：8 字节 `AA 06 enabled startH startM endH endM SUM`。
- `momentary_mode`：uint32，`(flags << 16) | seconds`；`flags` 的 `bit8` 表示启用，`bit0` 表示默认关闭。
- `double_click_countdown`：uint16 分钟数，`0..1439`。

## 5. 错误响应

所有业务错误使用统一结构：

```json
{
  "error": {
    "code": "DEVICE_TIMEOUT",
    "message": "设备响应超时",
    "device_id": "living-room-plug",
    "retryable": true,
    "detail": null
  },
  "request_id": "..."
}
```

常见错误码：`BAD_REQUEST`、`INVALID_PROPERTY_VALUE`、`PROPERTY_NOT_SUPPORTED`、`PROPERTY_READ_ONLY`、`DEVICE_NOT_FOUND`、`DEVICE_DISABLED`、`VERIFY_FAILED`、`AUTH_FAILED`、`COMMAND_FAILED`、`DEVICE_OFFLINE`、`DISCOVERY_FAILED`、`DEVICE_TIMEOUT`、`INTERNAL_ERROR`。完整 HTTP 映射见 [usage/api.md](usage/api.md#6-错误处理)。
