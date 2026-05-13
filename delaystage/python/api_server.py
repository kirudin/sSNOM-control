import json
import threading
import time
from dataclasses import dataclass
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, urlparse

import serial
from serial.tools import list_ports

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
    def __init__(self):
        self.lock = threading.RLock()
        self.controller = None
        self.ser = None
        self.port = None
        self.last_motion = {
            "ini_pos": None,
            "fin_pos": None,
            "vel": None,
            "acc": None,
        }
        self.last_homing = None
        self.last_homing_read_monotonic = 0.0

    def is_connected(self) -> bool:
        return self.ser is not None and self.ser.is_open

    def connect(self, port: str):
        with self.lock:
            if self.is_connected():
                self.disconnect()
            controller = LimotionController(
                LimotionConfig(
                    port=port,
                    timeout=CFG.serial_timeout_s,
                )
            )
            ser = controller.open()
            self.controller = controller
            self.ser = ser
            self.port = port
            # Initial read validates response and seeds motion cache.
            seeded = controller.read_all_safe(ser)
            self.last_motion["ini_pos"] = seeded.get("ini_pos")
            self.last_motion["fin_pos"] = seeded.get("fin_pos")
            self.last_motion["vel"] = seeded.get("vel")
            self.last_motion["acc"] = seeded.get("acc")
            self.last_homing = seeded.get("homing")
            self.last_homing_read_monotonic = time.monotonic()

    def disconnect(self):
        with self.lock:
            if self.ser is not None:
                try:
                    self.ser.close()
                except Exception:
                    pass
            self.ser = None
            self.controller = None
            self.port = None

    def _require_connection(self):
        if not self.is_connected() or self.controller is None:
            raise LimotionConnectionError("Device is not connected.")
        return self.controller, self.ser

    def snapshot(self, light: bool = True) -> dict:
        with self.lock:
            if not self.is_connected():
                return {
                    "connected": False,
                    "port": None,
                    "data": None,
                    "status_bits": None,
                    "target_mapping": None,
                    "metrics": None,
                }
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


APP = AppState()
CFG = ApiConfig()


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

            json_response(self, 404, {"ok": False, "error": f"Unknown path: {path}"})
        except (LimotionError, serial.SerialException, OSError) as exc:
            json_response(self, 400, {"ok": False, "error": str(exc)})
        except Exception as exc:
            json_response(self, 500, {"ok": False, "error": str(exc)})

    def do_POST(self):
        path = urlparse(self.path).path
        try:
            body = parse_json_body(self)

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
                json_response(self, 200, {"ok": True, "state": APP.stop()})
                return

            if path == "/home":
                json_response(self, 200, {"ok": True, "state": APP.home()})
                return

            json_response(self, 404, {"ok": False, "error": f"Unknown path: {path}"})
        except (LimotionConnectionError, LimotionCommunicationError, LimotionResponseError, LimotionValidationError) as exc:
            json_response(self, 400, {"ok": False, "error": str(exc)})
        except KeyError as exc:
            json_response(self, 400, {"ok": False, "error": f"Missing field: {exc}"})
        except Exception as exc:
            json_response(self, 500, {"ok": False, "error": str(exc)})


def main():
    server = ThreadingHTTPServer((CFG.host, CFG.port), ApiHandler)
    print(f"Delay-stage API running at http://{CFG.host}:{CFG.port}")
    try:
        server.serve_forever()
    finally:
        APP.disconnect()


if __name__ == "__main__":
    main()
