# 准备与启动

这份文档从“克隆项目”开始，走完第一次启动：确认 Python、取得设备 token、填写配置、启动服务、打开网页。

## 1. 环境要求

- Python 3.8 或更高版本，已加入 `PATH`。
- 运行服务的电脑与插座处于同一个局域网 / 同一网段。
- 不需要安装 Python 包，不需要 Node、数据库或前端构建。
- 建议先确认端口 `8080` 没有被其他程序占用；服务只支持单实例运行。

```bash
python --version
```

如果提示找不到 `python`，请把 Python 安装目录加入 `PATH`，或改用解释器绝对路径运行后面的命令。

## 2. 第一次使用：准备设备信息

项目运行需要每台设备的三个值：设备 ID（`did`）、32 位十六进制 token，以及一个在本项目内使用的设备 `id`（如 `living-room-plug`）。

### 2.1 已有 token

如果你已经从米家 App、其他工具或之前的配置中得到 token，直接跳到 [2.3 写入 devices.json](#23-写入-devicesjson)。

### 2.2 没有 token：先用外部工具获取

**本项目不内置 token 提取器，也不依赖任何第三方 Python 包。** 如果还没有 token，需要先使用小区或米家生态常见的外部工具，从米家账号/设备信息中取得 `did` 和 `token`：

- [Xiaomi Cloud Tokens Extractor](https://github.com/PiotrMachowski/Xiaomi-cloud-tokens-extractor)：独立的米家云端 token 提取工具，按项目 README 运行，登录米家账号后输出设备名称、`did`、`token` 等信息。
- [python-miio：Legacy methods for obtaining tokens](https://python-miio.readthedocs.io/en/latest/legacy_token_extraction.html)：python-miio 文档中关于旧式 token 获取方式的说明。

使用外部工具时注意：

- 按该工具的说明操作；不同版本、不同账号环境可能需要不同的验证步骤。
- 只在可信电脑上运行，不要把米家账号密码、验证码、token 或导出文件发给别人。
- 拿到 `did` 和 `token` 后，只需要把这两个值复制到本项目的 `devices.json`；本项目不会自动读取其他项目的配置。
- token 是控制设备的敏感凭证。不要提交 `devices.json`，也不要把它放进截图、聊天记录或公开网盘。

### 2.3 写入 devices.json

`devices.json` 位于项目根目录，已经在 `.gitignore` 中，不会被提交。最小可用配置如下（把示例值替换成你的设备值）：

```json
{
  "version": 1,
  "devices": [
    {
      "id": "living-room-plug",
      "name": "客厅插座",
      "did": 1234567890,
      "token": "<32位十六进制token>",
      "ip": "192.168.1.20"
    }
  ]
}
```

字段说明：

| 字段 | 必填 | 说明 |
|---|---|---|
| `id` | 是 | 本项目内使用的唯一标识，只能用小写字母、数字和连字符，例如 `living-room-plug` |
| `name` | 是 | 网页显示名称 |
| `did` | 是 | 米家设备 ID，正整数 |
| `token` | 是 | 32 位十六进制 token，大小写均可；不要外泄 |
| `ip` | 否 | 设备当前 IPv4 地址；不填或填 `"auto"` 时运行时尝试广播发现 |
| `mac` | 否 | 展示和诊断用 |
| `enabled` | 否 | 默认 `true`；设为 `false` 后设备仍显示，但拒绝控制 |
| `model` / `port` / `timeout` / `retry` / `discover_timeout` / `power_siid` / `power_piid` / `verify` | 否 | 设备级覆盖；通常继承默认值即可 |

默认值：型号 `yutai.plug.socn1`、设备 UDP 端口 `54321`、超时 `2.0` 秒、重试 `2` 次、控制后回读校验 `true`。这些是设备协议参数，和网页端口 `8080` 无关。

如果使用多台设备，继续往 `devices` 数组里追加对象，并确保每个 `id` 唯一。修改配置后需要重启服务。

> token 安全：`devices.json` 含明文 token；API 只返回脱敏后的 `token_masked`，日志不会记录 token。如果 token 泄露，应在米家侧重置设备 token，并更新本项目配置。

## 3. 启动服务

在项目目录中任选一种方式。

### 3.1 直接运行

```bash
python server.py --host 0.0.0.0 --port 8080
```

看到类似输出即启动成功：

```text
已加载 1 台设备：living-room-plug
服务已启动：http://0.0.0.0:8080  （Ctrl+C 停止）
```

### 3.2 Windows 双击

双击 `start.bat`。脚本会寻找 Python，然后启动服务；窗口不要关闭。

### 3.3 Linux / macOS / Git Bash

```bash
sh start.sh
```

或者先执行 `chmod +x start.sh`，再 `./start.sh`。

### 3.4 常用启动参数

| 参数 | 默认值 | 说明 |
|---|---|---|
| `--host` | `0.0.0.0` | 监听地址；设为 `127.0.0.1` 则只允许本机访问 |
| `--port` | `8080` | 网页和 API 共用的端口 |
| `--config` | 项目目录下的 `devices.json` | 设备配置文件 |
| `--static` | 项目目录下的 `web/` | 网页静态目录 |
| `--countdowns` | 项目目录下的 `countdowns.json` | 服务端倒计时持久化文件 |
| `--cors-origin` | 空 | 同源使用留空；只有跨源浏览器调用才需要设置 |

对应的环境变量是 `MIIO_HOST`、`MIIO_PORT`、`MIIO_CONFIG`、`MIIO_STATIC`、`MIIO_COUNTDOWNS`、`MIIO_CORS_ORIGIN`，命令行参数优先。完整参数：

```bash
python server.py --help
```

## 4. 打开网页

本机浏览器访问：

```text
http://127.0.0.1:8080/
```

局域网其他设备访问：

```text
http://<运行服务机器的局域网IP>:8080/
```

例如服务机器局域网 IP 是 `192.168.1.12`，则访问 `http://192.168.1.12:8080/`。其他设备打不开时，依次检查：

1. 启动参数是否为 `--host 0.0.0.0`；
2. 防火墙是否放行该端口；
3. 手机/电脑是否与服务机器在同一网段。

## 5. 停止服务

在运行服务的终端按 `Ctrl+C`。不要同时启动多个 `server.py`：服务只支持单实例，否则 `countdowns.json` 会互相覆盖。

## 6. 启动后的最小检查

浏览器能打开页面后，可以先做三个只读检查：

```bash
curl "http://127.0.0.1:8080/api/health"
curl "http://127.0.0.1:8080/api/devices?include_disabled=true"
curl "http://127.0.0.1:8080/api/devices/living-room-plug/state"
```

`/api/health` 返回 `status: "ok"` 表示服务已就绪；`/state` 返回 `power: "on"` 或 `"off"` 表示设备通信正常。如果返回错误，按错误码检查设备 IP、token、局域网和 `devices.json`。

下一步：[网页使用](web.md)；如果要用程序控制插座，见 [API 使用](api.md)。
