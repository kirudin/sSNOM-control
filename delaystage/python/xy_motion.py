"""Checked XY moves to saved-scan targets, allowing initial entry from outside."""
import math
import json
import os
import secrets
import time

from measurement_safety import SafetyError


def scan_local_position(g, p):
    angle = math.radians(g["angle_deg"])
    dx, dy = p["x_um"] - g["x_center_um"], p["y_um"] - g["y_center_um"]
    return dx * math.cos(angle) + dy * math.sin(angle), -dx * math.sin(angle) + dy * math.cos(angle)


def inside_scan(g, p, epsilon=1e-8):
    x, y = scan_local_position(g, p)
    return abs(x) <= g["x_range_um"] / 2 + epsilon and abs(y) <= g["y_range_um"] / 2 + epsilon


def distance(a, b):
    return math.hypot(a["x_um"] - b["x_um"], a["y_um"] - b["y_um"])


def move_envelope_inside(g, a, b):
    # Do not assume the SDK interpolates X/Y synchronously. Cover either axis order.
    return all(inside_scan(g, {"x_um": x, "y_um": y})
               for x in (a["x_um"], b["x_um"]) for y in (a["y_um"], b["y_um"]))


def validate_move_scope(g, current, target, *, allow_entry=False):
    if not inside_scan(g, target):
        raise SafetyError("Target is outside the saved scan.")
    if allow_entry and not inside_scan(g, current):
        return
    if not move_envelope_inside(g, current, target):
        raise SafetyError("Move envelope crosses the rotated scan boundary. Only the initial entry may start outside.")


def scan_context(scan, raw):
    g = scan.get("geometry")
    if not g or not scan.get("scanner") or raw["scanner"] != scan["scanner"]:
        raise SafetyError("Scanner identity or saved scan geometry does not match.")
    area = raw["area"]
    # Match live area to saved physical coordinates instead of guessing units from magnitude.
    scales = [factor for factor in (1e6, 1.) if all(
        math.isfinite(float(area[key])) and math.isclose(float(area[key]) * factor, g[dest], rel_tol=1e-7, abs_tol=1e-6)
        for key, dest in (("centerX", "x_center_um"), ("centerY", "y_center_um"), ("width", "x_range_um")))]
    if len(scales) != 1:
        raise SafetyError("Live scanner area/units differ from the saved scan. Save/refresh the current scan first.")
    # VistaScan SDK returns radians (verified against the header's degree value).
    angle = math.degrees(float(raw["angle"]))
    if not math.isfinite(angle) or abs((angle - g["angle_deg"] + 180) % 360 - 180) > 1e-6:
        raise SafetyError("Live scan angle differs from the saved scan.")
    scale = scales[0]
    position = {f"{axis}_um": float(raw["position"][axis]) * scale for axis in ("x", "y")}
    if not all(math.isfinite(v) for v in position.values()):
        raise SafetyError("Scanner position is not finite.")
    return {"position": position, "inside_scan": inside_scan(g, position),
            "raw_to_um": scale, "scanner": raw["scanner"], "scan_id": scan["id"]}


