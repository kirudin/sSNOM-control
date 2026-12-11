"""Sequential spatial acquisition, executed under the API command lock."""
import copy
import base64
from datetime import datetime
import json
import math
import os
import time
from pathlib import Path

from measurement_safety import SafetyError, stage_status_safe, validate_plan, MAX_PLAN_POSITIONS, MAX_PLAN_REPEATS
from xy_motion import distance, validate_move_target
from line_scan import read_channel


def repeat_options(payload, point_count):
    repeat = payload.get("repeat", {"mode": "point", "count": 1})
    if not isinstance(repeat, dict) or repeat.get("mode") not in ("point", "plan"):
        raise SafetyError("Repeat mode must be point or plan.")
    count = repeat.get("count")
    if type(count) is not int or not 1 <= count <= MAX_PLAN_REPEATS:
        raise SafetyError(f"Repeat count must be an integer from 1 to {MAX_PLAN_REPEATS}.")
    if not 1 <= point_count <= MAX_PLAN_POSITIONS:
        raise SafetyError(f"Plan must contain 1 to {MAX_PLAN_POSITIONS} positions.")
    return {"mode": repeat["mode"], "count": count}


def measurement_order(point_count, repeat):
    if repeat["mode"] == "point":
        return ((p, r) for p in range(point_count) for r in range(1, repeat["count"] + 1))
    return ((p, r) for r in range(1, repeat["count"] + 1) for p in range(point_count))


