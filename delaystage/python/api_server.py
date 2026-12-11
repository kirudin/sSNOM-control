import base64
import json
import importlib.util
import math
import os
import re
import threading
import time
from dataclasses import dataclass
from datetime import datetime
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any
from urllib.parse import parse_qs, urlparse

import serial
from serial.tools import list_ports

from line_scan import read_channel, read_saved_scan
from measurement_safety import (BoundedRead, ScanInterlock, SafetyError, stage_status_safe, validate_plan,
                                MAX_LINE_POINTS, MAX_GRID_AXIS, MAX_PLAN_POSITIONS)
from xy_motion import XYMotion
from plan_acquisition import PlanAcquisition
from limotion_controller import (
    LimotionCommunicationError,
    LimotionConfig,
    LimotionConnectionError,
    LimotionController,
    LimotionError,
    LimotionResponseError,
    LimotionValidationError,
)


def clamp(value: int, lo: int, hi: int) -> int:
    return max(lo, min(value, hi))


@dataclass
class ApiConfig:
    host: str = "127.0.0.1"
    port: int = 8765
    default_port: str = "COM2"
    serial_timeout_s: float = 0.025


class AppState:
    PING_FAILURE_LIMIT = 3

    def __init__(self):
        self.lock = threading.RLock()
        self.controller = None
        self.ser = None
        self.port = None
        self.device_online = False
        self.ping_failures = 0
        self.last_ping_ms = None
        self.last_ping_error = None
        self.last_motion = {
            "ini_pos": None,
            "fin_pos": None,
            "vel": None,
            "acc": None,
        }
        self.last_homing = None
        self.last_homing_read_monotonic = 0.0

    def is_port_open(self) -> bool:
        return self.ser is not None and self.ser.is_open

    def is_connected(self) -> bool:
        return self.is_port_open() and self.device_online

    def _offline_snapshot(self, reason: str | None = None) -> dict:
        return {
            "connected": False,
            "port": self.port,
            "data": None,
            "status_bits": None,
            "target_mapping": None,
            "metrics": {
                "ping_ms": self.last_ping_ms,
                "ping_failures": self.ping_failures,
            },
            "connection": {
                "device_online": False,
                "last_error": reason or self.last_ping_error,
            },
        }

    def _close_connection(self):
        if self.ser is not None:
            try:
                self.ser.close()
            except Exception:
                pass
        self.ser = None
        self.controller = None
        self.port = None
        self.device_online = False

    def _strict_ping(self, controller, ser) -> dict:
        started = time.perf_counter()
        result = controller.ping(ser)
        self.last_ping_ms = round((time.perf_counter() - started) * 1000, 1)
        self.ping_failures = 0
        self.last_ping_error = None
        self.device_online = True
        return result

    def _mark_ping_result(self, data: dict) -> dict | None:
        if data.get("pos") is not None or data.get("status") is not None:
            self.ping_failures = 0
            self.last_ping_error = None
            self.device_online = True
            return None

        self.ping_failures += 1
        self.last_ping_error = "Device did not respond to position/status ping."
        if self.ping_failures >= self.PING_FAILURE_LIMIT:
            reason = (
                f"Device ping failed {self.ping_failures} consecutive times; "
                "closing serial connection."
            )
            self.last_ping_error = reason
            self._close_connection()
            return self._offline_snapshot(reason)
        return None

    def connect(self, port: str):
        with self.lock:
            if self.is_port_open():
                self.disconnect()
            controller = LimotionController(
                LimotionConfig(
                    port=port,
                    timeout=CFG.serial_timeout_s,
                )
            )
            ser = controller.open()
            try:
                ping = self._strict_ping(controller, ser)
            except LimotionError as exc:
                try:
                    ser.close()
                except Exception:
                    pass
                self.device_online = False
                self.last_ping_error = str(exc)
                raise LimotionConnectionError(
                    f"Opened {port}, but Limotion did not respond to ping: {exc}"
                ) from exc

            self.controller = controller
            self.ser = ser
            self.port = port
            # Initial strict ping validates the device; safe reads seed motion cache.
            seeded = controller.read_all_safe(ser)
            seeded["pos"] = ping.get("pos")
            seeded["status"] = ping.get("status")
            self.last_motion["ini_pos"] = seeded.get("ini_pos")
            self.last_motion["fin_pos"] = seeded.get("fin_pos")
            self.last_motion["vel"] = seeded.get("vel")
            self.last_motion["acc"] = seeded.get("acc")
            self.last_homing = seeded.get("homing")
            self.last_homing_read_monotonic = time.monotonic()

    def disconnect(self):
        with self.lock:
            self._close_connection()
            self.ping_failures = 0
            self.last_ping_error = None

    def _require_connection(self):
        if not self.is_connected() or self.controller is None:
            raise LimotionConnectionError("Device is not connected.")
        return self.controller, self.ser

    def snapshot(self, light: bool = True) -> dict:
        with self.lock:
            if not self.is_connected():
                return self._offline_snapshot()
            controller, ser = self._require_connection()
            started = time.perf_counter()
            if light:
                now = time.monotonic()
                # Homing read is slower/noisier than pos/status on some devices.
                # Cache and refresh at low rate to keep fast polling stable.
                if (now - self.last_homing_read_monotonic) >= 1.0:
                    self.last_homing = controller.safe_read_homing(ser)
                    self.last_homing_read_monotonic = now
                data = {
                    "pos": controller.safe_read_pos(ser),
                    "status": controller.safe_read_status(ser),
                    "homing": self.last_homing,
                    "ini_pos": self.last_motion["ini_pos"],
                    "fin_pos": self.last_motion["fin_pos"],
                    "vel": self.last_motion["vel"],
                    "acc": self.last_motion["acc"],
                }
                offline = self._mark_ping_result(data)
                if offline is not None:
                    offline["metrics"]["snapshot_ms"] = round((time.perf_counter() - started) * 1000, 1)
                    return offline
            else:
                data = {
                    "pos": controller.safe_read_pos(ser),
                    "status": controller.safe_read_status(ser),
                    "homing": controller.safe_read_homing(ser),
                    "ini_pos": controller.safe_read_ini_pos(ser),
                    "fin_pos": controller.safe_read_fin_pos(ser),
                    "vel": controller.safe_read_vel(ser),
                    "acc": controller.safe_read_acc(ser),
                }
                if data["ini_pos"] is not None:
                    self.last_motion["ini_pos"] = data["ini_pos"]
                if data["fin_pos"] is not None:
                    self.last_motion["fin_pos"] = data["fin_pos"]
                if data["vel"] is not None:
                    self.last_motion["vel"] = data["vel"]
                if data["acc"] is not None:
                    self.last_motion["acc"] = data["acc"]
                if data["homing"] is not None:
                    self.last_homing = data["homing"]
                    self.last_homing_read_monotonic = time.monotonic()
                offline = self._mark_ping_result(data)
                if offline is not None:
                    offline["metrics"]["snapshot_ms"] = round((time.perf_counter() - started) * 1000, 1)
                    return offline
            status_bits = (
                controller.decode_status_bits(data["status"])
                if data["status"] is not None
                else None
            )
            return {
                "connected": True,
                "port": self.port,
                "data": data,
                "status_bits": status_bits,
                "target_mapping": controller.get_target_mapping(),
                "metrics": {
                    "snapshot_ms": round((time.perf_counter() - started) * 1000, 1),
                    "ping_ms": self.last_ping_ms,
                    "ping_failures": self.ping_failures,
                },
                "connection": {
                    "device_online": True,
                    "last_error": self.last_ping_error,
                },
            }

    def ping(self) -> dict:
        with self.lock:
            controller, ser = self._require_connection()
            ping = self._strict_ping(controller, ser)
            return {
                "connected": True,
                "port": self.port,
                "ping": ping,
                "metrics": {
                    "ping_ms": self.last_ping_ms,
                    "ping_failures": self.ping_failures,
                },
            }

    def set_params(self, a: int, b: int, vel: int, acc: int) -> dict:
        with self.lock:
            controller, ser = self._require_connection()
            controller.configure_targets_raw(ser, a, b, vel, acc)
            self.last_motion["ini_pos"] = min(a, b)
            self.last_motion["fin_pos"] = max(a, b)
            self.last_motion["vel"] = vel
            self.last_motion["acc"] = acc
            return self.snapshot(light=False)

    def move_target(self, target: str) -> dict:
        with self.lock:
            controller, ser = self._require_connection()
            if target.lower() == "a":
                controller.move_to_target_a(ser)
            elif target.lower() == "b":
                controller.move_to_target_b(ser)
            else:
                raise LimotionValidationError(f"Unsupported move target: {target}")
            return self.snapshot(light=True)

    def _read_motion_snapshot(self, controller, ser) -> dict:
        return {
            "ini_pos": controller.safe_read_ini_pos(ser),
            "fin_pos": controller.safe_read_fin_pos(ser),
            "vel": controller.safe_read_vel(ser),
            "acc": controller.safe_read_acc(ser),
        }

    def _motion_snapshot_is_valid(self, motion: dict) -> bool:
        try:
            controller = self.controller
            if controller is None:
                return False
            controller.validate_motion_raw(
                int(motion["ini_pos"]),
                int(motion["fin_pos"]),
                int(motion["vel"]),
                int(motion["acc"]),
            )
            return True
        except Exception:
            return False

    def _restore_motion_snapshot_later(self, motion: dict, delay_s: float = 0.05) -> None:
        def worker():
            time.sleep(delay_s)
            with self.lock:
                if not self.is_connected() or self.controller is None or self.ser is None:
                    return
                if not self._motion_snapshot_is_valid(motion):
                    return
                try:
                    self.controller.configure_motion_raw(
                        self.ser,
                        ini_pos=int(motion["ini_pos"]),
                        fin_pos=int(motion["fin_pos"]),
                        vel=int(motion["vel"]),
                        acc=int(motion["acc"]),
                    )
                except Exception:
                    pass

        thread = threading.Thread(target=worker, daemon=True)
        thread.start()

    def _move_absolute_with_restore(self, current: int, target: int) -> dict:
        controller, ser = self._require_connection()
        target = clamp(int(target), 0, 100000)
        previous_motion = self._read_motion_snapshot(controller, ser)
        vel = int(previous_motion["vel"] or controller.safe_read_vel(ser) or 1)
        acc = int(previous_motion["acc"] or controller.read_acc(ser))
        try:
            controller.configure_motion_raw(
                ser,
                ini_pos=current,
                fin_pos=target,
                vel=vel,
                acc=acc,
            )
            if target >= current:
                controller.move_to_fin(ser)
            else:
                controller.move_to_ini(ser)
            self._restore_motion_snapshot_later(previous_motion)
            return self.snapshot(light=True)
        finally:
            pass

    def move_step(self, direction: int, step_size: int) -> dict:
        with self.lock:
            controller, ser = self._require_connection()
            current = controller.read_pos(ser)
            delta = max(int(step_size), 1)
            target = clamp(current + (delta * direction), 0, 100000)
            return self._move_absolute_with_restore(current, target)

    def move_absolute(self, target: int) -> dict:
        with self.lock:
            controller, ser = self._require_connection()
            current = controller.read_pos(ser)
            return self._move_absolute_with_restore(current, target)

    def stop(self) -> dict:
        with self.lock:
            controller, ser = self._require_connection()
            controller.stop(ser)
            return self.snapshot(light=True)

    def home(self) -> dict:
        with self.lock:
            controller, ser = self._require_connection()
            controller.start_homing(ser)
            return self.snapshot(light=True)


