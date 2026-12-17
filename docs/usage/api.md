# API 使用

SmartPlug 的网页和 API 共用同一个服务端。程序调用 API 可以直接改变插座电源，也可以读写属性、设置服务端倒计时。

- 基础地址：`http://127.0.0.1:8080`（或服务机器的局域网 IP + 端口）。
- 设备 id 从 `GET /api/devices` 获取；本文示例使用 `living-room-plug`。
- 请求和响应都是 JSON；有请求体时设置 `Content-Type: application/json`。
- 没有认证头、Cookie 或会话。只适合可信内网。
- 每个响应通常带 `request_id`，排查问题时保留它。

## 1. 先读状态

```bash
BASE="http://127.0.0.1:8080"
ID="living-room-plug"

curl "$BASE/api/health"
curl "$BASE/api/devices?include_disabled=true"
curl "$BASE/api/devices/$ID/state"
```

下面的 curl 示例使用 Bash / Git Bash 的单引号写法。Windows PowerShell 里可以直接用 `Invoke-RestMethod`：

```powershell
$base = "http://127.0.0.1:8080"
$id = "living-room-plug"
Invoke-RestMethod "$base/api/health"
Invoke-RestMethod "$base/api/devices/$id/state"
```

如果坚持在 PowerShell 里用 `curl.exe`，JSON 请求体要写成转义双引号，例如：

```powershell
curl.exe -X PUT "http://127.0.0.1:8080/api/devices/living-room-plug/state?verify=true" `
  -H "Content-Type: application/json" `
  -d '{\"power\":\"on\"}'
```

`GET /api/devices/{id}/state` 每次实时读取设备，成功时返回类似：

```json
{
  "id": "living-room-plug",
  "power": "off",
  "mode": "miot",
  "reachable": true,
  "ip": "192.168.1.20",
  "checked_at": "2026-12-17T18:17:03+08:00",
  "request_id": "..."
}
```

## 2. 改变开关状态

### 开启

```bash
curl -X PUT "$BASE/api/devices/$ID/state?verify=true" \
  -H "Content-Type: application/json" \
  -d '{"power":"on"}'
```

### 关闭

```bash
curl -X PUT "$BASE/api/devices/$ID/state?verify=true" \
  -H "Content-Type: application/json" \
  -d '{"power":"off"}'
```

### 再读一次确认

```bash
curl "$BASE/api/devices/$ID/state"
```

`power` 接受 `"on"` / `"off"`，也接受 JSON 布尔值 `true` / `false`。`verify=true` 要求服务端写入后回读；不写 `verify` 时使用设备配置中的默认值（默认开启回读）。

写入成功时返回类似：

```json
{
  "id": "living-room-plug",
  "power": "on",
  "mode": "miot",
  "verified": true,
  "ip": "192.168.1.20",
  "request_id": "..."
}
```

### 翻转

```bash
curl -X POST "$BASE/api/devices/$ID/toggle?verify=true" \
  -H "Content-Type: application/json" \
  -d '{}'
```

翻转接口在服务端按设备锁串行执行“先读后写”，返回翻转后的 `power` 和 `verified`。

### PowerShell 写法

```powershell
$base = "http://127.0.0.1:8080"
$id = "living-room-plug"

Invoke-RestMethod -Method Put `
  -Uri "$base/api/devices/$id/state?verify=true" `
  -ContentType "application/json" `
  -Body '{"power":"on"}'

Invoke-RestMethod "$base/api/devices/$id/state"
```

### Python（只用标准库）

```python
import json
import urllib.request

BASE = "http://127.0.0.1:8080"
DEVICE = "living-room-plug"


def call(method, path, body=None):
    data = None if body is None else json.dumps(body).encode("utf-8")
    req = urllib.request.Request(
        BASE + path,
        data=data,
        method=method,
        headers={"Content-Type": "application/json"},
    )
    with urllib.request.urlopen(req, timeout=15) as resp:
        return json.load(resp)


print(call("GET", f"/api/devices/{DEVICE}/state"))
print(call("PUT", f"/api/devices/{DEVICE}/state?verify=true", {"power": "on"}))
print(call("GET", f"/api/devices/{DEVICE}/state"))
```

上面的 curl、PowerShell 和 Python 示例都会真实改变插座状态；运行前确认插座上的负载安全。

## 3. 常用接口

| 方法 | 路径 | 用途 |
|---|---|---|
| `GET` | `/api/health` | 服务健康状态、设备数量、活动倒计时数量 |
| `GET` | `/api/devices` | 设备列表（含脱敏 token） |
| `GET` | `/api/devices/{id}/state` | 实时读取电源状态 |
| `PUT` | `/api/devices/{id}/state` | 设置电源：`{"power":"on"}` 或 `{"power":"off"}` |
| `POST` | `/api/devices/{id}/toggle` | 翻转电源 |
| `GET` | `/api/capabilities/properties` | 读取 10 项属性清单元数据（不访问设备） |
| `GET` | `/api/devices/{id}/properties` | 读取属性；`?items=2/1,4/1` 可只读指定项 |
| `PUT` | `/api/devices/{id}/properties` | 写单个或批量属性 |
| `POST` | `/api/devices/{id}/countdown` | 新建 / 重设服务端定时关闭 |
| `GET` | `/api/devices/{id}/countdown` | 查询该设备最近一条倒计时任务 |
| `DELETE` | `/api/devices/{id}/countdown` | 取消该设备的服务端倒计时 |
| `GET` | `/api/countdowns` | 列出倒计时任务；`?active_only=true` 只看活动任务 |
| `GET` | `/api/discover` | 通过局域网广播发现设备 |
| `POST` | `/api/devices/{id}/refresh` | 刷新设备 IP |
| `PATCH` | `/api/devices/{id}` | 持久化设备 IP，例如 `{"ip":"192.168.1.20"}` |

## 4. 属性读写

属性读写使用 `siid/piid`。先查看清单，拿到属性定义和类型：

```bash
curl "$BASE/api/capabilities/properties"
curl "$BASE/api/devices/$ID/properties?items=2/1,4/1"
```

写入单个属性：

```bash
curl -X PUT "$BASE/api/devices/$ID/properties?verify=true" \
  -H "Content-Type: application/json" \
  -d '{"siid":4,"piid":1,"value":true}'