class PlanRecord:
    """Append durable metadata without retaining all measurements in RAM."""
    def __init__(self, manifest, document, total):
        self.manifest, self.document, self.total = manifest, document, total
        self.journal = manifest.with_name("measurements.jsonl")
        self.progress = manifest.with_name("progress.json")
        self.count, self.next_checkpoint = 0, 1
        with self.journal.open("x", encoding="utf-8"):
            pass

    def append(self, entry):
        line = json.dumps(entry, ensure_ascii=False, separators=(",", ":"), allow_nan=False) + "\n"
        with self.journal.open("a", encoding="utf-8", newline="\n") as stream:
            stream.write(line)
            stream.flush()
            self.count += 1
            os.fsync(stream.fileno())

    def persist(self, status, final=False):
        progress = {**status, "measurement_records": self.count, "measurements_file": self.journal.name}
        temporary = self.progress.with_suffix(".json.tmp")
        temporary.write_text(json.dumps(progress, ensure_ascii=False), encoding="utf-8")
        temporary.replace(self.progress)
        if not (final or not self.manifest.exists() or self.total <= 256 or self.count >= self.next_checkpoint):
            return
        temporary = self.manifest.with_suffix(".json.tmp")
        # Preserve the final schema-3 measurements array, streaming one journal row at a time.
        base = {**self.document, "status": status, "measurements_file": self.journal.name,
                "measurement_records": self.count}
        self._write_snapshot(temporary, base)
        temporary.replace(self.manifest)
        self.next_checkpoint = self.count + max(256, self.count // 16)

    def _write_snapshot(self, destination, base):
        with destination.open("w", encoding="utf-8", newline="\n") as out:
            out.write("{")
            for key, value in base.items():
                out.write(json.dumps(key) + ":")
                json.dump(value, out, ensure_ascii=False, separators=(",", ":"))
                out.write(",")
            out.write('"measurements":[')
            with self.journal.open(encoding="utf-8") as records:
                for index, line in enumerate(records):
                    if not line.endswith("\n"):
                        raise OSError("Incomplete measurement journal record; original journal preserved.")
                    if index:
                        out.write(",")
                    out.write(line.rstrip("\n"))
            out.write("]}\n")


class PlanAcquisition:
    def __init__(self, owner):
        self.owner = owner
        self.running = False
        self.status = {"phase": "idle", "completed": 0, "total": 0}
        self.recent = []
        self.started = None
        self.finished = None
        self.cycle_started = None
        self.cycle_estimate = 0.
        self.recovery_context = None

    def update(self, **values):
        with self.owner.lock:
            self.status.update(values)

    def snapshot(self, after=None):
        with self.owner.lock:
            result = {**self.status, "running": self.running}
            now = self.finished if self.finished is not None else time.monotonic()
            result["elapsed_s"] = max(0., now - self.started) if self.started is not None else 0.
            total, completed = result["total"], result["completed"]
            result["progress_percent"] = 100. * completed / total if total else 0.
            if self.running and total:
                active = max(0., now - self.cycle_started) if self.cycle_started is not None else 0.
                result["remaining_s"] = max(0., self.cycle_estimate * (total - completed) - active)
                result["estimate_basis"] = "observed" if completed else "sweep_only"
            else:
                result["remaining_s"] = 0. if result.get("phase") == "done" else None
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
            self.started = time.monotonic()
            self.finished = self.cycle_started = None
            self.cycle_estimate = 0.
            self.status = {"id": f"plan-{time.time_ns()}", "request_id": str(payload.get("request_id", "")), "phase": "checking", "completed": 0,
                           "total": 0, "index": 0, "warning_count": 0, "message": "Checking plan and scanner state"}
            self.recovery_context = None
            o.recovery_job = {"kind": "plan", "id": self.status["id"]}
        manifest, document, record = None, None, None

        def persist(final=False):
            if record is not None:
                status = self.snapshot()
                if final:
                    status.update(running=False, remaining_s=0. if status["phase"] == "done" else None)
                record.persist(status, final=final)

        try:
            o.scan_interlock.require_idle(force=True)
            self.check_stop()
            scan = o.get_line_scan()
            raw_limits = os.environ.get("DELAYLIM_SCANNER_LIMITS_UM")
            plan = validate_plan(scan, payload, json.loads(raw_limits) if raw_limits else None)
            if not plan["positions"]:
                raise SafetyError("Plan has no measurement positions.")
            repeat = repeat_options(payload, plan["point_count"])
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
            ramp = max(accel / 1000., .001)
            span = abs(b - a)
            self.cycle_estimate = (2 * math.sqrt(span * ramp / velocity)
                                   if span <= velocity * ramp else span / velocity + ramp)
            _, _, errors = o._read_channels_once(channels)
            if errors:
                raise SafetyError(f"Readout validation failed: {errors}")
            context = o.xy.context(scan)
            for target in plan["positions"]:
                validate_move_target(scan["geometry"], target)
            source_context = dict(o._get_save_context_unlocked())
            output_dir = Path(source_context["save_dir"]) / f"{source_context['base']}_{self.status['id']}"
            output_dir.mkdir(exist_ok=False)
            # Pin the output separately; live identity checks still compare the MVI source folder.
            save_context = {**source_context, "save_dir": str(output_dir)}
            manifest = output_dir / "plan.json"
            self.update(total=plan["point_count"] * repeat["count"], point_count=plan["point_count"],
                        repeat=repeat, output_dir=str(output_dir), manifest_path=str(manifest))
            document = {"schema_version": 3, "source": source_context, "repeat": repeat,
                        "scanner": scan.get("scanner"), "scanner_calibration": scan.get("scanner_calibration"),
                        "scan_id": scan["id"], "scan_file": scan.get("filename"), "geometry": scan["geometry"],
                        "shapes": copy.deepcopy(payload["shapes"]), "positions": plan["positions"],
                        "settings": settings, "channels": channels,
                        "initial_position": context["position"], "entry_from_outside": not context["inside_scan"]}
            definition = {"format": "delaylim-plan", "version": 1,
                          "created_at": datetime.now().astimezone().isoformat(timespec="seconds"),
                          "scan": {key: scan.get(key) for key in ("id", "filename", "geometry", "scanner", "scanner_calibration")},
                          "shapes": document["shapes"], "repeat": repeat, "settings": settings}
            # Pin one displayed raster before movement; never re-read live VistaScan on reconnect.
            view_scan = {k: copy.deepcopy(v) for k, v in scan.items() if k != "channels"}
            view_scan["channels"] = [{k: v for k, v in c.items() if k != "path"} for c in scan.get("channels", [])]
            context = {"definition": definition, "scan": view_scan, "channels": channels,
                       "image_channel": 0, "pixels_base64": None}
            try:
                channel_index = int(payload.get("image_channel", 0))
                context["pixels_base64"] = base64.b64encode(read_channel(scan, channel_index)).decode("ascii")
                context["image_channel"] = channel_index
            except (OSError, ValueError, KeyError, TypeError) as exc:
                context["image_error"] = str(exc)
            with o.lock:
                self.recovery_context = context
            (output_dir / "plan-definition.json").write_text(json.dumps(definition, ensure_ascii=False, indent=2), encoding="utf-8")
            record = PlanRecord(manifest, document, plan["point_count"] * repeat["count"])
            persist()  # Verify the destination is writable before moving any hardware.
            previous_point = None
            completed_time = 0.
            for index, (point_index, repeat_index) in enumerate(measurement_order(plan["point_count"], repeat), 1):
                self.cycle_started = time.monotonic()
                target = plan["positions"][point_index]
                point_number = point_index + 1
                label = f"Point {point_number}/{plan['point_count']} | Repeat {repeat_index}/{repeat['count']}"
                self.check_stop()
                o.scan_interlock.require_idle(force=True)
                current_scan = o.get_line_scan()
                if current_scan["id"] != scan["id"] or o._get_save_context_unlocked() != source_context:
                    raise SafetyError("Saved scan or save directory changed. Plan stopped; refresh before restarting.")
                self.update(index=index, point_index=point_number, repeat_index=repeat_index,
                            phase="moving" if previous_point != point_index else "checking", message=label)
                with app.lock:
                    controller, ser = app._require_connection()
                    stage_status_safe(controller, controller.safe_read_status(ser), require_idle=True)
                    if previous_point != point_index:
                        prepared = o.xy.prepare(scan, plan, point_index)
                        self.check_stop()
                        moved = o.xy.execute(prepared["token"], scan, True)
                    else:
                        moved = o.xy.context(scan)
                        if not moved["inside_scan"] or distance(moved["position"], target) > o.xy.tolerance_um:
                            raise SafetyError("Scanner position changed between repeats. Plan stopped.")
                self.check_stop()
                o.scan_interlock.require_idle(force=True)
                self.update(phase="acquiring", position=moved["position"], message=label)
                point_settings = {**settings, "plan_id": self.status["id"], "plan_index": point_number,
                                  "plan_sequence": index, "plan_repeat_index": repeat_index,
                                  "plan_repeat_count": repeat["count"], "plan_repeat_mode": repeat["mode"],
                                  "plan_total": plan["point_count"], "plan_scan_id": scan["id"],
                                  "plan_x_um": target["x_um"], "plan_y_um": target["y_um"]}
                started_at = datetime.now().astimezone().isoformat(timespec="seconds")
                result = o.acquire_spectrum(app, {**payload, "channels": channels, "settings": point_settings},
                                            fixed_save_context={**save_context, "plan_filename": f"point{point_number:03d}_repeat{repeat_index:03d}.txt"},
                                            spatial_position=moved["position"])
                entry = {"index": index, "point_index": point_number, "repeat_index": repeat_index,
                         "repeat_mode": repeat["mode"], "started_at": started_at,
                         "finished_at": datetime.now().astimezone().isoformat(timespec="seconds"),
                         "target": target, "position": moved["position"], "acquisition": result}
                with o.lock:
                    self.recent = (self.recent + [entry])[-6:]
                record.append({k: v for k, v in entry.items() if k != "acquisition"} | {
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
                cycle_started = self.cycle_started
                self.cycle_estimate = (completed_time + time.monotonic() - cycle_started) / index
                self.cycle_started = None
                previous_point = point_index
                if result.get("sampling_shortfall"):
                    self.update(warning_count=self.status["warning_count"] + 1,
                                last_warning=f"{label}: {result.get('warning', 'Fewer samples than requested.')}")
                persist()
                self.check_stop()
                verified = o.xy.context(scan)
                if not verified["inside_scan"] or distance(verified["position"], target) > o.xy.tolerance_um:
                    raise SafetyError("Scanner position changed during spectrum acquisition. Plan stopped.")
                completed_time += time.monotonic() - cycle_started
                self.cycle_estimate = completed_time / index
            else:
                warnings = self.status["warning_count"]
                self.update(phase="done", message="All planned spectra saved." +
                            (f" {warnings} spectrum/spectra have fewer samples than requested." if warnings else ""))
        except Exception as exc:
            self.update(phase="stopped" if o._should_stop() else "error", message=str(exc))
        finally:
            try:
                persist(final=True)
            except Exception as exc:
                self.update(phase="error", message=f"{self.status.get('message', '')} Plan record save failed: {exc}")
            finally:
                with o.lock:
                    self.running = False
                    self.finished = time.monotonic()
        return self.snapshot(after=0)