class SpectrumAddonState:
    def __init__(self):
        self.lock = threading.RLock()
        self.vistascan = None
        self.connected = False
        self.script_path = None
        self.last_error = None
        self.acquiring = False
        self.stop_requested = False
        self.stop_unconfirmed = False
        self.vista_read = BoundedRead(timeout_s=1.0)
        self.sampling_estimate = None
        self.scan_interlock = ScanInterlock(lambda: self.vista_read.call(lambda: self._require_vistascan().IsScannerScanning()), timeout_s=1.1)
        self.xy = XYMotion(self)
        self.plan = PlanAcquisition(self)
        self.server_id = f"server-{time.time_ns()}"
        self.recovery_job = None
        self.single_job = None
        self.status = {
            "acquiring": False,
            "phase": "idle",
            "pos": None,
            "status": None,
            "sample_count": 0,
            "start": None,
            "end": None,
            "message": "",
        }

    def _find_vistascan_py(self) -> Path:
        override = os.environ.get("VISTASCAN_PY")
        if override:
            path = Path(override)
            if path.exists():
                return path

        program_files = Path(os.environ.get("ProgramFiles", r"C:\Program Files"))
        root = program_files / "Molecular Vista" / "VistaScan"
        preferred = root / "scripting.22" / "VistaScan.py"
        if preferred.exists():
            return preferred

        matches = sorted(root.glob("scripting.*/VistaScan.py"), reverse=True)
        if matches:
            return matches[0]
        raise FileNotFoundError(f"VistaScan.py was not found under {root}")

    def _load_vistascan(self) -> None:
        if self.vistascan is not None:
            return
        path = self._find_vistascan_py()
        spec = importlib.util.spec_from_file_location("VistaScan", str(path))
        if spec is None or spec.loader is None:
            raise RuntimeError(f"Could not load VistaScan.py from {path}")
        module = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(module)
        self.vistascan = module
        self.script_path = str(path)

    def snapshot(self) -> dict:
        return {
            "connected": self.connected,
            "script_path": self.script_path,
            "last_error": self.last_error,
        }

    def _require_vistascan(self):
        if not self.connected or self.vistascan is None:
            raise RuntimeError("MVI add-on is not connected.")
        return self.vistascan

    def _clean_channels(self, channels: list[Any]) -> list[str]:
        clean_channels = []
        for channel in channels:
            name = str(channel).strip()
            if name and name not in clean_channels:
                clean_channels.append(name)
        return clean_channels[:8]

    def _safe_stem(self, filename: str) -> str:
        stem = Path(str(filename or "")).stem.strip()
        stem = re.sub(r"[^A-Za-z0-9_.-]+", "_", stem).strip("._-")
        return stem or "delaylim"

    def _get_save_context_unlocked(self) -> dict:
        vistascan = self._require_vistascan()
        directory, filename = self.vista_read.call(lambda: (vistascan.GetSaveDirectory(), vistascan.GetMostRecentSaveFilename()))
        save_dir = Path(str(directory)).expanduser()
        recent_filename = str(filename or "").strip()
        if not save_dir.exists():
            raise RuntimeError(f"VistaScan save directory does not exist: {save_dir}")
        base = self._safe_stem(Path(recent_filename).name or recent_filename)
        return {
            "save_dir": str(save_dir),
            "recent_filename": Path(recent_filename).name if recent_filename else "",
            "base": base,
        }

    def _next_spectrum_path(self, context: dict) -> Path:
        save_dir = Path(context["save_dir"])
        base = self._safe_stem(str(context.get("base") or "delaylim"))
        for index in range(1, 10000):
            candidate = save_dir / f"{base}_delaylim_spectrum{index:04d}.txt"
            if not candidate.exists() and not candidate.with_name(candidate.name + ".tmp").exists():
                return candidate
        raise RuntimeError("Could not allocate a spectrum filename.")

    def get_save_context(self) -> dict:
        with self.lock:
            if self.plan.running:
                raise SafetyError("Plan acquisition is running. Save context is pinned until completion.")
            context = self._get_save_context_unlocked()
            next_path = self._next_spectrum_path(context)
            return {
                **context,
                "next_filename": next_path.name,
                "next_path": str(next_path),
            }

    def open_data_folder(self, scope: str) -> dict:
        if scope not in ("current", "plan"):
            raise ValueError("Unknown data folder scope.")
        with self.lock:
            directory = self.plan.status.get("output_dir") if scope == "plan" else None
            if not directory:
                if self.plan.running or self.acquiring or self.xy.running:
                    raise SafetyError("Save folder is not available yet. Wait for preparation to finish.")
                directory = self._get_save_context_unlocked()["save_dir"]
            folder = Path(directory).resolve()
            if not folder.is_dir():
                raise ValueError("Data folder no longer exists.")
        # Only server-owned save paths are accepted, never a client-supplied path.
        os.startfile(str(folder), "explore")
        return {"path": str(folder)}

    def get_line_scan(self) -> dict:
        with self.lock:
            if self.acquiring or self.xy.running:
                raise RuntimeError("Wait for the current spectrum acquisition to finish.")
            context = self._get_save_context_unlocked()
        return read_saved_scan(context["save_dir"], context["recent_filename"])

    def _format_header_value(self, value: Any) -> str:
        return str(value).replace("\t", " ").replace("\r", " ").replace("\n", " ").strip()

    def _format_numeric_value(self, value: Any) -> str:
        try:
            number = float(value)
        except (TypeError, ValueError):
            return "nan"
        if not math.isfinite(number):
            return "nan"
        return f"{number:.12g}"

    def _scanner_raw_to_um(self, value: Any) -> float | None:
        try:
            number = float(value)
        except (TypeError, ValueError):
            return None
        if not math.isfinite(number):
            return None
        if abs(number) < 0.01:
            return number * 1_000_000.0
        return number

    def _read_mvi_position_snapshot(self) -> dict:
        vistascan = self._require_vistascan()
        snapshot = {
            "source": "VistaScan.GetScannerPosition",
            "scanner_x_raw": None,
            "scanner_y_raw": None,
            "scanner_x_um": None,
            "scanner_y_um": None,
            "pixel_index": None,
        }
        try:
            position = vistascan.GetScannerPosition()
            if isinstance(position, dict):
                x_raw = position.get("x")
                y_raw = position.get("y")
            else:
                x_raw = position[0]
                y_raw = position[1]
            snapshot["scanner_x_raw"] = float(x_raw)
            snapshot["scanner_y_raw"] = float(y_raw)
            snapshot["scanner_x_um"] = self._scanner_raw_to_um(x_raw)
            snapshot["scanner_y_um"] = self._scanner_raw_to_um(y_raw)
        except Exception as exc:
            snapshot["position_error"] = str(exc)
        try:
            pixel_index = float(vistascan.ReadChannel("Pixel index"))
            if math.isfinite(pixel_index):
                snapshot["pixel_index"] = pixel_index
        except Exception as exc:
            snapshot["pixel_error"] = str(exc)
        return snapshot

    def _read_channels_once(self, channels: list[str]) -> tuple[dict, dict, dict]:
        return self.vista_read.call(lambda: self._read_channels_unbounded(channels))

    def _read_channels_unbounded(self, channels: list[str]) -> tuple[dict, dict, dict]:
        vistascan = self._require_vistascan()
        values = {}
        valid = {}
        errors = {}
        for channel in channels:
            try:
                value = float(vistascan.ReadChannel(channel))
                if not math.isfinite(value):
                    raise ValueError("ReadChannel returned non-finite value")
                values[channel] = value
                valid[channel] = 1
            except Exception as exc:
                values[channel] = None
                valid[channel] = 0
                errors[channel] = str(exc)
        return values, valid, errors

    def _set_acquiring(self, value: bool) -> None:
        with self.lock:
            self.acquiring = value
            if value:
                self.stop_requested = False
            self.status["acquiring"] = value
            if not value and self.status.get("phase") not in ("done", "error", "stopped"):
                self.status["phase"] = "idle"

    def _update_status(self, **updates) -> None:
        with self.lock:
            self.status.update(updates)
            self.status["acquiring"] = self.acquiring

    def acquisition_status(self, plan_after=None) -> dict:
        with self.lock:
            return {
                **self.status,
                "sampling_estimate": self.sampling_estimate,
                "server_id": self.server_id,
                "recovery_job": self.recovery_job,
                "single_job": ({k: v for k, v in self.single_job.items() if k != "result"}
                               if self.single_job else None),
                "plan_capabilities": {"repeat": True, "definition_version": 1, "manifest_version": 3,
                                      "max_line_points": MAX_LINE_POINTS, "max_grid_axis": MAX_GRID_AXIS,
                                      "max_positions": MAX_PLAN_POSITIONS},
                "acquiring": self.acquiring or self.plan.running,
                "stop_requested": self.stop_requested,
                "stop_unconfirmed": self.stop_unconfirmed,
                "xy": {**self.xy.status, "running": self.xy.running, "unconfirmed": self.xy.unconfirmed},
                "plan": self.plan.snapshot(plan_after),
            }

    def recovery_snapshot(self, job_id):
        # No SDK/serial reads and no command lock: reconnecting must not compete with acquisition.
        with self.lock:
            if not self.recovery_job or self.recovery_job["id"] != job_id:
                raise ValueError("Measurement changed. Refresh measurement status.")
            if self.recovery_job["kind"] == "plan":
                return {"job": dict(self.recovery_job), "context": self.plan.recovery_context}
            return {"job": dict(self.recovery_job), "context": dict(self.single_job)}

    def run_single(self, app, payload):
        with self.lock:
            job_id = f"spectrum-{time.time_ns()}"
            self.recovery_job = {"kind": "single", "id": job_id}
            self.single_job = {"id": job_id, "request_id": str(payload.get("request_id", "")),
                               "running": True, "settings": dict(payload.get("settings") or {}),
                               "channels": self._clean_channels(payload.get("channels") or []),
                               "created_at": datetime.now().isoformat(timespec="seconds"), "result": None}
        try:
            result = self.acquire_spectrum(app, payload)
            with self.lock:
                self.single_job["result"] = result
            return result
        except Exception as exc:
            with self.lock:
                self.single_job["error"] = str(exc)
            raise
        finally:
            with self.lock:
                self.single_job["running"] = False

    def request_stop(self) -> dict:
        with self.lock:
            self.stop_requested = True
            return {
                "acquiring": self.acquiring or self.plan.running,
                "stop_requested": self.stop_requested,
            }

    def _should_stop(self) -> bool:
        with self.lock:
            return self.stop_requested

    def safety_status(self) -> dict:
        scan = self.scan_interlock.snapshot() if self.acquiring or self.xy.running or self.plan.running else self.scan_interlock.check(force=True)
        if self.stop_unconfirmed:
            scan["reason"] = "Previous stage stop is unconfirmed. Check hardware and confirm Stop."
        elif self.acquiring or self.plan.running:
            scan["reason"] = "Acquisition is running. New execution is locked."
        elif self.xy.running or self.xy.unconfirmed:
            scan["reason"] = "XY motion is active or unconfirmed. Verify scanner position before continuing."
        return {**scan, "acquiring": self.acquiring, "stop_unconfirmed": self.stop_unconfirmed,
                "xy_running": self.xy.running, "xy_unconfirmed": self.xy.unconfirmed,
                "allowed": scan["allowed"] and not self.acquiring and not self.plan.running and not self.stop_unconfirmed and not self.xy.running and not self.xy.unconfirmed}

    def plan_preflight(self, payload: dict) -> dict:
        scan = self.get_line_scan()
        raw_limits = os.environ.get("DELAYLIM_SCANNER_LIMITS_UM")
        limits = json.loads(raw_limits) if raw_limits else None
        plan = validate_plan(scan, payload, limits)
        safety = self.safety_status()
        reasons = []
        if not safety["allowed"]:
            reasons.append(safety["reason"] if not self.acquiring else "Acquisition is running.")
        context = None
        if safety["allowed"]:
            try:
                context = self.xy.context(scan)
            except Exception as exc:
                reasons.append(str(exc))
        can_move = safety["allowed"] and context is not None
        reasons.append("Targets must be inside the saved scan; travel paths are not constrained to the image." if can_move else "Selected-point move is blocked.")
        return {**plan, "scan_id": scan["id"], "safety": safety, "can_execute": can_move,
                "can_move_selected": can_move, "scope": "saved_scan_targets", "context": context, "reasons": reasons}

    def prepare_xy(self, payload):
        scan = self.get_line_scan()
        raw_limits = os.environ.get("DELAYLIM_SCANNER_LIMITS_UM")
        plan = validate_plan(scan, payload, json.loads(raw_limits) if raw_limits else None)
        return self.xy.prepare(scan, plan, payload.get("position_index"))

    def _stop_delay_confirmed(self, controller, ser, timeout_s=2.0):
        self.stop_unconfirmed = True
        self._update_status(phase="stopping", message="Stop requested; waiting for stage confirmation")
        controller.stop(ser)
        deadline = time.monotonic() + timeout_s
        stable = 0
        while time.monotonic() < deadline:
            status = controller.safe_read_status(ser)
            stable = stable + 1 if status is not None and not controller.is_moving_status(status) else 0
            if stable >= 2:
                self.stop_unconfirmed = False
                return
            time.sleep(.05)
        raise SafetyError("Stage stop could not be confirmed. Check the hardware before continuing.")

    def _build_rows_from_samples(self, samples: list[dict], channels: list[str], settings: dict) -> list[dict]:
        time_zero = float(settings.get("timeZero", 30000))
        um_per_ps = max(float(settings.get("umPerPs", 150)), 1e-9)
        delay_sign = -1 if float(settings.get("delaySign", 1)) < 0 else 1

        rows = []
        for sample in samples:
            pos = float(sample["pos"])
            delay_ps = delay_sign * (pos - time_zero) / um_per_ps
            values = {}
            valid = {}
            for channel in channels:
                value = sample.get("values", {}).get(channel)
                ok = bool(sample.get("valid", {}).get(channel)) and value is not None
                values[channel] = value
                valid[channel] = ok
            rows.append({
                "delay_ps": delay_ps,
                "position_um": pos,
                "progress": sample.get("progress"),
                "t_s": sample.get("t_s"),
                "values": values,
                "valid": valid,
            })
        return rows

    def _wait_motion_publish(
        self,
        controller: LimotionController,
        ser,
        phase: str,
        poll_interval_s: float,
        timeout_s: float,
        require_motion_start: bool = False,
        target: int | None = None,
    ) -> dict:
        started = time.perf_counter()
        motion_seen = False
        stable_hits = 0
        last = {"completed": False, "pos": None, "status": None}

        while (time.perf_counter() - started) < timeout_s:
            if self._should_stop():
                self._stop_delay_confirmed(controller, ser)
                self._update_status(phase="stopped", message="Stop requested")
                return {**last, "completed": False, "stopped": True}

            pos = controller.safe_read_pos(ser)
            status = controller.safe_read_status(ser)
            self.scan_interlock.require_idle()
            stage_status_safe(controller, status)
            if pos is None:
                raise SafetyError("Delay stage position is unavailable.")
            last = {"completed": False, "pos": pos, "status": status}
            self._update_status(
                phase=phase,
                pos=pos,
                status=status,
                message="Moving to acquisition start" if phase == "preparing" else "Sweeping",
            )

            if status is not None:
                moving = controller.is_moving_status(status)
                if moving:
                    motion_seen = True
                    stable_hits = 0
                elif (not require_motion_start) or motion_seen:
                    stable_hits += 1
                    if stable_hits >= 2 and (target is None or abs(pos - target) <= 5):
                        return {**last, "completed": True, "stopped": False}

            time.sleep(poll_interval_s)

        return {**last, "completed": False, "stopped": False, "timeout": True}

    def acquire_spectrum(self, app_state: AppState, payload: dict, *, fixed_save_context=None, spatial_position=None) -> dict:
        settings = dict(payload.get("settings") or {})
        channels = self._clean_channels(payload.get("channels") or settings.get("channels") or [])
        if not channels:
            raise ValueError("At least one readout channel is required.")

        target_a = int(round(float(settings.get("a", settings.get("start")))))
        target_b = int(round(float(settings.get("b", settings.get("end")))))
        start = int(round(float(settings["start"])))
        end = int(round(float(settings["end"])))
        velocity = int(round(float(settings.get("velocity", 10000))))
        accel = int(round(float(settings.get("accel", 100))))
        points = max(2, min(int(settings.get("points", 240)), 2000))
        sample_interval_s = max(0.002, min(float(payload.get("sample_interval_s", 0.01)), 1.0))
        timeout_s = max(10.0, min(float(payload.get("timeout_s", 180.0)), 600.0))
        settings.update({
            "start": start,
            "end": end,
            "velocity": velocity,
            "accel": accel,
            "points": points,
            "channels": channels,
        })

        with self.lock:
            if self.acquiring:
                raise RuntimeError("Spectrum acquisition is already running.")
            if self.xy.running or self.xy.unconfirmed:
                raise SafetyError("XY motion is active or unconfirmed.")
            if self.stop_unconfirmed:
                raise SafetyError("Previous stage stop is unconfirmed. Confirm stop before acquiring.")
            self._require_vistascan()
            self.acquiring = True
            if not self.plan.running:
                self.stop_requested = False

        samples = []
        stopped = False
        previous_motion = None
        restore_allowed = False
        save_context = None
        mvi_position = {}
        started_at = time.perf_counter()
        try:
            self.scan_interlock.require_idle(force=True)
            if self._should_stop():
                raise SafetyError("Stop requested before acquisition setup.")
            save_context = fixed_save_context or self._get_save_context_unlocked()
            self._update_status(
                phase="validating",
                sample_count=0,
                start=start,
                end=end,
                pos=None,
                status=None,
                message="Validating readout channels",
            )
            values, valid, errors = self._read_channels_once(channels)
            if errors:
                first = next(iter(errors.items()))
                raise RuntimeError(f"Readout validation failed for {first[0]}: {first[1]}")
            mvi_position = self._read_mvi_position_snapshot()
            if spatial_position is not None:
                mvi_position.update(source="Plan calibrated XY readback", scanner_x_um=spatial_position["x_um"],
                                    scanner_y_um=spatial_position["y_um"])

            with app_state.lock:
                controller, ser = app_state._require_connection()
                stage_status_safe(controller, controller.safe_read_status(ser), require_idle=True)
                previous_motion = app_state._read_motion_snapshot(controller, ser)

                current = controller.read_pos(ser)
                if abs(current - target_b) < abs(current - target_a):
                    start = target_b
                    end = target_a
                    direction = "B -> A"
                else:
                    start = target_a
                    end = target_b
                    direction = "A -> B"
                controller.validate_motion_raw(start, end, velocity, accel)
                settings.update({
                    "a": target_a,
                    "b": target_b,
                    "start": start,
                    "end": end,
                    "direction": direction,
                })
                self._update_status(
                    phase="preparing",
                    start=start,
                    end=end,
                    pos=current,
                    status=controller.safe_read_status(ser),
                    sample_count=0,
                    message=f"Moving to acquisition start ({direction})",
                )
                if abs(current - start) > 5:
                    self.scan_interlock.require_idle(force=True)
                    if self._should_stop():
                        raise SafetyError("Stop requested before positioning.")
                    motion_current = clamp(current, 500, 97500)
                    controller.configure_motion_raw(
                        ser,
                        ini_pos=motion_current,
                        fin_pos=start,
                        vel=velocity,
                        acc=accel,
                    )
                    if start >= current:
                        controller.move_to_fin(ser)
                    else:
                        controller.move_to_ini(ser)
                    prep = self._wait_motion_publish(
                        controller,
                        ser,
                        phase="preparing",
                        poll_interval_s=0.05,
                        timeout_s=timeout_s,
                        require_motion_start=False,
                        target=start,
                    )
                    if prep.get("stopped"):
                        stopped = True
                    elif not prep.get("completed"):
                        raise RuntimeError("Could not reach acquisition start position before timeout.")
                    if self._should_stop():
                        self._stop_delay_confirmed(controller, ser)
                        stopped = True

                if not stopped:
                    self.scan_interlock.require_idle(force=True)
                    if self._should_stop():
                        raise SafetyError("Stop requested before sweep.")
                    controller.configure_motion_raw(
                        ser,
                        ini_pos=start,
                        fin_pos=end,
                        vel=velocity,
                        acc=accel,
                    )
                    motion_seen = False
                    stable_hits = 0
                    next_point_index = 0
                    last_progress = -1.0
                    poll_interval_s = min(sample_interval_s, 0.01)
                    capture_cycles = []
                    status_interval_s = 0.05
                    publish_interval_s = 0.05
                    last_status = None
                    last_status_read_at = 0.0
                    last_publish_at = 0.0

                    def capture_sample(pos_value, status_value, progress_value) -> None:
                        nonlocal last_progress
                        self.scan_interlock.require_idle()
                        values, valid, errors = self._read_channels_once(channels)
                        if errors:
                            raise SafetyError(f"MVI readout failed: {next(iter(errors.items()))}")
                        samples.append({
                            "t_s": time.perf_counter() - started_at,
                            "pos": pos_value,
                            "progress": progress_value,
                            "status": status_value,
                            "values": values,
                            "valid": valid,
                            "errors": errors,
                        })
                        last_progress = max(last_progress, progress_value)

                    start_status = controller.safe_read_status(ser)
                    start_pos = controller.safe_read_pos(ser)
                    if start_pos is not None:
                        if abs(start_pos - start) > 5:
                            raise SafetyError("Acquisition start position is outside tolerance.")
                        capture_sample(start_pos, start_status, 0.0)
                        next_point_index = 1
                    else:
                        raise SafetyError("Acquisition start position is unavailable.")

                    self.scan_interlock.require_idle(force=True)
                    if self._should_stop():
                        raise SafetyError("Stop requested before sweep motion.")
                    if end >= start:
                        controller.move_to_fin(ser)
                    else:
                        controller.move_to_ini(ser)

                    sweep_started = time.perf_counter()
                    self._update_status(
                        phase="sweeping",
                        sample_count=len(samples),
                        start=start,
                        end=end,
                        direction=direction,
                        progress=0.0,
                        requested_points=points,
                        message=f"Reading {points} curve points on A-B/B-A sweep",
                    )
                    while (time.perf_counter() - sweep_started) < timeout_s:
                        if self._should_stop():
                            self._stop_delay_confirmed(controller, ser)
                            stopped = True
                            self._update_status(phase="stopped", message="Stop requested")
                            break

                        cycle_started = time.perf_counter()
                        pos = controller.safe_read_pos(ser)
                        self.scan_interlock.require_idle()
                        if pos is None:
                            raise SafetyError("Delay stage position was lost during acquisition.")
                        now_loop = time.perf_counter()
                        status_checked = False
                        if (now_loop - last_status_read_at) >= status_interval_s:
                            last_status = controller.safe_read_status(ser)
                            stage_status_safe(controller, last_status)
                            last_status_read_at = now_loop
                            status_checked = True
                        status = last_status
                        if pos is not None:
                            denom = end - start
                            progress = 1.0 if denom == 0 else (float(pos) - start) / denom
                            progress = clamp(progress, 0, 1)
                            if progress >= last_progress:
                                target_progress = 0.0 if points <= 1 else next_point_index / (points - 1)
                                if next_point_index < points and progress >= target_progress:
                                    capture_sample(pos, status, progress)
                                    capture_cycles.append(time.perf_counter() - cycle_started + poll_interval_s)
                                    next_point_index += 1
                            if (now_loop - last_publish_at) >= publish_interval_s or next_point_index >= points:
                                self._update_status(
                                    phase="sweeping",
                                    pos=pos,
                                    start=start,
                                    end=end,
                                    direction=direction,
                                    progress=progress,
                                    status=status,
                                    sample_count=len(samples),
                                    requested_points=points,
                                    message=f"Reading curve point {len(samples)} / {points}",
                                )
                                last_publish_at = now_loop
                        else:
                            if (now_loop - last_publish_at) >= publish_interval_s:
                                self._update_status(
                                    phase="sweeping",
                                    pos=pos,
                                    status=status,
                                    sample_count=len(samples),
                                    requested_points=points,
                                    message="Waiting for stage position",
                                )
                                last_publish_at = now_loop

                        if status_checked and status is not None:
                            moving = controller.is_moving_status(status)
                            if moving:
                                motion_seen = True
                                stable_hits = 0
                            elif motion_seen:
                                stable_hits += 1
                                if stable_hits >= 2:
                                    break

                        if next_point_index >= points:
                            break

                        time.sleep(poll_interval_s)

                    if not stopped:
                        remaining = timeout_s - (time.perf_counter() - sweep_started)
                        completion = self._wait_motion_publish(controller, ser, "sweeping", .05, max(0, remaining), target=end)
                        if completion.get("stopped"):
                            stopped = True
                        elif not completion.get("completed"):
                            raise SafetyError("Sweep completion/target position could not be confirmed before timeout.")

                    if not stopped and next_point_index < points:
                        final_status = controller.safe_read_status(ser)
                        final_pos = controller.safe_read_pos(ser)
                        if final_pos is not None:
                            denom = end - start
                            final_progress = 1.0 if denom == 0 else (float(final_pos) - start) / denom
                            final_progress = clamp(final_progress, 0, 1)
                            if final_progress >= 0.98 and final_progress >= last_progress:
                                capture_sample(final_pos, final_status, 1.0)
                                next_point_index += 1

                    if not stopped and not samples:
                        raise RuntimeError("No samples were collected during delay sweep.")
                    if not stopped and len(capture_cycles) >= 5:
                        # Exclude waits for target spacing; retain position/status/SDK read costs.
                        ordered = sorted(capture_cycles)
                        cycle_s = ordered[min(len(ordered) - 1, math.ceil(len(ordered) * .9) - 1)]
                        self.sampling_estimate = {"channels": list(channels), "cycle_s": cycle_s,
                                                  "sample_count": len(ordered), "basis": "capture_cycle_p90"}

                restore_allowed = True
                self._update_status(phase="restoring", sample_count=len(samples), message="Restoring motion settings")
                if previous_motion and app_state._motion_snapshot_is_valid(previous_motion):
                    controller.configure_motion_raw(
                        ser,
                        ini_pos=int(previous_motion["ini_pos"]),
                        fin_pos=int(previous_motion["fin_pos"]),
                        vel=int(previous_motion["vel"]),
                        acc=int(previous_motion["acc"]),
                    )
                    app_state.last_motion["ini_pos"] = previous_motion.get("ini_pos")
                    app_state.last_motion["fin_pos"] = previous_motion.get("fin_pos")
                    app_state.last_motion["vel"] = previous_motion.get("vel")
                    app_state.last_motion["acc"] = previous_motion.get("acc")

            if stopped and not samples:
                self._update_status(
                    phase="stopped",
                    sample_count=0,
                    message="Stopped before A-B/B-A sweep",
                )
                return {
                    "channels": channels,
                    "settings": settings,
                    "rows": [],
                    "sample_count": 0,
                    "requested_points": points,
                    "actual_points": 0,
                    "elapsed_s": time.perf_counter() - started_at,
                    "stopped": True,
                    "saved": None,
                }

            self._update_status(phase="saving", sample_count=len(samples), message="Saving spectrum")
            rows = self._build_rows_from_samples(samples, channels, settings)
            settings["incomplete"] = stopped
            settings["sampling_shortfall"] = not stopped and len(rows) < points
            settings["warning"] = (f"Collected {len(rows)} of {points} requested points; sweep completed."
                                   if settings["sampling_shortfall"] else "")
            saved = self.save_spectrum({
                "channels": channels,
                "settings": settings,
                "created_at": datetime.now().isoformat(timespec="seconds"),
                "mvi_position": mvi_position,
                "rows": rows,
            }, save_context=save_context)
            result = {
                "channels": channels,
                "settings": settings,
                "rows": rows,
                "sample_count": len(samples),
                "requested_points": points,
                "actual_points": len(rows),
                "incomplete": settings["incomplete"],
                "sampling_shortfall": settings["sampling_shortfall"],
                "warning": settings["warning"],
                "elapsed_s": time.perf_counter() - started_at,
                "stopped": stopped,
                "saved": saved,
            }
            self._update_status(
                phase="stopped" if stopped else "done",
                sample_count=len(samples),
                message="Stopped" if stopped else settings["warning"] or "Acquisition complete",
            )
            return result
        except Exception as exc:
            message = str(exc)
            if previous_motion is not None:
                try:
                    with app_state.lock:
                        controller, ser = app_state._require_connection()
                        self._stop_delay_confirmed(controller, ser)
                        restore_allowed = True
                except Exception as stop_exc:
                    message += f" Stop confirmation failed: {stop_exc}"
                    restore_allowed = False
            self._update_status(phase="error", sample_count=len(samples), message=message)
            if samples:
                rows = self._build_rows_from_samples(samples, channels, settings)
                partial = {"channels": channels, "settings": {**settings, "incomplete": True, "failure": message},
                           "created_at": datetime.now().isoformat(timespec="seconds"), "mvi_position": mvi_position, "rows": rows}
                saved = None
                recovery_path = None
                try:
                    saved = self.save_spectrum(partial, save_context=save_context)
                except Exception as save_exc:
                    # Preserve already collected data even if VistaScan/save-folder access was lost.
                    recovery = Path(os.environ.get("LOCALAPPDATA", str(Path.home()))) / "Delaylim" / "recovery"
                    recovery.mkdir(parents=True, exist_ok=True)
                    destination = recovery / f"partial-{time.time_ns()}.json"
                    destination.write_text(json.dumps(partial, ensure_ascii=False), encoding="utf-8")
                    recovery_path = str(destination)
                    message += f" Primary save failed: {save_exc}"
                return {**partial, "sample_count": len(samples), "actual_points": len(rows), "requested_points": points,
                        "stopped": True, "incomplete": True, "error": message, "saved": saved, "recovery_path": recovery_path,
                        "stop_unconfirmed": self.stop_unconfirmed, "elapsed_s": time.perf_counter() - started_at}
            raise SafetyError(message) from exc
        finally:
            if previous_motion is not None and restore_allowed:
                # Best effort restore if an exception interrupted the normal restore block.
                try:
                    with app_state.lock:
                        if app_state.is_connected() and app_state._motion_snapshot_is_valid(previous_motion):
                            controller, ser = app_state._require_connection()
                            controller.configure_motion_raw(
                                ser,
                                ini_pos=int(previous_motion["ini_pos"]),
                                fin_pos=int(previous_motion["fin_pos"]),
                                vel=int(previous_motion["vel"]),
                                acc=int(previous_motion["acc"]),
                            )
                except Exception:
                    pass
            self._set_acquiring(False)

    def save_spectrum(self, payload: dict, save_context: dict | None = None) -> dict:
        with self.lock:
            channels = self._clean_channels(payload.get("channels") or [])
            rows = payload.get("rows") or []
            settings = payload.get("settings") or {}
            mvi_position = payload.get("mvi_position") or {}
            created_at = str(payload.get("created_at") or datetime.now().isoformat(timespec="seconds"))
            if not channels:
                raise ValueError("At least one readout channel is required.")
            if not isinstance(rows, list) or not rows:
                raise ValueError("Spectrum rows are empty.")

            context = save_context or self._get_save_context_unlocked()
            if save_context and "plan_filename" in save_context:
                name = save_context["plan_filename"]
                if not re.fullmatch(r"point\d+_repeat\d+\.txt", name):
                    raise ValueError("Invalid Plan spectrum filename.")
                output_path = Path(context["save_dir"]) / name
                if output_path.exists():
                    raise FileExistsError("Plan spectrum already exists; refusing to overwrite it.")
            else:
                output_path = self._next_spectrum_path(context)
            tmp_path = output_path.with_name(output_path.name + ".tmp")

            header = ["Delay (ps)", "Position (um)"]
            for channel in channels:
                label = self._format_header_value(channel)
                header.extend([label, f"Valid:{label}"])

            lines = [
                ";DelayLim Spectrum",
                f";CreatedAt : {created_at}",
                f";Incomplete : {bool(settings.get('incomplete', False))}",
                f";Sampling shortfall : {bool(settings.get('sampling_shortfall', False))}",
                f";Warning : {self._format_header_value(settings.get('warning', ''))}",
                f";Failure : {self._format_header_value(settings.get('failure', ''))}",
                f";Plan ID : {self._format_header_value(settings.get('plan_id', ''))}",
                f";Plan point : {self._format_numeric_value(settings.get('plan_index'))}",
                f";Plan total : {self._format_numeric_value(settings.get('plan_total'))}",
                f";Plan sequence : {self._format_numeric_value(settings.get('plan_sequence'))}",
                f";Plan repeat : {self._format_numeric_value(settings.get('plan_repeat_index'))}",
                f";Plan repeat count : {self._format_numeric_value(settings.get('plan_repeat_count'))}",
                f";Plan repeat mode : {self._format_header_value(settings.get('plan_repeat_mode', ''))}",
                f";Plan scan ID : {self._format_header_value(settings.get('plan_scan_id', ''))}",
                f";Plan target X (um) : {self._format_numeric_value(settings.get('plan_x_um'))}",
                f";Plan target Y (um) : {self._format_numeric_value(settings.get('plan_y_um'))}",
                f";VistaScanFile : {self._format_header_value(context.get('recent_filename', ''))}",
                f";Direction : {self._format_header_value(settings.get('direction', ''))}",
                f";A target (um) : {self._format_numeric_value(settings.get('a'))}",
                f";B target (um) : {self._format_numeric_value(settings.get('b'))}",
                f";Velocity : {self._format_numeric_value(settings.get('velocity'))}",
                f";Accel/Decel time (ms) : {self._format_numeric_value(settings.get('accel'))}",
                f";Requested curve points : {self._format_numeric_value(settings.get('points'))}",
                f";Actual data points : {self._format_numeric_value(len(rows))}",
                f";Expected time (s) : {self._format_numeric_value(settings.get('expected_time_s'))}",
                f";Expected ms per point : {self._format_numeric_value(settings.get('expected_ms_per_point'))}",
                f";Time zero (um) : {self._format_numeric_value(settings.get('timeZero'))}",
                f";um per ps : {self._format_numeric_value(settings.get('umPerPs'))}",
                f";MVI Position Source : {self._format_header_value(mvi_position.get('source', ''))}",
                f";MVI Scanner X raw : {self._format_numeric_value(mvi_position.get('scanner_x_raw'))}",
                f";MVI Scanner Y raw : {self._format_numeric_value(mvi_position.get('scanner_y_raw'))}",
                f";MVI Scanner X (um) : {self._format_numeric_value(mvi_position.get('scanner_x_um'))}",
                f";MVI Scanner Y (um) : {self._format_numeric_value(mvi_position.get('scanner_y_um'))}",
                f";MVI Pixel index : {self._format_numeric_value(mvi_position.get('pixel_index'))}",
                "#" + "\t".join(header),
            ]

            for row in rows:
                if not isinstance(row, dict):
                    continue
                values = row.get("values") or {}
                valid = row.get("valid") or {}
                out = [
                    self._format_numeric_value(row.get("delay_ps", row.get("x"))),
                    self._format_numeric_value(row.get("position_um", row.get("pos"))),
                ]
                for channel in channels:
                    value = values.get(channel)
                    valid_value = valid.get(channel)
                    if valid_value is None:
                        try:
                            valid_value = math.isfinite(float(value))
                        except (TypeError, ValueError):
                            valid_value = False
                    out.extend([
                        self._format_numeric_value(value),
                        "1" if bool(valid_value) else "0",
                    ])
                lines.append("\t".join(out))

            tmp_path.write_text("\n".join(lines) + "\n", encoding="utf-8")
            tmp_path.replace(output_path)
            return {
                "saved": True,
                "path": str(output_path),
                "filename": output_path.name,
                "save_dir": str(output_path.parent),
                "base": context["base"],
                "row_count": len(rows),
                "channels": channels,
            }

    def connect(self) -> dict:
        with self.lock:
            self._load_vistascan()
            if not self.connected:
                try:
                    self.vistascan.Connect()
                except Exception as exc:
                    if "Already connected" not in str(exc):
                        self.last_error = str(exc)
                        raise
                self.connected = True
            self.last_error = None
            return self.snapshot()

    def disconnect(self) -> dict:
        with self.lock:
            if self.connected and self.vistascan is not None:
                try:
                    self.vistascan.Disconnect()
                except Exception as exc:
                    self.last_error = str(exc)
            self.connected = False
            return self.snapshot()

    def validate_channels(self, channels: list[Any]) -> dict:
        with self.lock:
            self._require_vistascan()
            clean_channels = self._clean_channels(channels)

            results = []
            for name in clean_channels:
                started = time.perf_counter()
                try:
                    value = float(self.vistascan.ReadChannel(name))
                    elapsed_ms = round((time.perf_counter() - started) * 1000, 2)
                    if not math.isfinite(value):
                        raise ValueError("ReadChannel returned non-finite value")
                    results.append({
                        "channel": name,
                        "ok": True,
                        "value": value,
                        "elapsed_ms": elapsed_ms,
                    })
                except Exception as exc:
                    results.append({
                        "channel": name,
                        "ok": False,
                        "error": str(exc),
                    })

            valid = len(results) > 0 and all(item["ok"] for item in results)
            return {
                "connected": self.connected,
                "valid": valid,
                "results": results,
            }


