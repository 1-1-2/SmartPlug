"""特征测试：通过 HTTP API 接缝锁定当前端点行为。

约束与例外（见 docs/development/test-double.md）：
- 断言走 HTTP 接缝，不查文件或数据库；唯一例外是设备响应替身。
- 替身只替换 miio_core 的公开函数（白名单，由 test_patch_targets_are_whitelisted
  兜底）；server/config/timer_manager/capabilities 等应用层模块禁止替换。
- 替身值来源：合成值（无真机可录），2026-12-14，机型 yutai.plug.socn1。
  禁止从被测代码反推期望值。
- 能力边界：本套件不证明协议正确性，只锁定应用层的契约行为；
  协议正确性由真机冒烟清单承担（README.md「部署后的健康检查」）。
- 使用临时目录保存测试配置和倒计时文件，测试结束后清理，无跨测试残留。

运行：python -m unittest discover -s tests -v
"""
import json
import os
import shutil
import sys
import tempfile
import threading
import time
import unittest
import urllib.error
import urllib.request
from http.server import ThreadingHTTPServer
from unittest import mock

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, ROOT)

import api as api_mod  # noqa: E402
import config as config_mod  # noqa: E402
import server as server_mod  # noqa: E402
import timer_manager  # noqa: E402


class QuietHandler(server_mod.Handler):
    """继承真实 Handler，只静音访问日志（测试输出干净）；行为一致。"""

    def log_message(self, fmt, *args):
        pass


FAKE_DEVICE = {
    "id": "test-plug",
    "name": "测试插座",
    "did": 12345,
    "token": "f" * 32,  # 合成值，明确非真实凭证
    "ip": "192.168.1.50",
    "enabled": True,
}

DEVICE = "test-plug"

# 替身白名单：只有设备层公开函数可被替换（spec.md 测试决策）
PATCH_WHITELIST = {
    "get_state", "set_state", "toggle", "refresh", "discover",
    "get_properties", "set_properties",
}


