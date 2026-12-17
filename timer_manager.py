#!/usr/bin/env python3
"""timer_manager.py — 服务端倒计时。

零第三方依赖，纯标准库：守护线程每秒 tick + ThreadPoolExecutor 触发 +
countdowns.json 原子持久化 + 重启恢复 + 失败退避重试 + 优雅关闭。

设计要点：
- 唯一持久化的业务状态是倒计时任务；设备开关态 / 属性值一律不缓存，触发时
  复用 miio_core.set_state(cfg, False)（含 device_lock、超时重试、IP 自愈、verify）。
- 倒计时状态 ≠ 设备真实状态：任务 fired 只代表命令下发成功，设备真实态以 /state 实时读为准。
- 所有 _tasks 变更与落盘都在 _lock 内；持锁期间绝不发 UDP（tick 只判定+投递线程池）。
- **不支持多实例**：两个进程各自写 countdowns.json 会互相覆盖；部署必须保证单实例（D8）。
"""

import concurrent.futures
import json
import math
import os
import sys
import tempfile
import threading
import time
from datetime import datetime, timezone

import config as config_mod
import miio_core

VERSION = 1
TICK_SECONDS = 1.0
MAX_WORKERS = 4
MAX_ATTEMPTS = 3
BACKOFF = {1: 30, 2: 60, 3: 120}
MAX_RECORDS = 100
ACTIVE_STATUSES = ("scheduled", "retrying", "firing")
TERMINAL_STATUSES = ("fired", "failed", "cancelled")
RETRYABLE_CODES = {"DEVICE_OFFLINE", "DEVICE_TIMEOUT", "VERIFY_FAILED", "INTERNAL_ERROR"}
NON_RETRYABLE_CODES = {
    "AUTH_FAILED", "CONFIG_ERROR", "DEVICE_NOT_FOUND", "DEVICE_DISABLED",
    "COMMAND_FAILED", "BAD_REQUEST",
}
MIN_DURATION = 1
MAX_DURATION = 86400


def _now_iso():
    return datetime.now(timezone.utc).astimezone().isoformat(timespec="seconds")


def _iso_from_ts(ts):
    if ts is None:
        return None
    try:
        return datetime.fromtimestamp(int(ts), timezone.utc).astimezone().isoformat(
            timespec="seconds"
        )
    except (ValueError, OSError, TypeError, OverflowError):
        return None


def _warn(msg):
    sys.stderr.write("[timer_manager] %s\n" % msg)


def _error_code(exc):
    """底层异常 → 错误码；顺序与 server.py::_map_exception 严格一致。"""
    if isinstance(exc, config_mod.ConfigError):
        return "CONFIG_ERROR"
    if isinstance(exc, miio_core.AuthError):
        return "AUTH_FAILED"
    if isinstance(exc, miio_core.DeviceOfflineError):
        return "DEVICE_OFFLINE"
    if isinstance(exc, miio_core.VerificationError):
        return "VERIFY_FAILED"
    if isinstance(exc, miio_core.NetworkError):
        return "DEVICE_TIMEOUT"
    if isinstance(exc, miio_core.CommandError):
        return "COMMAND_FAILED"
    return "INTERNAL_ERROR"


