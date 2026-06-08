#!/usr/bin/env python3
from __future__ import annotations

import argparse
import bisect
import importlib.util
import json
import math
import os
import threading
import time
import traceback
import urllib.request
from dataclasses import dataclass
from http import HTTPStatus
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any
from urllib.parse import urlencode, urlparse


def _nan() -> float:
    return float("nan")


def _json_safe(value: Any) -> Any:
    if isinstance(value, float):
        return value if math.isfinite(value) else None
    if isinstance(value, dict):
        return {str(k): _json_safe(v) for k, v in value.items()}
    if isinstance(value, list):
        return [_json_safe(v) for v in value]
    return value


def _to_float(v: Any) -> float:
    try:
        if v is None:
            return _nan()
        return float(v)
    except Exception:
        return _nan()


def _interp_uniform_segment(
    sample_t: list[float],
    sample_y: list[float],
    t_start: float,
    t_end: float,
    resolution: int,
) -> list[float]:
    if t_end <= t_start or resolution <= 0 or not sample_t or len(sample_t) != len(sample_y):
        return [_nan()] * max(0, resolution)
    out = [_nan()] * resolution
    for i in range(resolution):
        x = t_start + (t_end - t_start) * (i / resolution)
        j = bisect.bisect_left(sample_t, x)
        if j <= 0:
            out[i] = sample_y[0]
            continue
        if j >= len(sample_t):
            out[i] = sample_y[-1]
            continue
        t_l = sample_t[j - 1]
        t_r = sample_t[j]
        y_l = sample_y[j - 1]
        y_r = sample_y[j]
        if not (math.isfinite(y_l) and math.isfinite(y_r)) or t_r <= t_l:
            out[i] = _nan()
            continue
        a = (x - t_l) / (t_r - t_l)
        out[i] = y_l + (y_r - y_l) * a
    return out


def map_signal_to_forward_backward_rows(
    rows: list[dict[str, Any]],
    samples: list[dict[str, Any]],
    resolution: int,
    signal_index: int = 0,
    crop_fraction_start: float = 0.0,
    crop_fraction_end: float = 0.0,
    align_backward: bool = True,
) -> tuple[list[list[float]], list[list[float]], list[int], list[tuple[float, float, float]]]:
    if len(rows) < 2 or resolution <= 0:
        return ([], [], [], [])

    st: list[float] = []
    sy: list[float] = []
    for s in samples:
        t = _to_float(s.get("t"))
        vals = s.get("vals") or []
        if not isinstance(vals, list) or signal_index >= len(vals):
            continue
        y = _to_float(vals[signal_index])
        if math.isfinite(t):
            st.append(t)
            sy.append(y)
    if len(st) < 2:
        return ([], [], [], [])

    order = sorted(range(len(st)), key=lambda i: st[i])
    st = [st[i] for i in order]
    sy = [sy[i] for i in order]

    c0 = max(0.0, min(0.45, float(crop_fraction_start)))
    c1 = max(0.0, min(0.45, float(crop_fraction_end)))
    if c0 + c1 >= 0.9:
        c0 = 0.0
        c1 = 0.0

    fwd_rows: list[list[float]] = []
    bwd_rows: list[list[float]] = []
    row_ids: list[int] = []
    row_ranges: list[tuple[float, float, float]] = []

    for i in range(1, len(rows)):
        t0 = _to_float(rows[i - 1].get("t"))
        t1 = _to_float(rows[i].get("t"))
        if not (math.isfinite(t0) and math.isfinite(t1)) or t1 <= t0:
            continue
        row_id = int(rows[i].get("row", i))
        t_mid = 0.5 * (t0 + t1)
        # half-line crop (edge turn-around suppression)
        f0 = t0 + (t_mid - t0) * c0
        f1 = t_mid - (t_mid - t0) * c1
        b0 = t_mid + (t1 - t_mid) * c0
        b1 = t1 - (t1 - t_mid) * c1

        fwd = _interp_uniform_segment(st, sy, f0, f1, resolution)
        bwd = _interp_uniform_segment(st, sy, b0, b1, resolution)
        if align_backward:
            bwd = list(reversed(bwd))

        fwd_rows.append(fwd)
        bwd_rows.append(bwd)
        row_ids.append(row_id)
        row_ranges.append((t0, t_mid, t1))

    return (fwd_rows, bwd_rows, row_ids, row_ranges)


@dataclass
class CaptureConfig:
    hf2_state_url: str = "http://127.0.0.1:8766/state"
    hf2_timeout_s: float = 0.6
    hf2_poll_interval_s: float = 0.005
    pixel_sample_interval_s: float = 0.0005
    event_wait_ms: int = 20
    max_capture_s: float = 600.0
    reverse_odd_rows: bool = True
    panel_signals: tuple[str, str, str] = ("a", "", "")
    mvi_reference_channel: str = "Topography"
    validation_mode: str = "row"  # row | interactive | compare
    crop_fraction_start: float = 0.03
    crop_fraction_end: float = 0.03