APP = AppState()
SPECTRUM = SpectrumAddonState()
CFG = ApiConfig()
COMMAND_LOCK = threading.Lock()


def json_response(handler: BaseHTTPRequestHandler, code: int, payload: dict):
    encoded = json.dumps(payload, ensure_ascii=False).encode("utf-8")
    handler.send_response(code)
    handler.send_header("Content-Type", "application/json; charset=utf-8")
    handler.send_header("Content-Length", str(len(encoded)))
    handler.send_header("Access-Control-Allow-Origin", "*")
    handler.send_header("Access-Control-Allow-Headers", "Content-Type")
    handler.send_header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
    handler.end_headers()
    handler.wfile.write(encoded)


def parse_json_body(handler: BaseHTTPRequestHandler) -> dict:
    length = int(handler.headers.get("Content-Length", "0"))
    if length <= 0:
        return {}
    raw = handler.rfile.read(length)
    if not raw:
        return {}
    return json.loads(raw.decode("utf-8"))


class ApiHandler(BaseHTTPRequestHandler):
    def log_message(self, format, *args):
        return

    def do_OPTIONS(self):
        json_response(self, 200, {"ok": True})

    def do_GET(self):
        parsed = urlparse(self.path)
        path = parsed.path
        query = parse_qs(parsed.query)
        try:
            if path == "/health":
                json_response(self, 200, {"ok": True, "service": "delay-stage-api"})
                return

            if path == "/ports":
                ports = [
                    {"device": p.device, "description": p.description}
                    for p in list_ports.comports()
                ]
                json_response(self, 200, {"ok": True, "ports": ports})
                return

            if path == "/state":
                full = query.get("full", ["0"])[0] == "1"
                json_response(self, 200, {"ok": True, "state": APP.snapshot(light=not full)})
                return

            if path == "/ping":
                json_response(self, 200, {"ok": True, "state": APP.ping()})
                return

            if path == "/spectrum/save_context":
                json_response(
                    self,
                    200,
                    {
                        "ok": True,
                        "spectrum": SPECTRUM.snapshot(),
                        "save_context": SPECTRUM.get_save_context(),
                    },
                )
                return

            if path == "/spectrum/status":
                json_response(
                    self,
                    200,
                    {
                        "ok": True,
                        "spectrum": SPECTRUM.snapshot(),
                        "acquisition": SPECTRUM.acquisition_status(int(query["plan_after"][0]) if "plan_after" in query else None),
                    },
                )
                return

            if path == "/spectrum/recovery":
                json_response(self, 200, {"ok": True, **SPECTRUM.recovery_snapshot(query.get("id", [""])[0])})
                return

            if path == "/spectrum/safety":
                json_response(self, 200, {"ok": True, "safety": SPECTRUM.safety_status()})
                return

            if path == "/spectrum/xy_position":
                if SPECTRUM.acquiring or SPECTRUM.xy.running or SPECTRUM.plan.running:
                    raise SafetyError("Wait for active movement/acquisition to finish.")
                scan = SPECTRUM.get_line_scan()
                json_response(self, 200, {"ok": True, "xy": SPECTRUM.xy.context(scan)})
                return

            if path == "/spectrum/line_scan":
                if SPECTRUM.plan.running:
                    raise SafetyError("Plan acquisition is running. Image refresh is locked.")
                scan = SPECTRUM.get_line_scan()
                if "channel" in query:
                    if query.get("id", [""])[0] != scan["id"]:
                        json_response(self, 409, {"ok": False, "error": "VistaScan saved a different scan. Refresh the latest scan."})
                        return
                    raster = read_channel(scan, int(query["channel"][0]))
                    json_response(self, 200, {"ok": True, "pixels_base64": base64.b64encode(raster).decode("ascii")})
                else:
                    scan["channels"] = [{key: value for key, value in channel.items() if key != "path"} for channel in scan["channels"]]
                    json_response(self, 200, {"ok": True, "scan": scan})
                return

            json_response(self, 404, {"ok": False, "error": f"Unknown path: {path}"})
        except (LimotionError, serial.SerialException, OSError, ValueError) as exc:
            json_response(self, 400, {"ok": False, "error": str(exc)})
        except Exception as exc:
            json_response(self, 500, {"ok": False, "error": str(exc)})

    def do_POST(self):
        path = urlparse(self.path).path
        guarded = False
        try:
            body = parse_json_body(self)
            if path == "/spectrum/open_data_folder":
                json_response(self, 200, {"ok": True, "folder": SPECTRUM.open_data_folder(body.get("scope", "current"))})
                return
            exclusive_paths = {"/connect", "/disconnect", "/set_params", "/move", "/move_absolute", "/step", "/home",
                               "/spectrum/connect", "/spectrum/disconnect", "/spectrum/validate_channels",
                               "/spectrum/acquire", "/spectrum/plan_acquire", "/spectrum/plan_preflight", "/spectrum/save_spectrum",
                               "/spectrum/xy_prepare", "/spectrum/xy_move", "/spectrum/xy_verify"}
            if path in exclusive_paths:
                guarded = COMMAND_LOCK.acquire(blocking=False)
                if not guarded:
                    raise SafetyError("Another measurement/control command is active. Command rejected, not queued.")
                if SPECTRUM.stop_unconfirmed:
                    raise SafetyError("Stage stop is unconfirmed. Use Stop and check hardware before continuing.")
                if SPECTRUM.xy.unconfirmed and path not in ("/spectrum/xy_verify", "/spectrum/connect"):
                    raise SafetyError("XY completion is unconfirmed. Verify the scanner position before continuing.")

            if path in ("/spectrum/xy_prepare", "/spectrum/xy_move", "/spectrum/xy_verify"):
                with APP.lock:
                    controller, ser = APP._require_connection()
                    stage_status_safe(controller, controller.safe_read_status(ser), require_idle=True)
                    if path == "/spectrum/xy_prepare":
                        result = SPECTRUM.prepare_xy(body)
                    else:
                        scan = SPECTRUM.get_line_scan()
                        result = SPECTRUM.xy.execute(body.get("token"), scan, body.get("confirm")) if path.endswith("xy_move") else SPECTRUM.xy.verify(scan, body.get("confirm"))
                json_response(self, 200, {"ok": True, "xy": result})
                return

            if path == "/spectrum/plan_preflight":
                json_response(self, 200, {"ok": True, "preflight": SPECTRUM.plan_preflight(body)})
                return

            if path == "/connect":
                port = str(body.get("port") or CFG.default_port)
                APP.connect(port)
                json_response(self, 200, {"ok": True, "state": APP.snapshot()})
                return

            if path == "/disconnect":
                APP.disconnect()
                json_response(self, 200, {"ok": True, "state": APP.snapshot()})
                return

            if path == "/set_params":
                a = int(body["a"])
                b = int(body["b"])
                vel = int(body["velocity"])
                acc = int(body["accel"])
                json_response(self, 200, {"ok": True, "state": APP.set_params(a, b, vel, acc)})
                return

            if path == "/move":
                target = str(body.get("target", "")).lower()
                json_response(self, 200, {"ok": True, "state": APP.move_target(target)})
                return

            if path == "/move_absolute":
                target = int(body.get("target", 0))
                json_response(self, 200, {"ok": True, "state": APP.move_absolute(target)})
                return

            if path == "/step":
                direction = int(body.get("direction", 1))
                step_size = int(body.get("step_size", 100))
                json_response(
                    self,
                    200,
                    {
                        "ok": True,
                        "state": APP.move_step(direction, step_size),
                    },
                )
                return

            if path == "/stop":
                if SPECTRUM.acquiring or SPECTRUM.xy.running or SPECTRUM.plan.running:
                    json_response(self, 200, {"ok": True, "spectrum": SPECTRUM.request_stop()})
                else:
                    with APP.lock:
                        controller, ser = APP._require_connection()
                        SPECTRUM._stop_delay_confirmed(controller, ser)
                        json_response(self, 200, {"ok": True, "state": APP.snapshot(light=True)})
                return

            if path == "/home":
                json_response(self, 200, {"ok": True, "state": APP.home()})
                return

            if path == "/spectrum/connect":
                json_response(self, 200, {"ok": True, "spectrum": SPECTRUM.connect()})
                return

            if path == "/spectrum/disconnect":
                json_response(self, 200, {"ok": True, "spectrum": SPECTRUM.disconnect()})
                return

            if path == "/spectrum/validate_channels":
                channels = body.get("channels") or []
                if not isinstance(channels, list):
                    raise ValueError("channels must be a list.")
                json_response(
                    self,
                    200,
                    {
                        "ok": True,
                        "spectrum": SPECTRUM.snapshot(),
                        "validation": SPECTRUM.validate_channels(channels),
                    },
                )
                return

            if path == "/spectrum/plan_acquire":
                json_response(self, 200, {"ok": True, "plan": SPECTRUM.plan.run(APP, body)})
                return

            if path == "/spectrum/acquire":
                json_response(
                    self,
                    200,
                    {
                        "ok": True,
                        "spectrum": SPECTRUM.snapshot(),
                        "acquisition": SPECTRUM.run_single(APP, body),
                    },
                )
                return

            if path == "/spectrum/stop_acquire":
                json_response(
                    self,
                    200,
                    {
                        "ok": True,
                        "spectrum": SPECTRUM.request_stop(),
                    },
                )
                return

            if path == "/spectrum/save_spectrum":
                json_response(
                    self,
                    200,
                    {
                        "ok": True,
                        "spectrum": SPECTRUM.snapshot(),
                        "saved": SPECTRUM.save_spectrum(body),
                    },
                )
                return

            json_response(self, 404, {"ok": False, "error": f"Unknown path: {path}"})
        except SafetyError as exc:
            json_response(self, 409, {"ok": False, "error": str(exc)})
        except (LimotionConnectionError, LimotionCommunicationError, LimotionResponseError, LimotionValidationError) as exc:
            json_response(self, 400, {"ok": False, "error": str(exc)})
        except KeyError as exc:
            json_response(self, 400, {"ok": False, "error": f"Missing field: {exc}"})
        except Exception as exc:
            json_response(self, 500, {"ok": False, "error": str(exc)})
        finally:
            if guarded:
                COMMAND_LOCK.release()


def main():
    server = ThreadingHTTPServer((CFG.host, CFG.port), ApiHandler)
    print(f"Delay-stage API running at http://{CFG.host}:{CFG.port}")
    try:
        server.serve_forever()
    finally:
        APP.disconnect()
        SPECTRUM.disconnect()


if __name__ == "__main__":
    main()