class TimerManager:
    """进程内单例倒计时服务。构造即加载并恢复，start() 启动守护线程。"""

    def __init__(self, config_store, path):
        self.store = config_store
        self.path = os.path.abspath(path)
        self._lock = threading.RLock()
        self._stop_event = threading.Event()
        self._tasks = {}          # id -> dict（即持久化记录）
        self._executor = None
        self._tick_thread = None
        self._started = False
        self._stopped = False
        # 创建序：created_ts 只有秒精度，同一秒内新建/覆盖时用它区分"最近一条"
        self._seq = 0
        self._order = {}          # id -> 单调递增序号（不落盘，不改变持久化 schema）
        self._recover()
        # 注释：单实例约束靠部署保证（D8），代码内不加文件锁。

    # ---------- 持久化 ----------

    def _persist(self):
        """原子写 countdowns.json（同目录临时文件 + fsync + os.replace）。调用方持 _lock。"""
        tasks = list(self._tasks.values())
        # 超量淘汰：只淘汰最旧的终态任务，active 任务永不淘汰
        if len(tasks) > MAX_RECORDS:
            active = [t for t in tasks if t.get("status") in ACTIVE_STATUSES]
            terminal = [t for t in tasks if t.get("status") not in ACTIVE_STATUSES]
            terminal.sort(
                key=lambda t: (t.get("finished_at") or t.get("created_at") or "", t.get("created_ts", 0))
            )
            keep = MAX_RECORDS - len(active)
            if keep < 0:
                keep = 0
            tasks = active + terminal[:keep]
            self._tasks = {t["id"]: t for t in tasks}

        payload = {"version": VERSION, "tasks": tasks}
        directory = os.path.dirname(self.path) or "."
        fd, tmp_path = tempfile.mkstemp(prefix=".countdowns-", suffix=".json", dir=directory)
        try:
            with os.fdopen(fd, "w", encoding="utf-8") as f:
                json.dump(payload, f, ensure_ascii=False, indent=2)
                f.write("\n")
                f.flush()
                os.fsync(f.fileno())
            os.chmod(tmp_path, 0o600)  # 含设备 id 与操作历史，收紧权限
            os.replace(tmp_path, self.path)
        except Exception:
            if os.path.exists(tmp_path):
                try:
                    os.unlink(tmp_path)
                except OSError:
                    pass
            raise

    def _recover(self):
        """加载并恢复任务。文件损坏/版本不符 → 降级为空任务启动（D6），不阻断核心控制。"""
        now = int(time.time())
        try:
            with open(self.path, "r", encoding="utf-8") as f:
                raw = json.load(f)
        except FileNotFoundError:
            with self._lock:
                return  # 首次启动，文件还不存在
        except (ValueError, UnicodeDecodeError, OSError) as e:
            _warn("countdowns.json 加载失败，降级为空任务启动：%s" % e)
            raw = None

        if raw is not None and (not isinstance(raw, dict) or raw.get("version") != VERSION
                                or not isinstance(raw.get("tasks"), list)):
            _warn("countdowns.json 版本/结构不符（version=%r），降级为空任务启动"
                  % (raw.get("version") if isinstance(raw, dict) else type(raw).__name__))
            raw = None

        known_ids = set(self.store.all_ids())
        with self._lock:
            if raw is None:
                self._tasks = {}
            else:
                for record in raw["tasks"]:
                    if not self._valid_record(record):
                        _warn("跳过损坏的倒计时记录：%r" % (record,))
                        continue
                    task = dict(record)
                    device_id = task["device_id"]
                    if device_id not in known_ids:
                        task["status"] = "failed"
                        task["last_error"] = "DEVICE_NOT_FOUND"
                        task["finished_at"] = _now_iso()
                        task["next_retry_at_ts"] = None
                    elif task["status"] == "firing":
                        # 服务在触发中途退出，无法确认命令是否送达 → 保守重投一次
                        # （目标态 off 幂等，重复下发安全，见契约 §4.4）
                        task["status"] = "scheduled"
                        task["fire_at_ts"] = min(int(task["fire_at_ts"]), now)
                    elif task["status"] == "retrying":
                        if not isinstance(task.get("next_retry_at_ts"), int):
                            task["next_retry_at_ts"] = now
                    self._tasks[task["id"]] = task
                    self._seq += 1
                    self._order[task["id"]] = self._seq
            try:
                self._persist()
            except Exception as e:
                _warn("countdowns.json 恢复落盘失败（继续运行）：%s" % e)

    @staticmethod
    def _valid_record(record):
        """恢复时的字段完整性校验；action/status 非法直接跳过。"""
        if not isinstance(record, dict):
            return False
        if record.get("action") != "off":
            return False
        if record.get("status") not in ACTIVE_STATUSES + TERMINAL_STATUSES:
            return False
        if not isinstance(record.get("id"), str) or not record["id"]:
            return False
        if not isinstance(record.get("device_id"), str) or not record["device_id"]:
            return False
        for key in ("created_ts", "fire_at_ts"):
            if not isinstance(record.get(key), int) or isinstance(record[key], bool):
                return False
        if not isinstance(record.get("duration_seconds"), int) or isinstance(
                record.get("duration_seconds"), bool):
            return False
        if not isinstance(record.get("attempts"), int) or isinstance(record.get("attempts"), bool):
            return False
        return True

    # ---------- API 输出 ----------

    @staticmethod
    def _api_task(task):
        """持久化字段 + fire_at/next_retry_at + 动态 remaining_seconds（不落盘）。"""
        out = dict(task)
        out["fire_at"] = _iso_from_ts(task.get("fire_at_ts"))
        out["next_retry_at"] = _iso_from_ts(task.get("next_retry_at_ts"))
        out["remaining_seconds"] = max(
            0, int(math.ceil(int(task.get("fire_at_ts", 0)) - time.time()))
        )
        return out

    def get(self, countdown_id):
        with self._lock:
            task = self._tasks.get(countdown_id)
            return self._api_task(task) if task else None

    def _sort_key(self, task):
        """最近创建优先；同秒创建用内存序号区分（不落盘、不影响契约字段）。"""
        return (self._order.get(task["id"], 0), task.get("created_ts", 0), task.get("id", ""))

    def get_for_device(self, device_id):
        """该设备最近一条任务（含终态）；没有返回 None。"""
        with self._lock:
            candidates = [t for t in self._tasks.values() if t["device_id"] == device_id]
            if not candidates:
                return None
            candidates.sort(key=self._sort_key, reverse=True)
            return self._api_task(candidates[0])

    def list(self, active_only=False):
        with self._lock:
            tasks = list(self._tasks.values())
            if active_only:
                tasks = [t for t in tasks if t["status"] in ACTIVE_STATUSES]
            tasks.sort(key=self._sort_key, reverse=True)
            return [self._api_task(t) for t in tasks]

    def active_count(self):
        with self._lock:
            return sum(1 for t in self._tasks.values() if t["status"] in ACTIVE_STATUSES)

    # ---------- 生命周期 ----------

    def create(self, device_id, duration_seconds, action="off"):
        """新建任务；同一设备已有 active 任务则先取消并落盘（D4：最多 1 个 active）。"""
        now = int(time.time())
        with self._lock:
            old_ids = [
                t["id"] for t in self._tasks.values()
                if t["device_id"] == device_id and t["status"] in ACTIVE_STATUSES
            ]
            for old_id in old_ids:
                old = self._tasks[old_id]
                old["status"] = "cancelled"
                old["finished_at"] = _now_iso()
                old["next_retry_at_ts"] = None

            task = {
                "id": "cd-%s-%s" % (
                    datetime.fromtimestamp(now, timezone.utc).strftime("%Y%m%d"),
                    os.urandom(4).hex(),
                ),
                "device_id": device_id,
                "action": action,
                "created_at": _now_iso(),
                "created_ts": now,
                "fire_at_ts": now + int(duration_seconds),
                "duration_seconds": int(duration_seconds),
                "status": "scheduled",
                "attempts": 0,
                "last_error": None,
                "next_retry_at_ts": None,
                "finished_at": None,
            }
            self._tasks[task["id"]] = task
            self._seq += 1
            self._order[task["id"]] = self._seq
            self._persist()
            return self._api_task(task)

    def cancel(self, device_id):
        """取消该设备全部 active 任务，幂等。返回 (cancelled, countdown_id, status)。"""
        with self._lock:
            active = [
                t for t in self._tasks.values()
                if t["device_id"] == device_id and t["status"] in ACTIVE_STATUSES
            ]
            if not active:
                return False, None, None
            for task in active:
                task["status"] = "cancelled"
                task["finished_at"] = _now_iso()
                task["next_retry_at_ts"] = None
            self._persist()
            return True, active[0]["id"], "cancelled"

    def start(self):
        """启动 tick 守护线程与触发线程池（serve_forever 前调用一次）。"""
        with self._lock:
            if self._started or self._stopped:
                return
            self._executor = concurrent.futures.ThreadPoolExecutor(
                max_workers=MAX_WORKERS, thread_name_prefix="countdown"
            )
            self._tick_thread = threading.Thread(
                target=self._tick_loop, name="countdown-tick", daemon=True
            )
            self._started = True
        self._tick_thread.start()

    def stop(self):
        """优雅关闭：停 tick → join → 等在途命令完成 → 最后一次落盘。幂等。"""
        with self._lock:
            if self._stopped:
                return
            self._stopped = True
            self._stop_event.set()
        thread = self._tick_thread
        if thread is not None and thread.is_alive():
            thread.join(timeout=5.0)
        executor = self._executor
        if executor is not None:
            executor.shutdown(wait=True)
        with self._lock:
            try:
                self._persist()
            except Exception as e:
                _warn("优雅关闭落盘失败：%s" % e)

    # ---------- 调度与触发 ----------

    def _tick_loop(self):
        while not self._stop_event.wait(TICK_SECONDS):
            try:
                self._tick()
            except Exception as e:
                _warn("tick 异常（继续运行）：%s" % e)

    def _tick(self):
        now = int(time.time())
        with self._lock:
            for task in list(self._tasks.values()):
                status = task["status"]
                due = (
                    status == "scheduled" and int(task["fire_at_ts"]) <= now
                ) or (
                    status == "retrying" and isinstance(task.get("next_retry_at_ts"), int)
                    and task["next_retry_at_ts"] <= now
                )
                if due:
                    self._submit_fire(task)

    def _submit_fire(self, task):
        """持锁：判定 + 置 firing + attempts+1 + 落盘 + 投递线程池（无网络 IO）。"""
        task["status"] = "firing"
        task["attempts"] = int(task.get("attempts", 0)) + 1
        task["next_retry_at_ts"] = None
        try:
            self._persist()
        except Exception as e:
            _warn("置 firing 落盘失败：%s" % e)
        if self._executor is not None:
            self._executor.submit(self._fire, task["id"])

    def _fire(self, countdown_id):
        """线程池内执行：发 off 命令并按结果落盘；取消永远胜出。"""
        with self._lock:
            task = self._tasks.get(countdown_id)
            if task is None or task["status"] != "firing":
                return  # 已被取消或被覆盖，结果不再覆盖 cancelled
            cfg = self.store.find(task["device_id"])

        code = None
        if cfg is None:
            code = "DEVICE_NOT_FOUND"
        elif not cfg.get("enabled", True):
            code = "DEVICE_DISABLED"
        else:
            try:
                 # 复用设备层：device_lock + 超时重试 + IP 自愈 + verify；off 幂等
                miio_core.set_state(cfg, False)
            except Exception as exc:
                code = _error_code(exc)

        now_ts = int(time.time())
        with self._lock:
            task = self._tasks.get(countdown_id)
            if task is None or task["status"] != "firing":
                return  # 执行期间被用户取消/覆盖 → 丢弃结果
            if code is None:
                task["status"] = "fired"
                task["last_error"] = None
                task["finished_at"] = _now_iso()
                task["next_retry_at_ts"] = None
            else:
                task["last_error"] = code
                attempts = int(task.get("attempts", 0))
                retryable = (code in RETRYABLE_CODES or code not in NON_RETRYABLE_CODES)
                if retryable and attempts < MAX_ATTEMPTS:
                    task["status"] = "retrying"
                    task["next_retry_at_ts"] = now_ts + BACKOFF.get(attempts, 120)
                    task["finished_at"] = None
                else:
                    task["status"] = "failed"
                    task["next_retry_at_ts"] = None
                    task["finished_at"] = _now_iso()
            try:
                self._persist()
            except Exception as e:
                _warn("触发结果落盘失败：%s" % e)