class ApiCharacterizationTest(unittest.TestCase):
    """在临时端口起真实 HTTP 服务，设备层用录制响应替换。"""

    def setUp(self):
        self._tmp = tempfile.TemporaryDirectory(prefix="smartplug-test-")
        self._dir = self._tmp.name
        cfg_path = os.path.join(self._dir, "devices.json")
        self._countdowns_path = os.path.join(self._dir, "countdowns.json")
        with open(cfg_path, "w", encoding="utf-8") as f:
            json.dump({"version": 1, "devices": [FAKE_DEVICE]}, f)
        store = config_mod.ConfigStore(cfg_path)
        timers = timer_manager.TimerManager(store, self._countdowns_path)
        ctx = api_mod.AppContext(store, os.path.join(ROOT, "web"), timers)
        ctx.cors_origin = ""
        self.httpd = ThreadingHTTPServer(("127.0.0.1", 0), QuietHandler)
        self.httpd.app_ctx = ctx
        self.httpd.daemon_threads = True
        self.base = "http://127.0.0.1:%d" % self.httpd.server_port
        self._thread = threading.Thread(target=self.httpd.serve_forever, daemon=True)
        self._thread.start()
        # 显式绕过系统代理：局域网/本机地址不应经 HTTP_PROXY（README 排障提示）
        self.opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))

    def tearDown(self):
        self.httpd.shutdown()
        self.httpd.server_close()
        self._thread.join(timeout=5)
        for name in ("devices.json", "countdowns.json"):
            p = os.path.join(self._dir, name)
            if os.path.exists(p):
                os.unlink(p)
        self._tmp.cleanup()

    def request(self, method, path, body=None):
        data = None
        headers = {}
        if body is not None:
            data = json.dumps(body).encode("utf-8")
            headers["Content-Type"] = "application/json"
        req = urllib.request.Request(self.base + path, data=data, headers=headers, method=method)
        try:
            with self.opener.open(req, timeout=5) as resp:
                return resp.status, json.loads(resp.read().decode("utf-8"))
        except urllib.error.HTTPError as e:
            return e.code, json.loads(e.read().decode("utf-8"))

    def _device(self, name, **kwargs):
        """录制设备层某函数的一次调用，返回 mock.patch 上下文。"""
        if name not in PATCH_WHITELIST:
            raise AssertionError("替身目标不在白名单：%s" % name)
        return mock.patch.object(api_mod.miio_core, name, **kwargs)

    def test_patch_targets_are_whitelisted(self):
        """Guard: every _device(\"...\") target in this file is whitelisted."""
        import re
        with open(__file__, "r", encoding="utf-8") as f:
            src = f.read()
        targets = re.findall(r"self\._device\(\s*[\"']([^\"']+)[\"']", src)
        self.assertTrue(targets)  # 确实扫到了调用
        for name in targets:
            self.assertIn(name, PATCH_WHITELIST)

    # ---------- 无需设备的端点 ----------

    def test_health_returns_contract_fields(self):
        status, payload = self.request("GET", "/api/health")
        self.assertEqual(status, 200)
        self.assertEqual(payload["status"], "ok")
        self.assertEqual(payload["version"], 1)
        self.assertEqual(payload["device_count"], 1)
        self.assertEqual(payload["countdown_active"], 0)
        self.assertIn("request_id", payload)

    def test_list_devices_masks_token(self):
        status, payload = self.request("GET", "/api/devices")
        self.assertEqual(status, 200)
        self.assertEqual(len(payload["devices"]), 1)
        d = payload["devices"][0]
        self.assertEqual(d["id"], DEVICE)
        self.assertEqual(d["token_masked"], "ffff" + "*" * 24 + "ffff")
        self.assertNotIn("token", d)
        self.assertTrue(d["has_token"])

    def test_get_device_by_id(self):
        status, payload = self.request("GET", "/api/devices/%s" % DEVICE)
        self.assertEqual(status, 200)
        self.assertEqual(payload["id"], DEVICE)
        self.assertEqual(payload["did"], 12345)
        self.assertTrue(payload["enabled"])
        self.assertNotIn("token", payload)  # 明文凭证不外泄

    def test_capabilities_lists_ten_properties(self):
        status, payload = self.request("GET", "/api/capabilities/properties")
        self.assertEqual(status, 200)
        self.assertEqual(payload["model"], "yutai.plug.socn1")
        self.assertEqual(len(payload["properties"]), 10)
        keys = {p["key"] for p in payload["properties"]}
        self.assertIn("indicator", keys)          # 面板灯（GLOSSARY canonical）
        self.assertIn("cycle_timer", keys)
        self.assertIn("local_timer", keys)

    # ---------- 设备层录制响应：通断 ----------

    def test_get_state_returns_on(self):
        with self._device("get_state", return_value=(True, "miot", "192.168.1.50")):
            status, payload = self.request("GET", "/api/devices/%s/state" % DEVICE)
        self.assertEqual(status, 200)
        self.assertEqual(payload["power"], "on")
        self.assertEqual(payload["mode"], "miot")
        self.assertTrue(payload["reachable"])

    def test_set_state_returns_target_and_verified(self):
        with self._device("set_state", return_value=(False, "miot", "192.168.1.50")):
            status, payload = self.request("PUT", "/api/devices/%s/state" % DEVICE, {"power": "off"})
        self.assertEqual(status, 200)
        self.assertEqual(payload["power"], "off")
        self.assertTrue(payload["verified"])

    def test_toggle_returns_flipped_state(self):
        with self._device("toggle", return_value=(True, "miot", "192.168.1.50")):
            status, payload = self.request("POST", "/api/devices/%s/toggle" % DEVICE)
        self.assertEqual(status, 200)
        self.assertEqual(payload["power"], "on")

    def test_refresh_reports_ip_change(self):
        with self._device("refresh", return_value=("192.168.1.99", "192.168.1.50", {})):
            status, payload = self.request("POST", "/api/devices/%s/refresh" % DEVICE)
        self.assertEqual(status, 200)
        self.assertTrue(payload["changed"])
        self.assertEqual(payload["discovered_ip"], "192.168.1.99")

    def test_discover_returns_devices(self):
        with self._device("discover", return_value={12345: "192.168.1.50"}):
            status, payload = self.request("GET", "/api/discover")
        self.assertEqual(status, 200)
        self.assertEqual(payload["devices"], [{"did": 12345, "ip": "192.168.1.50"}])

    # ---------- 设备层录制响应：属性读写 ----------

    def test_get_properties_returns_recorded_values(self):
        values = [{"siid": 4, "piid": 1, "value": True}]
        with self._device("get_properties", return_value=(values, "miot", "192.168.1.50")):
            status, payload = self.request(
                "GET", "/api/devices/%s/properties?items=4/1" % DEVICE)
        self.assertEqual(status, 200)
        self.assertEqual(payload["values"], values)

    def test_set_properties_rejects_read_only(self):
        with self._device("set_properties"):
            status, payload = self.request(
                "PUT", "/api/devices/%s/properties" % DEVICE,
                {"siid": 2, "piid": 3, "value": 1},  # fault 只读
            )
        self.assertEqual(status, 409)
        self.assertEqual(payload["error"]["code"], "PROPERTY_READ_ONLY")
        self.assertIn("request_id", payload)

    def test_set_properties_success(self):
        # 面板灯（siid=4/piid=1，bool 可写）：成功写入返回契约的 results 结构
        results = [{"siid": 4, "piid": 1, "value": True}]
        recorded = (results, "miot", "192.168.1.50")
        with self._device("set_properties", return_value=recorded):
            status, payload = self.request(
                "PUT", "/api/devices/%s/properties" % DEVICE,
                {"siid": 4, "piid": 1, "value": True},
            )
        self.assertEqual(status, 200)
        self.assertEqual(payload["results"], results)

    def test_set_properties_rejects_unsupported(self):
        # 不在白名单的属性（siid=99/piid=99）→ PROPERTY_NOT_SUPPORTED
        with self._device("set_properties"):
            status, payload = self.request(
                "PUT", "/api/devices/%s/properties" % DEVICE,
                {"siid": 99, "piid": 99, "value": 1},
            )
        self.assertEqual(status, 400)
        self.assertEqual(payload["error"]["code"], "PROPERTY_NOT_SUPPORTED")
        self.assertIn("request_id", payload)

    def test_set_properties_rejects_invalid_value(self):
        # bool 属性传字符串 → INVALID_PROPERTY_VALUE，detail 带 expected/actual
        with self._device("set_properties"):
            status, payload = self.request(
                "PUT", "/api/devices/%s/properties" % DEVICE,
                {"siid": 4, "piid": 1, "value": "on"},
            )
        self.assertEqual(status, 400)
        self.assertEqual(payload["error"]["code"], "INVALID_PROPERTY_VALUE")
        self.assertEqual(payload["error"]["detail"]["siid"], 4)
        self.assertIn("expected", payload["error"]["detail"])

    def test_get_and_set_properties_batch(self):
        # HTTP-only 接缝下，批量读"展开了哪些 items"不可观察（values 由设备层返回）；
        # 这里只锁定可从响应观察的：无 items 的批量读被接受、values 字段透传；
        # items 数组的批量写入口被接受、results 字段透传。
        recorded_read = ([{"siid": 4, "piid": 1, "value": True}], "miot", "192.168.1.50")
        with self._device("get_properties", return_value=recorded_read):
            status, payload = self.request("GET", "/api/devices/%s/properties" % DEVICE)
        self.assertEqual(status, 200)
        self.assertEqual(payload["values"], recorded_read[0])

        results = [
            {"siid": 4, "piid": 1, "value": True},
            {"siid": 7, "piid": 7, "value": False},  # 童锁
        ]
        with self._device("set_properties", return_value=(results, "miot", "192.168.1.50")):
            status, payload = self.request(
                "PUT", "/api/devices/%s/properties" % DEVICE,
                {"items": [
                    {"siid": 4, "piid": 1, "value": True},
                    {"siid": 7, "piid": 7, "value": False},
                ]},
            )
        self.assertEqual(status, 200)
        self.assertEqual(payload["results"], results)

    # ---------- 服务端倒计时（真实 TimerManager，不触发到点） ----------

    def test_countdown_lifecycle(self):
        status, created = self.request(
            "POST", "/api/devices/%s/countdown" % DEVICE, {"duration_seconds": 3600})
        self.assertEqual(status, 200)
        self.assertEqual(created["status"], "scheduled")
        self.assertEqual(created["device_id"], DEVICE)

        status, fetched = self.request("GET", "/api/devices/%s/countdown" % DEVICE)
        self.assertEqual(status, 200)
        self.assertEqual(fetched["id"], created["id"])

        status, listing = self.request("GET", "/api/countdowns")
        self.assertEqual(status, 200)
        self.assertEqual(len(listing["countdowns"]), 1)
        self.assertIn("now_ts", listing)

        status, cancelled = self.request("DELETE", "/api/devices/%s/countdown" % DEVICE)
        self.assertEqual(status, 200)
        self.assertTrue(cancelled["cancelled"])
        self.assertEqual(cancelled["status"], "cancelled")

    def test_countdown_invalid_duration(self):
        status, payload = self.request(
            "POST", "/api/devices/%s/countdown" % DEVICE, {"duration_seconds": 0})
        self.assertEqual(status, 400)
        self.assertEqual(payload["error"]["code"], "INVALID_DURATION")

    # ---------- 错误结构：契约统一外壳 ----------

    def test_not_found_has_error_envelope(self):
        status, payload = self.request("GET", "/api/devices/nope/state")
        self.assertEqual(status, 404)
        self.assertEqual(payload["error"]["code"], "DEVICE_NOT_FOUND")
        self.assertEqual(payload["error"]["device_id"], "nope")
        self.assertIn("request_id", payload)


