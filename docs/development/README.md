# 开发参考

这个目录面向需要改代码或查底层格式的贡献者。普通使用请看 [使用方式](../usage/README.md)。

- [定时编码](timer-codec.md)：循环定时、本地定时、面板灯勿扰、点动模式的字节级格式。
- [测试替身](test-double.md)：回归测试如何替换设备响应，以及它不证明什么。

## 运行测试

测试只依赖 Python 标准库，不需要真实插座：

```bash
python -m unittest discover -s tests -v
```

测试在临时目录写入测试用 `devices.json` / `countdowns.json`，使用合成 token 和替身设备响应，不接触真实设备。

前端编码自测页：启动服务后访问 `/dev/codec-test.html`，不需要设备参与。