class MviImagingBridge:
    def __init__(self) -> None:
        self._lock = threading.RLock()
        self._config = CaptureConfig()
        self._vistascan = None
        self._vs_connected = False
        self._hf2_source_label = "Companion a"
        self._capture_thread: threading.Thread | None = None
        self._stop_event = threading.Event()
        self._hf2_time_origin = 0.0
        self._hf2_stream_origin: float | None = None

        self._state = "idle"
        self._last_error: str | None = None
        self._scan_info: dict[str, Any] = {}
        self._rows: list[dict[str, Any]] = []
        self._hf2_samples: list[dict[str, Any]] = []
        self._hf2_since: int | None = None
        self._y_current = 0
        self._images: list[list[list[float]]] = [[], [], [], [], [], []]
        self._counts: list[list[list[int]]] = [[], [], [], [], [], []]
        self._current_segment_active = False
        self._current_segment_direction: str | None = None
        self._current_row = -1
        self._segment_start_t = 0.0
        self._segment_start_pixel = -1
        self._segment_last_t = 0.0
        self._segment_last_pixel = -1
        self._segment_samples = 0
        self._last_pixel_valid = False
        self._last_pixel = -1
        self._last_debug: dict[str, Any] = {}
        self._row_validation: list[dict[str, Any]] = []
        self._validation_report: dict[str, Any] = {}
        self._pixel_events: dict[int, list[tuple[int, float]]] = {}
        self._line_diagnostic: dict[str, Any] = {}

        self._formula_map = {
            "Demod 1 R": "a",
            "Demod 2 R": "b",
            "Demod 3 R": "c",
            "Demod 4 R": "d",
            "Demod 5 R": "e",
            "Demod 6 R": "f",
        }

    def _alloc_fixed_images(self, n: int) -> list[list[list[float]]]:
        return [
            [[_nan() for _ in range(n)] for _ in range(n)],
            [[_nan() for _ in range(n)] for _ in range(n)],
            [[_nan() for _ in range(n)] for _ in range(n)],
            [[_nan() for _ in range(n)] for _ in range(n)],
            [[_nan() for _ in range(n)] for _ in range(n)],
            [[_nan() for _ in range(n)] for _ in range(n)],
        ]

    def _alloc_fixed_counts(self, n: int) -> list[list[list[int]]]:
        return [
            [[0 for _ in range(n)] for _ in range(n)],
            [[0 for _ in range(n)] for _ in range(n)],
            [[0 for _ in range(n)] for _ in range(n)],
            [[0 for _ in range(n)] for _ in range(n)],
            [[0 for _ in range(n)] for _ in range(n)],
            [[0 for _ in range(n)] for _ in range(n)],
        ]

    def _reset_pixel_mapping_state(self, resolution: int) -> None:
        self._images = self._alloc_fixed_images(resolution)
        self._counts = self._alloc_fixed_counts(resolution)
        self._current_segment_active = False
        self._current_segment_direction = None
        self._current_row = -1
        self._segment_start_t = 0.0
        self._segment_start_pixel = -1
        self._segment_last_t = 0.0
        self._segment_last_pixel = -1
        self._segment_samples = 0
        self._last_pixel_valid = False
        self._last_pixel = -1

    def _latest_hf2_values(self) -> list[float] | None:
        if not self._hf2_samples:
            return None
        vals = self._hf2_samples[-1].get("vals")
        if not isinstance(vals, list) or len(vals) < 3:
            return None
        return [_to_float(vals[i]) for i in range(3)]

    def _hf2_values_at(self, t_query: float) -> list[float] | None:
        if len(self._hf2_samples) < 2:
            return self._latest_hf2_values()
        samples = self._hf2_samples
        times = [_to_float(s.get("t")) for s in samples]
        if not math.isfinite(t_query):
            return self._latest_hf2_values()
        j = bisect.bisect_left(times, t_query)
        if j <= 0:
            vals = samples[0].get("vals")
            return [_to_float(vals[i]) for i in range(3)] if isinstance(vals, list) and len(vals) >= 3 else None
        if j >= len(samples):
            vals = samples[-1].get("vals")
            return [_to_float(vals[i]) for i in range(3)] if isinstance(vals, list) and len(vals) >= 3 else None
        t0 = times[j - 1]
        t1 = times[j]
        vals0 = samples[j - 1].get("vals")
        vals1 = samples[j].get("vals")
        if not (math.isfinite(t0) and math.isfinite(t1)) or t1 <= t0:
            return self._latest_hf2_values()
        if not (isinstance(vals0, list) and isinstance(vals1, list) and len(vals0) >= 3 and len(vals1) >= 3):
            return None
        a = (t_query - t0) / (t1 - t0)
        out = []
        for i in range(3):
            y0 = _to_float(vals0[i])
            y1 = _to_float(vals1[i])
            if math.isfinite(y0) and math.isfinite(y1):
                out.append(y0 + (y1 - y0) * a)
            elif math.isfinite(y1):
                out.append(y1)
            else:
                out.append(y0)
        return out

    def _resample_hf2_line(self, t_start: float, t_end: float, resolution: int) -> tuple[list[float], list[int]]:
        line = [_nan()] * resolution
        counts = [0] * resolution
        if t_end <= t_start or resolution <= 0:
            return line, counts
        samples = self._fetch_hf2_samples_for_elapsed_window(t_start, t_end)
        if not samples:
            return line, counts

        points: list[tuple[float, float]] = []
        span = t_end - t_start
        buckets: list[list[float]] = [[] for _ in range(resolution)]
        for sample in samples:
            t = _to_float(sample.get("t"))
            if not math.isfinite(t) or t < t_start or t > t_end:
                continue
            vals = sample.get("vals")
            if not isinstance(vals, list) or not vals:
                continue
            value = _to_float(vals[0])
            if not math.isfinite(value):
                continue
            points.append((t, value))
            pixel = int((t - t_start) / span * resolution)
            pixel = max(0, min(resolution - 1, pixel))
            buckets[pixel].append(value)

        for pixel, bucket in enumerate(buckets):
            counts[pixel] = len(bucket)
        if not points:
            return line, counts

        points.sort(key=lambda item: item[0])
        ts = [item[0] for item in points]
        ys = [item[1] for item in points]
        if len(points) == 1:
            return [ys[0] for _ in range(resolution)], counts

        for pixel in range(resolution):
            # Use pixel-center time, not bin edge, so the line is spatially balanced.
            t_query = t_start + span * ((pixel + 0.5) / resolution)
            j = bisect.bisect_left(ts, t_query)
            if j <= 0:
                line[pixel] = ys[0]
                continue
            if j >= len(ts):
                line[pixel] = ys[-1]
                continue
            t0 = ts[j - 1]
            t1 = ts[j]
            y0 = ys[j - 1]
            y1 = ys[j]
            if t1 <= t0:
                line[pixel] = y1
            else:
                a = (t_query - t0) / (t1 - t0)
                line[pixel] = y0 + (y1 - y0) * a
        return line, counts

    def _finish_pixel_segment(self, t_end: float, pixel_end: int) -> None:
        resolution = int(self._scan_info.get("resolution") or 0)
        if resolution <= 0 or not self._current_segment_active:
            return

        start_pixel = self._segment_start_pixel
        end_pixel = pixel_end
        if not (0 <= start_pixel < resolution and 0 <= end_pixel < resolution):
            return

        direction = "fwd" if end_pixel >= start_pixel else "bwd"
        # Ignore parked/partial tiny segments. Proper lines run close to the full x range.
        span_px = abs(end_pixel - start_pixel)
        min_span_px = max(8, int(resolution * 0.7))
        if span_px < min_span_px:
            self._last_debug["pixel_segment_ignored"] = {
                "start_pixel": start_pixel,
                "end_pixel": end_pixel,
                "span_px": span_px,
                "samples": self._segment_samples,
            }
            return

        if direction == "fwd" or self._current_row < 0:
            self._current_row += 1
        row = self._current_row
        if row < 0 or row >= resolution:
            return

        line, counts = self._resample_hf2_line(self._segment_start_t, t_end, resolution)
        if direction == "bwd":
            line = list(reversed(line))
            counts = list(reversed(counts))
        panel = 0 if direction == "fwd" else 3
        self._images[panel][row] = line
        self._counts[panel][row] = counts
        self._y_current = max(self._y_current, row + 1)
        self._last_debug["pixel_segment_finished"] = {
            "row": row,
            "direction": direction,
            "t_start": self._segment_start_t,
            "t_end": t_end,
            "duration_s": t_end - self._segment_start_t,
            "start_pixel": start_pixel,
            "end_pixel": end_pixel,
            "pixel_span": span_px,
            "pixel_samples": self._segment_samples,
            "hf2_points_used": sum(counts),
            "filled_pixels": sum(1 for c in counts if c > 0),
        }

    def _observe_pixel_index(self, pixel_value: float, elapsed_s: float) -> None:
        resolution = int(self._scan_info.get("resolution") or 0)
        if resolution <= 0:
            return
        pixel = int(round(pixel_value)) if math.isfinite(pixel_value) else -1
        valid = 0 <= pixel < resolution

        if valid and not self._last_pixel_valid:
            self._current_segment_active = True
            self._current_segment_direction = None
            self._segment_start_t = elapsed_s
            self._segment_start_pixel = pixel
            self._segment_last_t = elapsed_s
            self._segment_last_pixel = pixel
            self._segment_samples = 1
            self._last_debug["pixel_segment_start"] = {
                "pixel": pixel,
                "t": elapsed_s,
            }

        if valid and self._current_segment_active:
            self._segment_last_t = elapsed_s
            self._segment_last_pixel = pixel
            self._segment_samples += 1

        if (not valid) and self._last_pixel_valid:
            self._finish_pixel_segment(self._segment_last_t, self._segment_last_pixel)
            self._current_segment_active = False
            self._current_segment_direction = None

        self._last_pixel_valid = valid
        self._last_pixel = pixel

    def _line_direction(self, row_idx: int) -> str:
        directions = int(self._scan_info.get("directions") or 0)
        has_fwd = bool(directions & 1)
        has_bwd = bool(directions & 2)
        # fly(4) is still physically forward for data ordering purposes
        if has_fwd and has_bwd:
            return "fwd" if (row_idx % 2 == 0) else "bwd"
        if has_bwd and not has_fwd:
            return "bwd"
        return "fwd"

    def _load_vistascan(self) -> None:
        if self._vistascan is not None:
            return
        program_files = Path(os.environ.get("ProgramFiles", r"C:\Program Files"))
        vs_py = program_files / "Molecular Vista" / "VistaScan" / "scripting.22" / "VistaScan.py"
        if not vs_py.exists():
            raise FileNotFoundError(str(vs_py))
        spec = importlib.util.spec_from_file_location("VistaScan", str(vs_py))
        mod = importlib.util.module_from_spec(spec)
        assert spec.loader is not None
        spec.loader.exec_module(mod)
        self._vistascan = mod

    def _connect_vistascan(self) -> None:
        self._load_vistascan()
        if self._vs_connected:
            return
        self._vistascan.Connect()
        self._vs_connected = True

    def _disconnect_vistascan(self) -> None:
        if self._vs_connected and self._vistascan is not None:
            try:
                self._vistascan.Disconnect()
            except Exception:
                pass
        self._vs_connected = False

    def _companion_samples_url(self) -> str:
        parsed = urlparse(self._config.hf2_state_url)
        if parsed.path.endswith("/state"):
            return self._config.hf2_state_url[: -len("/state")] + "/samples"
        return self._config.hf2_state_url.rstrip("/") + "/samples"

    def _sync_hf2_stream_origin(self) -> None:
        request_started = time.perf_counter()
        payload = self._fetch_hf2_state()
        request_finished = time.perf_counter()
        stream_time = _to_float(payload.get("stream_time_s"))
        if not math.isfinite(stream_time):
            batch = payload.get("stream_time_s_batch") or []
            if batch:
                stream_time = _to_float(batch[-1])
        if not math.isfinite(stream_time):
            raise RuntimeError("Companion stream_time_s is not available")
        elapsed_at_sync = 0.5 * (request_started + request_finished) - self._hf2_time_origin
        self._hf2_stream_origin = stream_time - elapsed_at_sync
        self._hf2_since = payload.get("sample_sequence") if isinstance(payload.get("sample_sequence"), int) else None
        self._hf2_source_label = self._companion_signal_label(payload)
        self._last_debug["hf2_stream_origin"] = self._hf2_stream_origin
        self._last_debug["hf2_stream_time_at_sync"] = stream_time
        self._last_debug["hf2_elapsed_at_sync"] = elapsed_at_sync
        self._last_debug["hf2_origin_sequence"] = self._hf2_since

    def _fetch_hf2_samples_for_elapsed_window(self, elapsed_start: float, elapsed_end: float) -> list[dict[str, Any]]:
        if self._hf2_stream_origin is None:
            return []
        t0 = self._hf2_stream_origin + elapsed_start
        t1 = self._hf2_stream_origin + elapsed_end
        query = urlencode({"t0": f"{t0:.9f}", "t1": f"{t1:.9f}"})
        url = f"{self._companion_samples_url()}?{query}"
        req = urllib.request.Request(url, headers={"Accept": "application/json"})
        with urllib.request.urlopen(req, timeout=max(1.0, self._config.hf2_timeout_s)) as resp:
            payload = json.loads(resp.read().decode("utf-8"))
        samples = self._payload_samples(payload, elapsed_end)
        self._hf2_source_label = self._companion_signal_label(payload)
        self._last_debug["hf2_samples_window"] = {
            "stream_t0": t0,
            "stream_t1": t1,
            "elapsed_t0": elapsed_start,
            "elapsed_t1": elapsed_end,
            "samples": len(samples),
            "companion_samples": payload.get("samples_in_batch", 0),
            "buffer_samples": payload.get("buffer_samples"),
        }
        return samples

    def _companion_signal_label(self, payload: dict[str, Any]) -> str:
        expr = self._config.panel_signals[0].strip()
        if len(expr) == 1 and expr.lower() in "abcdefgh":
            idx = "abcdefgh".index(expr.lower())
            sources = payload.get("sources")
            if isinstance(sources, list) and idx < len(sources) and isinstance(sources[idx], dict):
                label = sources[idx].get("label")
                if isinstance(label, str) and label.strip():
                    return label.strip()
            return f"Companion {expr.lower()}"
        return expr or "Companion signal"

    def _fetch_hf2_state(self) -> dict[str, Any]:
        url = self._config.hf2_state_url
        if self._hf2_since is not None:
            url = f"{url}?since={self._hf2_since}"
        req = urllib.request.Request(url, headers={"Accept": "application/json"})
        with urllib.request.urlopen(req, timeout=self._config.hf2_timeout_s) as resp:
            payload = json.loads(resp.read().decode("utf-8"))
        seq = payload.get("sample_sequence")
        if isinstance(seq, (int, float)) and math.isfinite(seq):
            self._hf2_since = int(seq)
        return payload

    def _formula_env(self, raw: list[Any]) -> dict[str, Any]:
        env: dict[str, Any] = {"sqrt": math.sqrt, "abs": abs, "min": min, "max": max}
        for k, v in zip("abcdefgh", raw):
            f = _to_float(v)
            env[k] = f
            env[k.upper()] = f
        for _ in range(4):
            changed = False
            for key, expr in self._formula_map.items():
                try:
                    val = _to_float(eval(expr, {"__builtins__": {}}, env))
                except Exception:
                    val = _nan()
                if env.get(key) != val:
                    env[key] = val
                    env[key.lower()] = val
                    changed = True
            if not changed:
                break
        return env

    def _eval_signal(self, raw: list[Any], expr: str) -> float:
        env = self._formula_env(raw)
        try:
            return _to_float(eval(expr, {"__builtins__": {}}, env))
        except Exception:
            return _nan()

    def _payload_samples(self, payload: dict[str, Any], elapsed_s: float) -> list[dict[str, Any]]:
        raw_batch = payload.get("raw_batch") or []
        t_batch = payload.get("stream_time_s_batch") or []
        out: list[dict[str, Any]] = []
        if raw_batch and t_batch and len(raw_batch) == len(t_batch):
            last_t = t_batch[-1]
            for raw, t in zip(raw_batch, t_batch):
                local_t = elapsed_s - (last_t - t)
                vals = [self._eval_signal(raw, self._config.panel_signals[i]) for i in range(3)]
                out.append({"t": local_t, "raw": raw, "vals": vals})
            return out
        raw = payload.get("raw")
        if isinstance(raw, list) and len(raw) >= 8:
            vals = [self._eval_signal(raw, self._config.panel_signals[i]) for i in range(3)]
            out.append({"t": elapsed_s, "raw": raw, "vals": vals})
        return out

    def _append_row(self, row_idx: int, t0: float, t1: float) -> None:
        if t1 <= t0:
            return
        if not self._hf2_samples:
            return
        resolution = int(self._scan_info.get("resolution") or 256)
        if resolution <= 0:
            return
        row_slot = row_idx % resolution
        direction_mode = self._line_direction(row_idx)

        # Fixed N x N image strategy
        if not self._images or len(self._images[0]) != resolution:
            self._reset_pixel_mapping_state(resolution)

        for panel in range(3):
            one_panel_samples: list[dict[str, Any]] = []
            for s in self._hf2_samples:
                vals = s.get("vals") or []
                if isinstance(vals, list) and panel < len(vals):
                    one_panel_samples.append({"t": s.get("t"), "vals": [vals[panel]]})
            fwd_rows, bwd_rows, _, _ = map_signal_to_forward_backward_rows(
                rows=[{"t": t0, "row": row_idx - 1}, {"t": t1, "row": row_idx}],
                samples=one_panel_samples,
                resolution=resolution,
                signal_index=0,
                crop_fraction_start=self._config.crop_fraction_start,
                crop_fraction_end=self._config.crop_fraction_end,
                align_backward=self._config.reverse_odd_rows,
            )
            line_fwd = fwd_rows[0] if fwd_rows else [_nan()] * resolution
            line_bwd = bwd_rows[0] if bwd_rows else [_nan()] * resolution

            # panels 0..2 => FWD(A,B,C), panels 3..5 => BWD(A,B,C)
            self._images[panel][row_slot] = line_fwd
            self._images[panel + 3][row_slot] = line_bwd

            if panel == 0:
                self._update_line_diagnostic(row_idx=row_idx, hf2_fwd=line_fwd, hf2_bwd=line_bwd)
                validate_line = line_bwd if direction_mode == "bwd" else line_fwd
                if self._config.validation_mode in ("row", "compare"):
                    self._validate_against_mvi_row(
                        row_idx=row_idx,
                        source_mode="row",
                        direction_mode=direction_mode,
                        hf2_line=validate_line,
                    )
        self._y_current = min(resolution, max(self._y_current, row_slot + 1))
        self._last_debug["line_direction"] = direction_mode
        self._last_debug["line_window"] = [t0, t1]
        self._last_debug["line_row_slot"] = row_slot

    def _normalize_line(self, line: list[float]) -> list[float]:
        vals = [v for v in line if math.isfinite(v)]
        if len(vals) < 2:
            return [_nan() for _ in line]
        lo = min(vals)
        hi = max(vals)
        if hi <= lo:
            return [0.5 if math.isfinite(v) else _nan() for v in line]
        return [((v - lo) / (hi - lo)) if math.isfinite(v) else _nan() for v in line]

    def _update_line_diagnostic(self, row_idx: int, hf2_fwd: list[float], hf2_bwd: list[float]) -> None:
        mvi_fwd = self._safe_get_image_data(self._config.mvi_reference_channel, row_idx, "fwd")
        mvi_bwd = self._safe_get_image_data(self._config.mvi_reference_channel, row_idx, "bwd")
        diag: dict[str, Any] = {
            "row": int(row_idx),
            "reference_channel": self._config.mvi_reference_channel,
            "signal": self._hf2_source_label,
        }
        if mvi_fwd:
            corr, shift = self._line_similarity_and_shift(mvi_fwd, hf2_fwd)
            diag["fwd"] = {
                "corr": corr,
                "shift": shift,
                "mvi": self._normalize_line(mvi_fwd),
                "hf2": self._normalize_line(hf2_fwd),
                "mvi_len": len(mvi_fwd),
                "hf2_len": len(hf2_fwd),
            }
        if mvi_bwd:
            corr, shift = self._line_similarity_and_shift(mvi_bwd, hf2_bwd)
            diag["bwd"] = {
                "corr": corr,
                "shift": shift,
                "mvi": self._normalize_line(mvi_bwd),
                "hf2": self._normalize_line(hf2_bwd),
                "mvi_len": len(mvi_bwd),
                "hf2_len": len(hf2_bwd),
            }
        self._line_diagnostic = diag
        self._last_debug["line_diagnostic_row"] = int(row_idx)

    def _mvi_direction_flag(self, direction_mode: str) -> int:
        if direction_mode == "bwd":
            return int(self._vistascan.SCRIPTING_LINESCANDIRECTION_BACKWARD)
        return int(self._vistascan.SCRIPTING_LINESCANDIRECTION_FORWARD)

    def _safe_get_image_data(self, name_channel: str, row_idx: int, direction_mode: str) -> list[float] | None:
        try:
            direction = self._mvi_direction_flag(direction_mode)
            data = self._vistascan.GetImageData(name_channel, int(row_idx), int(direction))
            if not isinstance(data, list):
                return None
            return [_to_float(v) for v in data]
        except Exception as ex:
            self._last_debug["mvi_getimagedata_error"] = str(ex)
            return None

    def _line_similarity_and_shift(self, ref_line: list[float], sig_line: list[float], max_shift: int = 64) -> tuple[float, int]:
        n = min(len(ref_line), len(sig_line))
        if n < 8:
            return (_nan(), 0)

        a = ref_line[:n]
        b = sig_line[:n]

        best_corr = -2.0
        best_shift = 0
        max_shift = max(0, min(max_shift, n // 3))

        for shift in range(-max_shift, max_shift + 1):
            if shift >= 0:
                xa = a[shift:]
                yb = b[: n - shift]
            else:
                xa = a[: n + shift]
                yb = b[-shift:]

            pairs = [(x, y) for x, y in zip(xa, yb) if math.isfinite(x) and math.isfinite(y)]
            if len(pairs) < 8:
                continue
            xs = [p[0] for p in pairs]
            ys = [p[1] for p in pairs]
            mx = sum(xs) / len(xs)
            my = sum(ys) / len(ys)
            num = 0.0
            vx = 0.0
            vy = 0.0
            for x, y in pairs:
                dx = x - mx
                dy = y - my
                num += dx * dy
                vx += dx * dx
                vy += dy * dy
            if vx <= 0.0 or vy <= 0.0:
                continue
            corr = num / math.sqrt(vx * vy)
            if corr > best_corr:
                best_corr = corr
                best_shift = shift
        if best_corr < -1.5:
            return (_nan(), 0)
        return (best_corr, best_shift)

    def _validate_against_mvi_row(self, row_idx: int, source_mode: str, direction_mode: str, hf2_line: list[float]) -> None:
        ref_channel = self._config.mvi_reference_channel
        mvi_line = self._safe_get_image_data(ref_channel, row_idx, direction_mode)
        if not mvi_line:
            return
        corr, shift = self._line_similarity_and_shift(mvi_line, hf2_line)
        item = {
            "row": int(row_idx),
            "source": source_mode,
            "direction": direction_mode,
            "channel": ref_channel,
            "corr": corr,
            "shift": int(shift),
            "mvi_len": len(mvi_line),
            "hf2_len": len(hf2_line),
        }
        self._row_validation.append(item)
        if len(self._row_validation) > 200:
            self._row_validation = self._row_validation[-200:]
        self._last_debug["row_validation_last"] = item
        self._update_validation_report()

    def _update_validation_report(self) -> None:
        by_source: dict[str, list[dict[str, Any]]] = {"row": [], "interactive": []}
        for v in self._row_validation:
            src = str(v.get("source") or "")
            if src in by_source:
                by_source[src].append(v)

        def summarize(items: list[dict[str, Any]]) -> dict[str, Any]:
            corrs = [float(i["corr"]) for i in items if isinstance(i.get("corr"), (int, float)) and math.isfinite(float(i["corr"]))]
            shifts = [abs(int(i["shift"])) for i in items if isinstance(i.get("shift"), (int, float))]
            return {
                "count": len(items),
                "mean_corr": (sum(corrs) / len(corrs)) if corrs else None,
                "mean_abs_shift_px": (sum(shifts) / len(shifts)) if shifts else None,
            }

        self._validation_report = {
            "mode": self._config.validation_mode,
            "row": summarize(by_source["row"]),
            "interactive": summarize(by_source["interactive"]),
        }

    def _interp_hf2_panel_value(self, t: float, panel: int = 0) -> float:
        if not self._hf2_samples:
            return _nan()
        s_t = [float(s["t"]) for s in self._hf2_samples]
        s_y = [float(s["vals"][panel]) for s in self._hf2_samples]
        j = bisect.bisect_left(s_t, t)
        if j <= 0:
            return s_y[0]
        if j >= len(s_t):
            return s_y[-1]
        t_l, t_r = s_t[j - 1], s_t[j]
        y_l, y_r = s_y[j - 1], s_y[j]
        if t_r <= t_l:
            return _nan()
        a = (t - t_l) / (t_r - t_l)
        return y_l + (y_r - y_l) * a

    def _validate_interactive_row(self, row_idx: int, direction_mode: str, resolution: int) -> None:
        events = self._pixel_events.get(row_idx) or []
        if len(events) < 4:
            return
        line = [_nan()] * resolution
        for col, t_evt in events:
            if 0 <= col < resolution:
                line[col] = self._interp_hf2_panel_value(t_evt, panel=0)
        # fill simple gaps
        last = _nan()
        for i in range(resolution):
            if math.isfinite(line[i]):
                last = line[i]
            elif math.isfinite(last):
                line[i] = last
        if direction_mode == "bwd" and self._config.reverse_odd_rows:
            line = list(reversed(line))
        self._validate_against_mvi_row(
            row_idx=row_idx,
            source_mode="interactive",
            direction_mode=direction_mode,
            hf2_line=line,
        )

    def arm(self, payload: dict[str, Any]) -> dict[str, Any]:
        with self._lock:
            self._config.reverse_odd_rows = bool(payload.get("reverse_odd_rows", True))
            hf2_state_url = payload.get("hf2_state_url")
            if isinstance(hf2_state_url, str) and hf2_state_url.strip():
                self._config.hf2_state_url = hf2_state_url.strip()
            hf2_signal = payload.get("hf2_signal")
            if isinstance(hf2_signal, str) and hf2_signal.strip():
                self._config.panel_signals = (hf2_signal.strip(), "", "")
            else:
                self._config.panel_signals = ("a", "", "")
            ref_ch = payload.get("mvi_reference_channel")
            if isinstance(ref_ch, str) and ref_ch.strip():
                self._config.mvi_reference_channel = ref_ch.strip()
            mode = str(payload.get("validation_mode", self._config.validation_mode)).strip().lower()
            if mode in ("row", "interactive", "compare"):
                self._config.validation_mode = mode
            if "crop_fraction_start" in payload:
                self._config.crop_fraction_start = max(0.0, min(0.45, _to_float(payload.get("crop_fraction_start"))))
            if "crop_fraction_end" in payload:
                self._config.crop_fraction_end = max(0.0, min(0.45, _to_float(payload.get("crop_fraction_end"))))
            if "hf2_poll_interval_ms" in payload:
                ms = _to_float(payload.get("hf2_poll_interval_ms"))
                if math.isfinite(ms):
                    self._config.hf2_poll_interval_s = max(0.001, min(1.0, ms / 1000.0))
            if "pixel_sample_interval_ms" in payload:
                ms = _to_float(payload.get("pixel_sample_interval_ms"))
                if math.isfinite(ms):
                    self._config.pixel_sample_interval_s = max(0.0, min(1.0, ms / 1000.0))
            self._state = "armed"
            self._last_error = None
            self._rows = []
            self._hf2_samples = []
            self._hf2_since = None
            self._y_current = 0
            self._last_debug = {}
            self._row_validation = []
            self._validation_report = {}
            self._pixel_events = {}
            self._line_diagnostic = {}
            try:
                self._connect_vistascan()
            except Exception as ex:
                self._last_debug["arm_failed_at"] = "Connect"
                self._last_debug["arm_exception"] = str(ex)
                raise

            try:
                resolution = int(self._vistascan.GetScanParameter_Resolution())
            except Exception as ex:
                self._last_debug["arm_failed_at"] = "GetScanParameter_Resolution"
                self._last_debug["arm_exception"] = str(ex)
                raise

            try:
                speed_lps = self._vistascan.GetScanParameter_Speed()
            except Exception as ex:
                self._last_debug["arm_failed_at"] = "GetScanParameter_Speed"
                self._last_debug["arm_exception"] = str(ex)
                raise

            try:
                directions = self._vistascan.GetScanParameter_LineScanDirections()
            except Exception as ex:
                self._last_debug["arm_failed_at"] = "GetScanParameter_LineScanDirections"
                self._last_debug["arm_exception"] = str(ex)
                raise

            try:
                loop_mode = self._vistascan.GetScanParameter_LoopMode()
            except Exception as ex:
                self._last_debug["arm_failed_at"] = "GetScanParameter_LoopMode"
                self._last_debug["arm_exception"] = str(ex)
                raise

            self._scan_info = {
                "resolution": resolution,
                "speed_lps": speed_lps,
                "directions": directions,
                "loop_mode": loop_mode,
            }
            self._images = self._alloc_fixed_images(resolution)
            if not (self._capture_thread and self._capture_thread.is_alive()):
                self._stop_event = threading.Event()
                self._capture_thread = threading.Thread(target=self._capture_loop, daemon=True)
                self._capture_thread.start()
            return self.state()

    def start(self) -> dict[str, Any]:
        with self._lock:
            if not (self._capture_thread and self._capture_thread.is_alive()):
                self._stop_event = threading.Event()
                self._capture_thread = threading.Thread(target=self._capture_loop, daemon=True)
                self._capture_thread.start()
            self._state = "armed"
            return self.state()

    def stop(self) -> dict[str, Any]:
        with self._lock:
            self._stop_event.set()
        return self.state()

    def _capture_loop(self) -> None:
        try:
            with self._lock:
                vs = self._vistascan
            session_active = False
            t0 = 0.0

            while not self._stop_event.is_set():
                scanning = bool(vs.IsScannerScanning())

                if scanning and not session_active:
                    now = time.perf_counter()
                    session_active = True
                    t0 = now
                    self._hf2_time_origin = t0
                    with self._lock:
                        self._state = "capturing"
                        self._rows = []
                        self._hf2_samples = []
                        self._hf2_since = None
                        self._hf2_stream_origin = None
                        self._y_current = 0
                        self._reset_pixel_mapping_state(int(self._scan_info.get("resolution") or 256))
                        self._last_debug["scan_transition"] = "start"
                    try:
                        self._sync_hf2_stream_origin()
                    except Exception as ex:
                        with self._lock:
                            self._last_debug["hf2_origin_error"] = str(ex)

                if (not scanning) and session_active:
                    session_active = False
                    with self._lock:
                        if self._last_pixel_valid and self._current_segment_active:
                            self._finish_pixel_segment(self._segment_last_t, self._segment_last_pixel)
                            self._current_segment_active = False
                        self._state = "armed"
                        self._last_debug["scan_transition"] = "stop"

                if not scanning:
                    time.sleep(0.05)
                    continue

                now = time.perf_counter()
                elapsed = now - t0
                if elapsed > self._config.max_capture_s:
                    session_active = False
                    with self._lock:
                        if self._last_pixel_valid and self._current_segment_active:
                            self._finish_pixel_segment(self._segment_last_t, self._segment_last_pixel)
                            self._current_segment_active = False
                        self._state = "armed"
                        self._last_debug["scan_transition"] = "max_capture_reached"
                    continue

                try:
                    pixel_index = _to_float(vs.ReadChannel("Pixel index"))
                    with self._lock:
                        self._observe_pixel_index(pixel_index, elapsed)
                        self._last_debug["pixel_index"] = pixel_index
                        self._last_debug["pixel_rows"] = self._current_row + 1
                        self._last_debug["hf2_sample_count"] = len(self._hf2_samples)
                except Exception as ex:
                    with self._lock:
                        self._last_debug["pixel_index_error"] = str(ex)

                if self._config.pixel_sample_interval_s > 0:
                    time.sleep(self._config.pixel_sample_interval_s)
            with self._lock:
                self._state = "stopped" if self._stop_event.is_set() else "armed"
        except Exception as ex:
            with self._lock:
                self._state = "error"
                self._last_error = f"{ex}"
                self._last_debug["traceback"] = traceback.format_exc(limit=3)

    def state(self) -> dict[str, Any]:
        with self._lock:
            return {
                "ok": True,
                "state": self._state,
                "last_error": self._last_error,
                "scan_info": self._scan_info,
                "panel_signals": list(self._config.panel_signals),
                "mvi_reference_channel": self._config.mvi_reference_channel,
                "validation_mode": self._config.validation_mode,
                "crop_fraction_start": self._config.crop_fraction_start,
                "crop_fraction_end": self._config.crop_fraction_end,
                "hf2_state_url": self._config.hf2_state_url,
                "hf2_signal": self._config.panel_signals[0],
                "hf2_source_label": self._hf2_source_label,
                "hf2_poll_interval_ms": self._config.hf2_poll_interval_s * 1000.0,
                "pixel_sample_interval_ms": self._config.pixel_sample_interval_s * 1000.0,
                "reverse_odd_rows": self._config.reverse_odd_rows,
                "rows_captured": len(self._rows),
                "y_current": self._y_current,
                "images": self._images,
                "counts": self._counts,
                "row_validation": self._row_validation[-20:],
                "validation_report": self._validation_report,
                "line_diagnostic": self._line_diagnostic,
                "debug": self._last_debug,
            }

    def shutdown(self) -> None:
        self.stop()
        self._disconnect_vistascan()


BRIDGE = MviImagingBridge()


class RequestHandler(BaseHTTPRequestHandler):
    def log_message(self, format: str, *args: Any) -> None:  # noqa: A003
        # Keep bridge console clean (UI polls /state frequently).
        return

    def _set_headers(self, status: HTTPStatus = HTTPStatus.OK) -> None:
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
        self.send_header("Access-Control-Allow-Headers", "Content-Type")
        self.end_headers()

    def _json(self, payload: dict[str, Any], status: HTTPStatus = HTTPStatus.OK) -> None:
        self._set_headers(status)
        self.wfile.write(json.dumps(_json_safe(payload), allow_nan=False).encode("utf-8"))

    def _read_json(self) -> dict[str, Any]:
        length = int(self.headers.get("Content-Length", "0"))
        if length <= 0:
            return {}
        raw = self.rfile.read(length)
        try:
            return json.loads(raw.decode("utf-8"))
        except Exception:
            return {}

    def do_OPTIONS(self) -> None:  # noqa: N802
        self._set_headers()

    def do_GET(self) -> None:  # noqa: N802
        parsed = urlparse(self.path)
        if parsed.path == "/health":
            self._json(BRIDGE.state())
            return
        if parsed.path == "/state":
            self._json(BRIDGE.state())
            return
        self._json({"ok": False, "error": "not_found"}, HTTPStatus.NOT_FOUND)

    def do_POST(self) -> None:  # noqa: N802
        parsed = urlparse(self.path)
        payload = self._read_json()
        try:
            if parsed.path == "/arm":
                self._json(BRIDGE.arm(payload))
                return
            if parsed.path == "/start":
                self._json(BRIDGE.start())
                return
            if parsed.path == "/stop":
                self._json(BRIDGE.stop())
                return
            if parsed.path == "/shutdown":
                BRIDGE.shutdown()
                self._json({"ok": True})
                return
            self._json({"ok": False, "error": "not_found"}, HTTPStatus.NOT_FOUND)
        except Exception as ex:
            self._json({"ok": False, "error": str(ex)}, HTTPStatus.BAD_REQUEST)


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--host", default="127.0.0.1")
    parser.add_argument("--port", type=int, default=8770)
    args = parser.parse_args()
    server = ThreadingHTTPServer((args.host, args.port), RequestHandler)
    print(f"MVI imaging bridge listening on http://{args.host}:{args.port}")
    print("Use POST /arm, /start, /stop and GET /state")
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\nMVI imaging bridge stopped.")
    finally:
        BRIDGE.shutdown()
        server.server_close()


if __name__ == "__main__":
    main()
