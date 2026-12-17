#!/usr/bin/env python3
"""server.py — HTTP 传输层：线程服务、JSON 收发、静态前端托管、CORS、启动装配。

API 契约（错误映射、REST handlers、路由、统一分发）在 api.py；本模块只负责把
HTTP 请求解析后交给 api.handle()，并把 (status, payload) 写回。零第三方依赖。

用法：
    python server.py                       # 默认 0.0.0.0:8080
    python server.py --port 9000 --host 127.0.0.1
    MIIO_PORT=9000 python server.py
"""
import argparse
import json
import mimetypes
import os
import sys
import uuid
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import urlparse, parse_qs

import api
import config as config_mod
import timer_manager

HERE = os.path.dirname(os.path.abspath(__file__))


class Handler(BaseHTTPRequestHandler):
    server_version = "MiiOWeb/1.0"
    protocol_version = "HTTP/1.1"

    @property
    def ctx(self):
        return self.server.app_ctx

    def log_message(self, fmt, *args):
        sys.stderr.write("[%s] %s - %s\n" % (self.log_date_time_string(), self.client_address[0], fmt % args))

    # ---------- 响应工具 ----------

    def _send_json(self, status, payload, extra_headers=None):
        data = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Cache-Control", "no-store")
        for k, v in (extra_headers or {}).items():
            self.send_header(k, v)
        self.end_headers()
        if self.command != "HEAD":
            self.wfile.write(data)

    def _cors_headers(self):
        if not self.ctx.cors_origin:
            return {}
        return {
            "Access-Control-Allow-Origin": self.ctx.cors_origin,
            "Access-Control-Allow-Methods": "GET, PUT, POST, PATCH, DELETE, OPTIONS",
            "Access-Control-Allow-Headers": "Content-Type",
        }

    def _read_body(self):
        length = int(self.headers.get("Content-Length", "0") or 0)
        if length <= 0:
            return {}
        if length > 64 * 1024:
            raise api.ApiError("BAD_REQUEST", "请求体过大")
        raw = self.rfile.read(length)
        try:
            obj = json.loads(raw.decode("utf-8"))
        except (ValueError, UnicodeDecodeError):
            raise api.ApiError("BAD_REQUEST", "请求体不是合法 JSON")
        if not isinstance(obj, dict):
            raise api.ApiError("BAD_REQUEST", "请求体必须是 JSON 对象")
        return obj

    # ---------- 静态文件 ----------

    def _serve_static(self, path):
        if path in ("/", ""):
            path = "/index.html"
        rel = path.lstrip("/")
        target = os.path.abspath(os.path.join(self.ctx.static_dir, rel))
        base = self.ctx.static_dir
        if target != base and not target.startswith(base + os.sep):
            self._send_json(*api.ApiError("NOT_FOUND", "资源不存在").to_payload(uuid.uuid4().hex))
            return
        if not os.path.isfile(target):
            self._send_json(*api.ApiError("NOT_FOUND", "资源不存在").to_payload(uuid.uuid4().hex))
            return
        ctype = mimetypes.guess_type(target)[0] or "application/octet-stream"
        if ctype.startswith("text/") or ctype in ("application/javascript", "application/json"):
            ctype += "; charset=utf-8"
        with open(target, "rb") as f:
            data = f.read()
        self.send_response(200)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        if self.command != "HEAD":
            self.wfile.write(data)

    # ---------- 分发 ----------

    def _dispatch(self):
        parsed = urlparse(self.path)
        path = parsed.path
        query = parse_qs(parsed.query)
        request_id = uuid.uuid4().hex
        try:
            if path.startswith("/api/"):
                body = self._read_body() if self.command in ("PUT", "POST", "PATCH") else {}
                status, payload = api.handle(self.ctx, self.command, path, query, body, request_id)
                self._send_json(status, payload, self._cors_headers())
            else:
                if self.command not in ("GET", "HEAD"):
                    self._send_json(*api.ApiError("METHOD_NOT_ALLOWED").to_payload(request_id))
                    return
                self._serve_static(path)
        except api.ApiError as e:
            self._send_json(*e.to_payload(request_id), extra_headers=self._cors_headers())
        except Exception as e:  # 兜底：绝不外泄堆栈
            self._send_json(*api.map_error_payload(e, request_id), extra_headers=self._cors_headers())

    def do_GET(self):
        self._dispatch()

    def do_HEAD(self):
        self._dispatch()

    def do_PUT(self):
        self._dispatch()

    def do_POST(self):
        self._dispatch()

    def do_PATCH(self):
        self._dispatch()

    def do_DELETE(self):
        self._dispatch()  # 契约未定义 DELETE → 由路由层返回 METHOD_NOT_ALLOWED 405

    def do_OPTIONS(self):
        # CORS 预检（同源部署通常不需要）
        self.send_response(204)
        for k, v in self._cors_headers().items():
            self.send_header(k, v)
        self.send_header("Content-Length", "0")
        self.end_headers()


def main(argv=None):
    parser = argparse.ArgumentParser(description="无状态局域网米家插座控制 Web 服务")
    parser.add_argument("--host", default=os.environ.get("MIIO_HOST", "0.0.0.0"),
                        help="监听地址（默认 0.0.0.0，环境变量 MIIO_HOST）")
    parser.add_argument("--port", type=int, default=int(os.environ.get("MIIO_PORT", "8080")),
                        help="监听端口（默认 8080，环境变量 MIIO_PORT）")
    parser.add_argument("--config", default=os.environ.get("MIIO_CONFIG", api.DEFAULT_CONFIG),
                        help="devices.json 路径")
    parser.add_argument("--static", default=os.environ.get("MIIO_STATIC", api.DEFAULT_STATIC),
                        help="前端静态目录（默认 <root>/web）")
    parser.add_argument("--countdowns", default=os.environ.get("MIIO_COUNTDOWNS", api.DEFAULT_COUNTDOWNS),
                        help="倒计时持久化文件（默认 <root>/countdowns.json，环境变量 MIIO_COUNTDOWNS）")
    parser.add_argument("--cors-origin", default=os.environ.get("MIIO_CORS_ORIGIN", ""),
                        help="CORS 允许的 Origin（同源部署留空即可）")
    args = parser.parse_args(argv)

    # 启动即校验配置：失败快速报错退出
    try:
        store = config_mod.ConfigStore(args.config)
    except config_mod.ConfigError as e:
        sys.stderr.write("配置加载失败：%s\n" % e)
        return 2

    # 倒计时服务：构造即加载/恢复；countdowns.json 损坏按 D6 降级，不阻断核心控制
    # 注意：本服务不支持多实例（部署约束，见契约 §4.6 D8）
    timer_mgr = timer_manager.TimerManager(store, args.countdowns)

    ctx = api.AppContext(store, args.static, timer_mgr)
    ctx.cors_origin = args.cors_origin
    server = ThreadingHTTPServer((args.host, args.port), Handler)
    server.app_ctx = ctx
    server.daemon_threads = True

    sys.stderr.write("已加载 %d 台设备：%s\n" % (len(store.devices()), ", ".join(store.all_ids())))
    sys.stderr.write("服务已启动：http://%s:%d  （Ctrl+C 停止）\n" % (args.host, args.port))
    try:
        timer_mgr.start()  # 守护线程 + 线程池，只需一次
        server.serve_forever()
    except KeyboardInterrupt:
        sys.stderr.write("\n正在停止...\n")
    finally:
        timer_mgr.stop()   # 先停在途倒计时并落盘，再关闭监听 socket
        server.server_close()
    return 0


if __name__ == "__main__":
    sys.exit(main())
