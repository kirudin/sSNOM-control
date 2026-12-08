"""Sequential spatial acquisition, executed under the API command lock."""
import copy
import json
import os
import time
from pathlib import Path

from measurement_safety import SafetyError, stage_status_safe, validate_plan
from xy_motion import distance, validate_move_scope


class PlanAcquisition:
    def __init__(self, owner):
        self.owner = owner
        self.running = False
        self.status = {"phase": "idle", "completed": 0, "total": 0}
        self.recent = []

    def update(self, **values):
        with self.owner.lock:
            self.status.update(values)

    def snapshot(self, after=None):
        with self.owner.lock:
            result = {**self.status, "running": self.running}
            if after is not None:
                result["results"] = [r for r in self.recent if r["index"] > after]
            return result

    def check_stop(self):
        if self.owner._should_stop():
            raise SafetyError("Plan stop requested; remaining positions were not executed.")

    def run(self, app, payload):
        o = self.owner
        if payload.get("confirm") is not True:
            raise SafetyError("Confirm the complete spatial acquisition before starting.")
        with o.lock:
            if self.running or o.acquiring or o.xy.running or o.xy.unconfirmed or o.stop_unconfirmed:
                raise SafetyError("Another operation is active or motion completion is unconfirmed.")
            self.running = True
            o.stop_requested = False
            self.recent = []
            self.status = {"id": f"plan-{time.time_ns()}", "request_id": str(payload.get("request_id", "")), "phase": "checking", "completed": 0,
                           "total": 0, "index": 0, "warning_count": 0, "message": "Checking plan and scanner state"}
        manifest, document = None, None

        def persist():
            if manifest is not None:
                document["status"] = self.snapshot()
                temporary = manifest.with_suffix(".json.tmp")
                temporary.write_text(json.dumps(document, ensure_ascii=False, indent=2), encoding="utf-8")
                temporary.replace(manifest)

        try:
            o.scan_interlock.require_idle(force=True)
            self.check_stop()
            scan = o.get_line_scan()
            raw_limits = os.environ.get("DELAYLIM_SCANNER_LIMITS_UM")
            plan = validate_plan(scan, payload, json.loads(raw_limits) if raw_limits else None)
            if not plan["positions"]:
                raise SafetyError("Plan has no measurement positions.")
            settings = copy.deepcopy(payload.get("settings") or {})
            channels = o._clean_channels(payload.get("channels") or settings.get("channels") or [])
            if not channels:
                raise SafetyError("At least one readout channel is required.")
            a, b = (int(round(float(settings[k]))) for k in ("a", "b"))
            velocity, accel = (int(round(float(settings[k]))) for k in ("velocity", "accel"))
            points = int(settings.get("points", 240))
            if not 2 <= points <= 2000:
                raise SafetyError("Curve points must be between 2 and 2000.")
            settings.update(start=a, end=b, a=a, b=b, velocity=velocity, accel=accel, points=points)
            with app.lock:
                controller, ser = app._require_connection()
                stage_status_safe(controller, controller.safe_read_status(ser), require_idle=True)
                controller.validate_motion_raw(a, b, velocity, accel)
            _, _, errors = o._read_channels_once(channels)
            if errors:
                raise SafetyError(f"Readout validation failed: {errors}")
            context = o.xy.context(scan)
            previous = context["position"]
            for index, target in enumerate(plan["positions"]):
                validate_move_scope(scan["geometry"], previous, target, allow_entry=index == 0)
                previous = target
            source_context = dict(o._get_save_context_unlocked())
            output_dir = Path(source_context["save_dir"]) / f"{source_context['base']}_{self.status['id']}"
            output_dir.mkdir(exist_ok=False)
            # Pin the output separately; live identity checks still compare the MVI source folder.
            save_context = {**source_context, "save_dir": str(output_dir)}
            manifest = output_dir / "plan.json"
            self.update(total=plan["point_count"], output_dir=str(output_dir), manifest_path=str(manifest))
            document = {"schema_version": 2, "source": source_context,
                        "scan_id": scan["id"], "scan_file": scan.get("filename"), "geometry": scan["geometry"],
                        "shapes": copy.deepcopy(payload["shapes"]), "positions": plan["positions"],
                        "settings": settings, "channels": channels, "measurements": [],
                        "initial_position": context["position"], "entry_from_outside": not context["inside_scan"]}
            persist()  # Verify the destination is writable before moving any hardware.
            for index, target in enumerate(plan["positions"], 1):
                self.check_stop()
                o.scan_interlock.require_idle(force=True)
                current_scan = o.get_line_scan()
                if current_scan["id"] != scan["id"] or o._get_save_context_unlocked() != source_context:
                    raise SafetyError("Saved scan or save directory changed. Plan stopped; refresh before restarting.")
                self.update(index=index, phase="moving", message=f"Moving to point {index}/{plan['point_count']}")
                with app.lock:
                    controller, ser = app._require_connection()
                    stage_status_safe(controller, controller.safe_read_status(ser), require_idle=True)
                    prepared = o.xy.prepare(scan, plan, index - 1)
                    self.check_stop()
                    moved = o.xy.execute(prepared["token"], scan, True)
                self.check_stop()
                o.scan_interlock.require_idle(force=True)
                self.update(phase="acquiring", position=moved["position"], message=f"Measuring point {index}/{plan['point_count']}")
                point_settings = {**settings, "plan_id": self.status["id"], "plan_index": index,
                                  "plan_total": plan["point_count"], "plan_scan_id": scan["id"],
                                  "plan_x_um": target["x_um"], "plan_y_um": target["y_um"]}
                result = o.acquire_spectrum(app, {**payload, "channels": channels, "settings": point_settings},
                                            fixed_save_context=save_context, spatial_position=moved["position"])
                entry = {"index": index, "target": target, "position": moved["position"], "acquisition": result}
                with o.lock:
                    self.recent = (self.recent + [entry])[-6:]
                document["measurements"].append({k: v for k, v in entry.items() if k != "acquisition"} | {
                    "saved": result.get("saved"), "incomplete": result.get("incomplete", False),
                    "spectrum_file": (result.get("saved") or {}).get("filename"),
                    "stopped": result.get("stopped", False), "error": result.get("error"),
                    "requested_points": result.get("requested_points"), "actual_points": result.get("actual_points"),
                    "sampling_shortfall": result.get("sampling_shortfall", False), "warning": result.get("warning", ""),
                    "recovery_path": result.get("recovery_path")})
                if result.get("stopped") or result.get("incomplete") or result.get("error") or not result.get("saved"):
                    self.update(phase="stopped" if o._should_stop() else "error",
                                message=result.get("error") or "Incomplete spectrum; remaining positions were not executed.")
                    break
                self.update(completed=index)
                if result.get("sampling_shortfall"):
                    self.update(warning_count=self.status["warning_count"] + 1,
                                last_warning=f"Point {index}: {result.get('warning', 'Fewer samples than requested.')}")
                persist()
                self.check_stop()
                verified = o.xy.context(scan)
                if not verified["inside_scan"] or distance(verified["position"], target) > o.xy.tolerance_um:
                    raise SafetyError("Scanner position changed during spectrum acquisition. Plan stopped.")
            else:
                warnings = self.status["warning_count"]
                self.update(phase="done", message="All planned spectra saved." +
                            (f" {warnings} point(s) have fewer samples than requested." if warnings else ""))
        except Exception as exc:
            self.update(phase="stopped" if o._should_stop() else "error", message=str(exc))
        finally:
            with o.lock:
                self.running = False
            try:
                persist()
            except Exception as exc:
                self.update(phase="error", message=f"{self.status.get('message', '')} Plan record save failed: {exc}")
        return self.snapshot(after=0)
