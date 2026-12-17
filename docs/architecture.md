# 架构说明

SmartPlug 是一个单进程的局域网控制台：Python 标准库提供 HTTP 服务与网页静态文件，后端直接通过 miio 协议访问插座，不依赖米家云端。

## 1. 总览

```text
┌──────────────────────────────┐
│ 浏览器（web/）               │
│  插座墙 · 看板 · 设备详情    │
└──────────────┬───────────────┘
               │ HTTP（同源）
┌──────────────▼───────────────┐
│ server.py                    │
│  HTTP、静态文件、CORS、装配   │
└──────────────┬───────────────┘
               │ /api/*
┌──────────────▼───────────────┐
│ api.py                       │
│  路由、请求校验、错误映射     │
└───┬───────────┬───────────┬──┘
    │           │           │
    ▼           ▼           ▼
config.py   capabilities.py  timer_manager.py
devices.json 属性白名单        countdowns.json
    │           │           │
    └───────────┴─────┬─────┘
                      ▼
                miio_core.py
                状态/属性/锁
                      │
                      ▼
                   plug.py
                miio 协议收发
                      │ UDP 54321
                      ▼
              yutai.plug.socn1
```

两条请求路径最终都走同一条设备访问链：

- **网页请求**：浏览器加载 `web/` 静态文件；页面里的 API 请求走 `/api/*`。
- **程序请求**：curl、PowerShell、Python 或其他 HTTP 客户端直接请求 `/api/*`。

网页和 API 不各自保存设备状态；它们只是同一组 API 的两个调用方。

## 2. 模块分工

| 文件 | 角色 |
|---|---|
| `server.py` | HTTP 入口。解析请求、读写 JSON、托管 `web/`、处理 CORS、解析启动参数、启动/停止倒计时管理器 |
| `api.py` | API 路由和 handler。负责请求体校验、调用 `miio_core`、把业务结果或异常转换成统一 JSON 响应 |
| `miio_core.py` | 设备操作层。实时读状态、设置状态、翻转、读写属性、发现/刷新 IP；按设备 id 使用 `RLock` 串行化写操作 |
| `plug.py` | miio 协议实现。负责握手、token 校验、UDP 收发、MIoT 命令编码等底层细节 |
| `config.py` | 读取、校验、合并 `devices.json`，按 id 查找设备，token 脱敏，原子写回显式修改（如 IP） |
| `capabilities.py` | 当前型号的 10 项属性白名单、属性类型/范围校验、读请求的 `siid/piid` 解析 |
| `timer_manager.py` | 服务端倒计时：守护线程按秒检查任务，线程池执行关闭命令，`countdowns.json` 持久化与重启恢复，失败退避重试 |
| `start.bat` / `start.sh` | 面向 Windows 和 POSIX shell 的启动脚本 |
| `devices.json` | 本地设备配置，含 token；不提交 |
| `countdowns.json` | 服务端倒计时任务；运行时自动生成，不提交 |
| `web/` | 零构建前端：`index.html`、`js/` ES 模块、`style/` CSS、`dev/codec-test.html` 自测页 |
| `tests/` | 特性/契约回归测试；用合成 token 和替身设备响应，不接触真机 |
| `docs/` | 使用文档、架构、数据结构、开发参考和截图 |

## 3. 一次请求发生了什么

### 3.1 查询电源

```text
GET /api/devices/living-room-plug/state
  → server.py 解析 HTTP
  → api.py 找设备、检查 enabled
  → miio_core.get_state() 实时读取设备
  → 返回 {power, mode, reachable, ip, checked_at, request_id}
```

不会从内存或缓存返回旧状态；设备通信失败会映射为错误响应。

### 3.2 设置电源

```text
PUT /api/devices/living-room-plug/state?verify=true
  → api.py 校验 power 为 on/off（或布尔）
  → miio_core.set_state() 获取该设备的锁
  → 发送设置命令
  → verify=true 时回读并比较
  → 返回 {power, verified, mode, ip, request_id}
```

`POST /toggle` 在同一个设备锁内完成“读当前状态 → 写相反状态”，避免两个翻转互相覆盖。

### 3.3 读写属性

`GET /api/devices/{id}/properties` 在一次设备命令中批量读取属性；`?items=2/1,4/1` 只读取指定属性。`PUT /api/devices/{id}/properties` 先按 `capabilities.py` 全量校验，全部合法后才下发；任意一项不合法则整单拒绝。属性写默认不强制回读，`?verify=true` 才会回读比较。

### 3.4 服务端倒计时

`POST /api/devices/{id}/countdown` 创建任务后，任务写入 `countdowns.json`，由 `TimerManager` 的后台线程计时。到点后通过线程池调用 `miio_core.set_state(..., False)`，复用设备锁、超时重试和回读校验。任务状态只表示“关闭命令”的执行情况，不等于设备真实状态；真实状态仍以 `/state` 实时读取为准。

## 4. 并发与状态边界

- **设备电源和属性不缓存**：`/state`、`/properties` 每次都实时问设备。
- **唯一持久化的业务状态是倒计时任务**：保存在 `countdowns.json`。
- **按设备加锁**：同一设备的读、写和倒计时触发共享 `device_lock`，避免 UDP 串包和读改写竞态。
- **多个请求之间不是事务**：两个写入按执行顺序生效，后执行者覆盖先执行者；“读到某个值”不保证之后不会被别的客户端改掉。
- **单实例运行**：多个服务进程会各自写 `countdowns.json`，互相覆盖；部署时只运行一个进程。
- **无认证、无会话**：任何能访问端口的人都可以控制设备，只适合可信内网。

## 5. 配置和运行参数

`devices.json` 是设备配置的唯一来源。`server.py` 启动时校验配置，不合法会报错退出；`--config`、`--static`、`--countdowns` 可以分别替换配置文件、网页目录和倒计时文件路径。

倒计时文件损坏或结构不符时，服务会打印警告并按空任务启动，不阻断核心控制；`devices.json` 不合法则会直接拒绝启动。

更详细的字段说明和字节格式见 [data-model.md](data-model.md)。
