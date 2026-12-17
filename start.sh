#!/usr/bin/env sh
# ============================================================
# 米家插座控制 Web 服务 - POSIX shell 启动脚本（Linux / macOS / Git Bash，v2）
# 用法：sh start.sh   或   chmod +x start.sh && ./start.sh
# 停止：按 Ctrl+C
# 说明：工作区会生成 countdowns.json（服务端倒计时持久化，含设备 id 与操作历史），
#       请勿删除；本服务只支持单实例，切勿重复启动多个进程。
# ============================================================

# === 改端口：只改下面这一行的数字即可（例如改成 9000）===
PORT=8080

cd "$(dirname "$0")" || exit 1

echo ""
echo "  米家插座控制服务正在启动..."
echo "  监听端口：$PORT"
echo "  本机访问：http://127.0.0.1:$PORT/"
echo "  局域网访问：http://本机IP:$PORT/   （本机IP 可用 ipconfig / ifconfig 查看）"
echo "  停止服务：按 Ctrl+C"
echo ""

# 用 python（而非 python3）以兼容 Windows 环境；exec 让 Ctrl+C 信号正确传递
exec python server.py --host 0.0.0.0 --port "$PORT"