```

批量写入：

```bash
curl -X PUT "$BASE/api/devices/$ID/properties?verify=true" \
  -H "Content-Type: application/json" \
  -d '{"items":[{"siid":4,"piid":1,"value":true},{"siid":7,"piid":7,"value":false}]}'
```

注意：

- `value` 必须是清单定义的类型：`bool` 用 JSON 布尔，`uint8/uint16/uint32` 用 JSON 整数，`string` 用 JSON 字符串。
- 电源开关建议优先使用专用 `/state` 接口；`/properties` 也可以读写 `2/1`，但该属性要求 JSON 布尔值。
- 属性写默认不强制回读；加 `?verify=true` 才会在写入后回读校验。
- 只读属性（如设备故障 `2/3`）写入会返回 `PROPERTY_READ_ONLY`（HTTP 409）。
- 批量写入先整体校验；任何一项不合法，整个请求拒绝，一项都不会下发到设备。

## 5. 服务端倒计时

创建 60 秒后关闭：

```bash
curl -X POST "$BASE/api/devices/$ID/countdown" \
  -H "Content-Type: application/json" \
  -d '{"duration_seconds":60,"action":"off"}'
```

也支持 `{"duration_minutes":5,"action":"off"}`。查询、取消、列出：

```bash
curl "$BASE/api/devices/$ID/countdown"
curl -X DELETE "$BASE/api/devices/$ID/countdown"
curl "$BASE/api/countdowns?active_only=true"
```

同一设备最多一个活动倒计时，重新创建会覆盖旧任务。倒计时由服务端计时并写入 `countdowns.json`，关闭网页后仍会执行。

## 6. 错误处理

错误响应结构：

```json
{
  "error": {
    "code": "DEVICE_TIMEOUT",
    "message": "设备响应超时",
    "device_id": "living-room-plug",
    "retryable": true
  },
  "request_id": "..."
}
```

常见错误：

| HTTP | code | 含义 |
|---:|---|---|
| 400 | `BAD_REQUEST` | 请求参数或 JSON 格式错误 |
| 400 | `INVALID_PROPERTY_VALUE` | 属性类型、范围或枚举不合法 |
| 400 | `PROPERTY_NOT_SUPPORTED` | 属性不在白名单中 |
| 404 | `DEVICE_NOT_FOUND` | 设备 id 不存在 |
| 409 | `DEVICE_DISABLED` | 设备在配置中禁用 |
| 409 | `PROPERTY_READ_ONLY` | 尝试写入只读属性 |
| 409 | `VERIFY_FAILED` | 写入后回读不一致 |
| 502 | `AUTH_FAILED` | 设备 token 错误或握手失败 |
| 502 | `COMMAND_FAILED` | 设备拒绝命令或执行失败 |
| 503 | `DEVICE_OFFLINE` / `DISCOVERY_FAILED` | 设备离线，或广播未发现设备 |
| 504 | `DEVICE_TIMEOUT` | 设备响应超时 |

排查时保留响应中的 `request_id`，对照服务端日志定位。

## 7. 网页和 API 同时使用

### 7.1 同一台设备，同一个服务端

网页和 API 不是两套状态：它们通过同一个 `server.py` 访问同一台设备。服务端不缓存电源状态和属性值，`GET /state`、`GET /properties` 每次都实时询问设备：

- API 的 `PUT /state` 或 `POST /toggle` 改变的是设备真实状态；
- 网页下一次轮询或手动回读会看到这个变化；
- 网页上点击开关后，API 的 `GET /state` 也能立即读到新状态。

### 7.2 网页如何同步 API 的修改

- 电源状态：页面在前台且自动刷新开启时按设置的间隔轮询，默认 10 秒；也可以点“刷新全部”或设备详情里的“回读设备状态”立即刷新。
- 本地定时 / 属性：网页不会自动轮询这些属性；外部程序修改后，点“刷新全部”或详情里的“回读设备状态”重新读取。
- 服务端倒计时：网页和 API 共用同一批任务，页面显示活动任务和剩余时间。

### 7.3 并发与覆盖

- 服务端对同一设备的写操作使用设备锁串行化，避免两个写命令同时改设备造成底层竞态。
- 多次请求之间不是事务：网页和程序几乎同时写同一个属性时，后执行的写入会覆盖先执行的写入。
- 需要确认结果时使用 `?verify=true`，并在写入后重新 `GET /state` 或 `GET /properties`。
- 不要把网页显示当作缓存真相；设备真实状态始终以设备回读或 `GET /state` 为准。

当前版本已用真实插座验证：API 的 `PUT /state?verify=true` 可以开启、关闭并回读；网页点击“刷新全部”后能看到 API 修改后的状态；网页开启后，API 的 `GET /state` 读到 `on`。

更多接口细节和错误码语义见 [架构说明](../architecture.md)；配置、倒计时任务和定时字节格式见 [数据结构](../data-model.md)。