class XYMotion:
    def __init__(self, owner):
        self.owner = owner
        self.running = False
        self.unconfirmed = False
        self.prepared = None
        self.status = {"phase": "idle", "message": "No XY move requested."}
        self.tolerance_um = .01
        self.timeout_s = 5.
        self.command_timeout_s = 10.
        self.settling_s = .2

    def context(self, scan):
        vs = self.owner._require_vistascan()
        self.owner.scan_interlock.require_idle(force=True)
        raw = self.owner.vista_read.call(lambda: {"scanner": vs.GetCurrentScanner(), "area": vs.GetScanParameter_Area(),
                                                "angle": vs.GetScanParameter_Angle(), "position": vs.GetScannerPosition()},
                                         operation="XY context/readback query")
        context = scan_context(scan, raw)
        limits_raw = os.environ.get("DELAYLIM_SCANNER_LIMITS_UM")
        if limits_raw:
            limits = json.loads(limits_raw)
            for axis in ("x", "y"):
                low, high = limits[f"{axis}_min"], limits[f"{axis}_max"]
                if not math.isfinite(low) or not math.isfinite(high) or low >= high:
                    raise SafetyError("Invalid scanner travel limits configuration.")
                if not low <= context["position"][f"{axis}_um"] <= high:
                    raise SafetyError("Current position exceeds configured scanner travel limits.")
        return context

    def prepare(self, scan, plan, index):
        self.prepared = None
        if self.running or self.unconfirmed or self.owner.acquiring or self.owner.stop_unconfirmed:
            raise SafetyError("Motion/acquisition is active or its completion is unconfirmed.")
        if type(index) is not int or not 0 <= index < len(plan["positions"]):
            raise SafetyError("Select one numbered position first.")
        if not self.owner.plan.running:
            self.owner.stop_requested = False
        context = self.context(scan)
        if self.owner._should_stop():
            raise SafetyError("XY preparation was cancelled.")
        target = dict(plan["positions"][index])
        allow_entry = index == 0 and not context["inside_scan"]
        validate_move_scope(scan["geometry"], context["position"], target, allow_entry=allow_entry)
        token = secrets.token_urlsafe(24)
        self.prepared = {"token": token, "expires": time.monotonic() + 30, "scan": scan, "context": context,
                         "target": target, "allow_entry": allow_entry}
        return {"token": token, "expires_in_s": 30, "position_index": index, "current": context["position"], "target": target,
                "distance_um": distance(context["position"], target), "tolerance_um": self.tolerance_um,
                "settling_ms": self.settling_s * 1000, "scope": "saved_scan_targets", "entry_from_outside": allow_entry}

    def execute(self, token, scan, confirm):
        prepared, self.prepared = self.prepared, None
        if confirm is not True or not prepared or token != prepared["token"] or time.monotonic() > prepared["expires"]:
            raise SafetyError("XY confirmation is missing, expired or already used. Prepare again.")
        if scan["id"] != prepared["scan"]["id"]:
            raise SafetyError("Saved scan changed after confirmation. Prepare again.")
        if self.running or self.unconfirmed or self.owner.acquiring or self.owner.stop_unconfirmed:
            raise SafetyError("Another operation is active or unconfirmed.")
        self.running = True
        self.status = {"phase": "checking", "target": prepared["target"], "message": "Checking selected XY move"}
        try:
            context = self.context(scan)
            if distance(context["position"], prepared["context"]["position"]) > self.tolerance_um:
                raise SafetyError("Scanner moved after confirmation. Prepare the move again.")
            if context["raw_to_um"] != prepared["context"]["raw_to_um"]:
                raise SafetyError("Scanner coordinate conversion changed.")
            validate_move_scope(scan["geometry"], context["position"], prepared["target"],
                                allow_entry=prepared["allow_entry"])
            if self.owner._should_stop():
                raise SafetyError("XY move cancelled before command dispatch.")
            vs = self.owner._require_vistascan()
            target = prepared["target"]
            # Once dispatched, a timeout is an unknown physical state, never a successful stop.
            self.status.update(phase="moving", message="Moving selected point; waiting for readback")
            self.owner.scan_interlock.require_idle(force=True)
            if self.owner._should_stop():
                raise SafetyError("XY move cancelled before command dispatch.")
            command = {axis: target[f"{axis}_um"] / context["raw_to_um"] for axis in ("x", "y")}
            self.unconfirmed = True
            # SETANDQUERY can wait for motion; it is not a one-second channel read.
            # Keep the same single-flight gate so a timeout cannot dispatch a retry.
            self.owner.vista_read.call(lambda: vs.SetScannerPosition(command),
                                      timeout_s=self.command_timeout_s,
                                      operation=f"XY move command response ({self.command_timeout_s:g} s limit)")
            deadline, stable_since = time.monotonic() + self.timeout_s, None
            while time.monotonic() < deadline:
                current = self.context(scan)["position"]
                self.status.update(position=current)
                if inside_scan(scan["geometry"], current) and distance(current, target) <= self.tolerance_um:
                    stable_since = stable_since or time.monotonic()
                    if time.monotonic() - stable_since >= self.settling_s:
                        self.unconfirmed = False
                        self.status.update(phase="done", message="XY target readback confirmed. No spectrum was acquired.")
                        return {**self.status, "cancel_requested": self.owner._should_stop()}
                else:
                    stable_since = None
                time.sleep(.05)
            raise SafetyError("XY position did not settle at the requested target before timeout.")
        except Exception as exc:
            self.status.update(phase="unconfirmed" if self.unconfirmed else "blocked", message=str(exc))
            raise
        finally:
            self.running = False

    def verify(self, scan, confirm):
        if confirm is not True or self.running or self.owner.acquiring or self.owner.plan.running or self.owner.stop_unconfirmed:
            raise SafetyError("Request an explicit XY recheck only after active motion/acquisition has stopped.")
        # BoundedRead refuses access while a timed-out native command is still pending.
        first = self.context(scan)["position"]
        for _ in range(3):
            time.sleep(.1)
            current = self.context(scan)["position"]
            if distance(first, current) > self.tolerance_um:
                raise SafetyError("Scanner position is still changing. XY execution remains locked.")
        self.unconfirmed = False
        self.status = {"phase": "verified", "position": current, "message": "Stable XY position verified; no motion commanded."}
        return self.status
