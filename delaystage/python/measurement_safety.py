"""Fail-closed guards; no motion commands or instrument connection side effects."""
import math
import threading
import time

MAX_LINE_POINTS = 500
MAX_GRID_AXIS = 256
MAX_PLAN_POSITIONS = 65536
MAX_PLAN_SHAPES = 5000
MAX_PLAN_REPEATS = 100

class SafetyError(RuntimeError):
    pass


class BoundedRead:
    """One in-flight SDK read. Timed-out native calls are never multiplied or reused."""
    def __init__(self, timeout_s=1.0):
        self.timeout_s = timeout_s
        self.lock = threading.Lock()
        self.pending = None

    def call(self, function, *, timeout_s=None, operation="VistaScan read"):
        with self.lock:
            if self.pending and not self.pending.is_set():
                raise SafetyError("Previous VistaScan read is still pending.")
            done, result = threading.Event(), {}
            self.pending = done
            def work():
                try:
                    result["value"] = function()
                except Exception as exc:
                    result["error"] = exc
                finally:
                    done.set()
            threading.Thread(target=work, daemon=True, name="vistascan-bounded-read").start()
            if not done.wait(self.timeout_s if timeout_s is None else timeout_s):
                raise SafetyError(f"{operation} timed out.")
            if "error" in result:
                raise result["error"]
            return result["value"]


class ScanInterlock:
    def __init__(self, reader, timeout_s=1.0, max_age_s=0.5):
        self.reader = reader
        self.timeout_s = timeout_s
        self.max_age_s = max_age_s
        self.lock = threading.Lock()
        self.job = None
        self.checked_at = 0.0
        self.state = {"scanning": None, "allowed": False, "reason": "Scan status has not been checked."}

    def snapshot(self):
        with self.lock:
            age = time.monotonic() - self.checked_at if self.checked_at else None
            result = {**self.state, "age_s": age, "source": "VistaScan.IsScannerScanning"}
            if age is None or age > self.max_age_s:
                result.update(allowed=False, reason="Scan status is stale; a fresh check is required.")
            return result

    def check(self, force=False):
        with self.lock:
            if not force and self.checked_at and time.monotonic() - self.checked_at <= self.max_age_s:
                return {**self.state}
            if self.job and not self.job[0].is_set():
                self.state = {"scanning": None, "allowed": False, "reason": "Scan status query is still pending."}
                return {**self.state}
            done, answer = threading.Event(), {}
            self.job = (done, answer)

            def query():
                try:
                    value = self.reader()
                    if type(value) is not bool:
                        raise SafetyError("Invalid scan status response.")
                    answer["scanning"] = value
                except Exception as exc:
                    answer["error"] = str(exc)
                finally:
                    done.set()

            threading.Thread(target=query, daemon=True, name="vistascan-safety-query").start()
            # Keep the result publication ordered. A timed-out worker never publishes a late 'safe'.
            completed = done.wait(self.timeout_s)
            reason = answer.get("error") if completed else "Scan status query timed out."
            scanning = answer.get("scanning") if completed and not reason else None
            self.state = {"scanning": scanning, "allowed": scanning is False,
                          "reason": reason or ("VistaScan is scanning." if scanning else "VistaScan is idle.")}
            self.checked_at = time.monotonic()
            return {**self.state}

    def require_idle(self, force=False):
        result = self.check(force)
        if not result["allowed"]:
            raise SafetyError(result["reason"])


def stage_status_safe(controller, status, require_idle=False):
    if status is None:
        raise SafetyError("Delay stage status is unavailable.")
    bits = controller.decode_status_bits(status)
    if bits["alarm"] or bits["plus_limit"] or bits["minus_limit"] or not bits["servo_on"]:
        raise SafetyError("Delay stage alarm, travel limit or servo-off state.")
    if require_idle and bits["moving"]:
        raise SafetyError("Delay stage is already moving.")


def validate_plan(scan, payload, limits=None):
    if payload.get("scan_id") != scan["id"]:
        raise SafetyError("The saved scan changed. Refresh the image and check the plan again.")
    g = scan.get("geometry")
    if not g or not all(math.isfinite(v) for v in g.values()):
        raise SafetyError("Scan geometry is unavailable.")
    shapes = payload.get("shapes")
    if not isinstance(shapes, list) or not shapes or len(shapes) > MAX_PLAN_SHAPES:
        raise SafetyError(f"Plan must contain 1 to {MAX_PLAN_SHAPES} shapes.")
    points = []

    def anchor(value):
        if not isinstance(value, dict):
            raise SafetyError("Invalid image coordinate.")
        coords = [value.get("u"), value.get("v")]
        if any(type(v) not in (int, float) or not math.isfinite(v) or not 0 <= v <= 1 for v in coords):
            raise SafetyError("Planned point is outside the image or not finite.")
        return coords

    def count(value, maximum):
        if type(value) is not int or not 2 <= value <= maximum:
            raise SafetyError("Invalid plan point count.")
        return value

    for s in shapes:
        if not isinstance(s, dict):
            raise SafetyError("Invalid shape.")
        a = anchor(s.get("a"))
        kind = s.get("type")
        if kind == "point":
            pts = [a]
        elif kind in ("line", "grid"):
            b = anchor(s.get("b"))
            if kind == "line":
                n = count(s.get("count"), MAX_LINE_POINTS)
                if a == b:
                    raise SafetyError("Line has zero length.")
                pts = [[a[k] + i / (n - 1) * (b[k] - a[k]) for k in (0, 1)] for i in range(n)]
            else:
                nx, ny = count(s.get("nx"), MAX_GRID_AXIS), count(s.get("ny"), MAX_GRID_AXIS)
                if a[0] == b[0] or a[1] == b[1]:
                    raise SafetyError("Grid has zero area.")
                pts = [[a[0] + i / (nx - 1) * (b[0] - a[0]), a[1] + j / (ny - 1) * (b[1] - a[1])]
                       for j in range(ny) for i in (range(nx) if j % 2 == 0 else reversed(range(nx)))]
        else:
            raise SafetyError("Unsupported plan shape.")
        points.extend(pts)
        if len(points) > MAX_PLAN_POSITIONS:
            raise SafetyError(f"Plan exceeds {MAX_PLAN_POSITIONS} positions.")
    angle = math.radians(g["angle_deg"])
    positions = []
    for u, v in points:
        x, y = (u - .5) * g["x_range_um"], (.5 - v) * g["y_range_um"]
        positions.append({"x_um": g["x_center_um"] + x * math.cos(angle) - y * math.sin(angle),
                          "y_um": g["y_center_um"] + x * math.sin(angle) + y * math.cos(angle)})
    if limits is not None:
        for axis in ("x", "y"):
            low, high = limits[f"{axis}_min"], limits[f"{axis}_max"]
            if not math.isfinite(low) or not math.isfinite(high) or low >= high:
                raise SafetyError("Invalid scanner travel limits configuration.")
            if any(not low <= p[f"{axis}_um"] <= high for p in positions):
                raise SafetyError("Planned position exceeds configured scanner travel limits.")
    return {"positions": positions, "point_count": len(positions), "limits_verified": limits is not None}
