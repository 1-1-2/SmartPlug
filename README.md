# SmartPlug

> 一个跑在局域网里的米家插座控制台：网页能点，程序也能调。

SmartPlug 用来查看和控制米家插座（当前适配 `yutai.plug.socn1`）。它直接走局域网 miio 协议，不经过米家云端，不需要登录，也没有数据库和第三方 Python 依赖。启动一个 Python 进程，就可以同时得到网页控制面板和一套 REST API。

![插座墙：四台演示设备分别显示开启、关闭、状态未知和已禁用](docs/assets/screenshots/wall.png)

*截图使用演示数据，展示四种设备状态；IP、DID、token 掩码等标识已替换为示例值，不是实际设备清单。*

## 能做什么

- **网页控制**：插座墙、看板时间轴、设备详情抽屉；点一下开关，状态会回读。
- **API 控制**：用 curl、PowerShell、Python 或其他 HTTP 客户端读取电源、设置开关、翻转电源。
- **设备属性**：读取/写入 10 项属性，包括通电后状态、面板灯、勿扰、童锁等。
- **本地定时**：三组独立的定时，每组可设置启用、定时开启、定时关闭、时间和重复星期。
- **循环定时 / 点动模式**：在网页里用结构化控件编辑，保存时自动拼字节并计算校验和。
- **服务端倒计时**：由服务端计时并写入 `countdowns.json`，关闭网页或重启服务后仍按计划执行。
- **多设备**：在 `devices.json` 里追加设备即可；网页按设备卡片展示，API 用设备 `id` 访问。

## 快速开始

1. 准备 `devices.json`（没有 token？见 [准备与启动](docs/usage/setup.md)）。
2. 启动服务：

   ```bash
   python server.py --host 0.0.0.0 --port 8080
   ```

3. 打开 `http://127.0.0.1:8080/`；程序调用 API 的入口是 `http://127.0.0.1:8080/api/`。

Windows 也可以双击 `start.bat`，Linux / macOS / Git Bash 可以执行 `sh start.sh`。服务只支持单实例运行。

## 它是怎么工作的

```text
浏览器（web/）                         curl / Python / 其他程序
      │                                      │
      └──────────────┬───────────────────────┘
                     │ HTTP（同源 / JSON）
                     ▼
                server.py
          HTTP、静态文件、启动装配
                     │
                     ▼
                  api.py
          路由、校验、错误映射
          ┌──────────┼──────────┐
          ▼          ▼          ▼
     config.py   capabilities.py  timer_manager.py
    devices.json   属性白名单       countdowns.json
          └──────────┼──────────┘
                     ▼
                miio_core.py
              状态 / 属性 / 设备锁
                     │
                     ▼
                  plug.py
               miio 协议收发
                     │ UDP 54321
                     ▼
             yutai.plug.socn1
```

网页和 API 共用同一条设备访问链：后端不缓存电源状态和属性值，`GET /state`、`GET /properties` 每次实时问设备；服务端唯一持久化的业务状态是倒计时任务。

## 目录与脚本

### 根目录脚本

| 文件 | 角色 |
|---|---|
| `server.py` | HTTP 服务入口：静态文件、JSON、CORS、启动参数、装配倒计时管理器 |
| `api.py` | API 路由和 handler：请求校验、调用设备层、错误映射 |
| `miio_core.py` | 设备操作层：状态、属性、发现/刷新、按设备加锁 |
| `plug.py` | miio 协议实现：握手、token 校验、UDP 收发、命令编码 |
| `config.py` | 读取/校验/合并 `devices.json`，脱敏 token，原子写回 |
| `capabilities.py` | 当前型号的属性白名单、类型/范围校验 |
| `timer_manager.py` | 服务端倒计时：后台计时、重试、持久化、重启恢复 |
| `start.bat` / `start.sh` | Windows / POSIX shell 启动脚本 |

### 设备配置与运行时文件

| 文件 | 说明 |
|---|---|
| `devices.json` | 设备清单与 token；需要自己创建，已忽略，不提交 |
| `countdowns.json` | 服务端倒计时任务；运行时自动生成，已忽略 |
| `plug_config.json` | 底层 miio 配置；含敏感信息，已忽略 |

### 网页、测试和文档

| 目录 | 说明 |
|---|---|
| `web/` | 零构建前端：`index.html`、`js/` 原生 ES 模块、`style/` 样式、`dev/codec-test.html` 编码自测页 |
| `tests/` | 标准库 `unittest` 回归测试；合成 token + 设备替身，不接触真机 |
| `docs/` | 使用文档、架构说明、数据结构、开发参考和截图 |

## 文档

- [使用方式总览](docs/usage/README.md)
  - [准备与启动](docs/usage/setup.md)：token 获取、`devices.json`、启动/停止、局域网访问
  - [网页使用](docs/usage/web.md)：界面区域、功能、截图的演示状态、刷新与回读
  - [API 使用](docs/usage/api.md)：curl / PowerShell / Python 示例、接口表、错误处理、网页与 API 同时使用
- [架构说明](docs/architecture.md)：模块分工、请求流程、并发与状态边界
- [数据结构](docs/data-model.md)：`devices.json`、`countdowns.json`、属性清单、定时字节格式
- [术语表](docs/glossary.md)
- [开发参考](docs/development/README.md)：定时编码、测试替身、运行测试

## 能力边界

- 当前适配型号是 `yutai.plug.socn1`；其他型号需要验证属性和定时编码后再使用。
- 本项目不做米家云端接入、账号管理或远程公网穿透。
- **没有认证和权限控制**，只适合可信内网；不要把端口暴露到公网。
- 只支持单实例运行；多个服务进程会互相覆盖 `countdowns.json`。
- 服务端倒计时和设备本地倒计时是两个功能：前者由运行服务的电脑计时，后者由插座固件计时。
- 已验证电源读写、开关控制、定时编码与 App/设备回读一致；未覆盖高位注入和到点真实通断实验。

## 测试

```bash
python -m unittest discover -s tests -v
```

前端编码自测：启动服务后打开 `http://127.0.0.1:8080/dev/codec-test.html`。

## 安全提示

- `devices.json` 含明文设备 token，API 只返回脱敏值。不要把配置文件、截图或 token 发给别人。
- 服务没有登录，任何能访问 `8080` 端口的人都可以控制插座。
- 停止服务：在运行终端按 `Ctrl+C`；不要同时启动多个服务进程。