class TimerRecoveryTest(unittest.TestCase):
    """ticket 04：重启恢复分支。用文件夹具构造种子状态，
    经 GET /api/countdowns 接缝验证恢复后的任务状态（不 mock 内部逻辑）。"""

    def _make_task(self, task_id, device_id, status, **overrides):
        now = int(time.time())
        task = {
            "id": task_id,
            "device_id": device_id,
            "action": "off",
            "created_at": "2026-12-14T00:00:00+00:00",
            "created_ts": now - 60,
            "fire_at_ts": now - 10,
            "duration_seconds": 60,
            "status": status,
            "attempts": 0,
            "last_error": None,
            "next_retry_at_ts": None,
            "finished_at": None,
        }
        task.update(overrides)
        return task

    def _start_with_seed(self, payload=None, raw_text=None):
        """把种子写入临时目录的 countdowns.json，构造真实 TimerManager
        并起 HTTP 服务；返回 (opener, base, shutdown)。payload 为 dict 时 JSON 序列化，
        raw_text 非 None 时原样写入（用于文件损坏场景）。"""
        self._dir = tempfile.mkdtemp(prefix="smartplug-test-")
        cfg_path = os.path.join(self._dir, "devices.json")
        self._countdowns_path = os.path.join(self._dir, "countdowns.json")
        with open(cfg_path, "w", encoding="utf-8") as f:
            json.dump({"version": 1, "devices": [FAKE_DEVICE]}, f)
        with open(self._countdowns_path, "w", encoding="utf-8") as f:
            if raw_text is not None:
                f.write(raw_text)
            else:
                json.dump(payload, f)
        store = config_mod.ConfigStore(cfg_path)
        timers = timer_manager.TimerManager(store, self._countdowns_path)
        ctx = api_mod.AppContext(store, os.path.join(ROOT, "web"), timers)
        ctx.cors_origin = ""
        httpd = ThreadingHTTPServer(("127.0.0.1", 0), QuietHandler)
        httpd.app_ctx = ctx
        httpd.daemon_threads = True
        base = "http://127.0.0.1:%d" % httpd.server_port
        thread = threading.Thread(target=httpd.serve_forever, daemon=True)
        thread.start()
        opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))

        def shutdown():
            httpd.shutdown()
            httpd.server_close()
            thread.join(timeout=5)
            for p in (cfg_path, self._countdowns_path):
                if os.path.exists(p):
                    os.unlink(p)
            shutil.rmtree(self._dir, ignore_errors=True)

        return opener, base, shutdown

    def _list_countdowns(self, opener, base):
        req = urllib.request.Request(base + "/api/countdowns")
        with opener.open(req, timeout=5) as resp:
            return json.loads(resp.read().decode("utf-8"))["countdowns"]

    def test_recover_device_deleted_marks_failed(self):
        # 设备已从 devices.json 移除 → 该任务恢复为 failed，last_error=DEVICE_NOT_FOUND
        task = self._make_task("cd-deleted", "deleted-plug", "scheduled")
        opener, base, shutdown = self._start_with_seed(
            {"version": 1, "tasks": [task]})
        try:
            tasks = self._list_countdowns(opener, base)
            self.assertEqual(len(tasks), 1)
            self.assertEqual(tasks[0]["status"], "failed")
            self.assertEqual(tasks[0]["last_error"], "DEVICE_NOT_FOUND")
        finally:
            shutdown()

    def test_recover_firing_interrupt_reschedules(self):
        # 触发途中退出（firing）→ 保守重排为 scheduled，fire_at_ts 拉到 <= now
        task = self._make_task("cd-firing", DEVICE, "firing",
                               fire_at_ts=int(time.time()) + 500)
        opener, base, shutdown = self._start_with_seed(
            {"version": 1, "tasks": [task]})
        try:
            tasks = self._list_countdowns(opener, base)
            self.assertEqual(len(tasks), 1)
            self.assertEqual(tasks[0]["status"], "scheduled")
            # 原 fire_at_ts 在未来（+500s），重排后被拉到 <= now → remaining 接近 0
            self.assertLessEqual(tasks[0]["remaining_seconds"], 2)
        finally:
            shutdown()

    def test_recover_skips_corrupt_records(self):
        # 损坏记录（非法 status、非 int 字段）被跳过，合法记录保留
        good = self._make_task("cd-good", DEVICE, "scheduled")
        bad_status = self._make_task("cd-bad-status", DEVICE, "bogus")
        bad_field = self._make_task("cd-bad-field", DEVICE, "scheduled", attempts="x")
        opener, base, shutdown = self._start_with_seed(
            {"version": 1, "tasks": [good, bad_status, bad_field]})
        try:
            tasks = self._list_countdowns(opener, base)
            ids = [t["id"] for t in tasks]
            self.assertEqual(ids, ["cd-good"])
        finally:
            shutdown()

    def test_recover_corrupt_file_degrades_to_empty(self):
        # 文件非 JSON → D6 降级为空任务启动，服务照常
        opener, base, shutdown = self._start_with_seed(raw_text="not json at all")
        try:
            tasks = self._list_countdowns(opener, base)
            self.assertEqual(tasks, [])
        finally:
            shutdown()


if __name__ == "__main__":
    unittest.main()
