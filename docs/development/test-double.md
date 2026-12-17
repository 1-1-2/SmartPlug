# 测试替身

## 测试覆盖什么

`tests/` 用标准库 `unittest` 驱动真实 HTTP 请求，锁定应用层行为：

- 健康检查、设备列表与 token 脱敏；
- 电源读取、设置、翻转、刷新、发现；
- 属性清单、单属性/批量读写、只读拒绝、范围校验；
- 服务端倒计时的创建、查询、取消、列表和错误结构；
- 前端静态文件、编码自测页、页面关键资源引用。

测试中的 token 是合成值（例如 32 个 `f`），设备 IP 也是假地址，不接触真实插座。

## 替身边界

测试只替换 `miio_core` 的公开函数，例如 `get_state`、`set_state`、`toggle`、`discover`、`get_properties`、`set_properties`。`server.py`、`api.py`、`config.py`、`timer_manager.py`、`capabilities.py` 等应用层模块使用真实实现。

这样做的目的，是在不依赖设备的前提下验证：

1. HTTP 路由、请求体校验、错误映射；
2. 设备配置加载和 token 脱敏；
3. 倒计时任务状态和持久化流程；
4. 网页静态资源与纯前端编解码自测。

## 它不证明什么

这层测试**不证明 miio 协议正确性**，也不证明真实设备的加密握手、时间戳处理或固件行为。设备响应用的是替身返回值；真实协议问题需要真机验证。定时字节编码的独立样本和自测见 [timer-codec.md](timer-codec.md)；真机操作后的回读、电源写入和端到端界面检查由人工/设备验证承担。

## 运行

```bash
python -m unittest discover -s tests -v
```

测试会在临时目录生成测试用 `devices.json` / `countdowns.json`，结束后自动清理。若 `python` 不在 `PATH`，请使用 Python 解释器绝对路径。

前端编码自测不需要设备：

```text
http://127.0.0.1:8080/dev/codec-test.html
```
