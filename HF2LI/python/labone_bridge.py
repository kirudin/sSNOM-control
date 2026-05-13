#!/usr/bin/env python3
"""Minimal LabOne bridge for the HF2LI companion UI.

The bridge keeps LabOne on the Python side and exposes the latest demod
samples over localhost HTTP so the browser UI can stay read-only.
"""

from __future__ import annotations

import argparse
import json
import math
import re
import threading
import time
from http import HTTPStatus
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from typing import Any

try:
    from zhinst.toolkit import Session  # type: ignore
except Exception as import_error:  # pragma: no cover - runtime dependency check
    Session = None  # type: ignore[assignment]
    ZHINST_IMPORT_ERROR = str(import_error)
else:
    ZHINST_IMPORT_ERROR = None


DEFAULT_SOURCES = [
    {"kind": "demod", "index": 0, "field": "r", "label": "Demod 1 R", "enabled": False},
    {"kind": "demod", "index": 1, "field": "r", "label": "Demod 2 R", "enabled": False},
    {"kind": "demod", "index": 2, "field": "r", "label": "Demod 3 R", "enabled": False},
    {"kind": "demod", "index": 3, "field": "r", "label": "Demod 4 R", "enabled": False},
    {"kind": "demod", "index": 4, "field": "r", "label": "Demod 5 R", "enabled": False},
    {"kind": "demod", "index": 5, "field": "r", "label": "Demod 6 R", "enabled": False},
    {"kind": "demod", "index": 0, "field": "x", "label": "Demod 1 X", "enabled": False},
    {"kind": "demod", "index": 0, "field": "y", "label": "Demod 1 Y", "enabled": False},
]

PHASE_UNIT = "deg"

FIELD_ALIASES = {
    "x": "x",
    "y": "y",
    "r": "r",
    "abs": "r",
    "amplitude": "r",
    "phase": "phase",
    "phi": "phase",
    "frequency": "frequency",
    "freq": "frequency",
    "auxin0": "auxin0",
    "aux0": "auxin0",
    "aux_in_0": "auxin0",
    "auxin1": "auxin1",
    "aux1": "auxin1",
    "aux_in_1": "auxin1",
}

ALLOWED_DEMOD_FIELDS = set(FIELD_ALIASES.values())
POLL_RECORDING_TIME_MIN_S = 0.005
POLL_RECORDING_TIME_MAX_S = 0.200
POLL_RECORDING_TIME_DEFAULT_S = 0.020
POLL_TIMEOUT_MIN_S = 0.020
POLL_TIMEOUT_MAX_S = 1.000
POLL_TIMEOUT_DEFAULT_S = 0.150


def _nan() -> float:
    return float("nan")


def _last_number(value: Any) -> float:
    if value is None:
        return _nan()
    if isinstance(value, (int, float)):
        return float(value)
    try:
        if len(value) == 0:
            return _nan()
        return float(value[-1])
    except Exception:
        try:
            return float(value)
        except Exception:
            return _nan()


def _last_integer(value: Any) -> int | None:
    if value is None:
        return None
    try:
        if isinstance(value, (str, bytes, bytearray)):
            return int(value)
        if isinstance(value, (list, tuple)):
            if len(value) == 0:
                return None
            return int(value[-1])
        if hasattr(value, "__len__") and hasattr(value, "__getitem__"):
            if len(value) == 0:  # type: ignore[arg-type]
                return None
            return int(value[-1])  # type: ignore[index]
        return int(value)
    except Exception:
        try:
            return int(float(value))
        except Exception:
            return None


def _clamp_float(value: Any, low: float, high: float, fallback: float) -> float:
    try:
        numeric = float(value)
    except Exception:
        numeric = fallback
    if not math.isfinite(numeric):
        numeric = fallback
    return max(low, min(high, numeric))


def _json_safe(value: Any) -> Any:
    if isinstance(value, float):
        return value if math.isfinite(value) else None
    if isinstance(value, dict):
        return {str(key): _json_safe(val) for key, val in value.items()}
    if isinstance(value, list):
        return [_json_safe(item) for item in value]
    if isinstance(value, tuple):
        return [_json_safe(item) for item in value]
    return value


def _to_float_list(value: Any) -> list[float]:
    if value is None:
        return []
    if isinstance(value, (int, float)):
        return [float(value)]
    if isinstance(value, (str, bytes, bytearray)):
        return []
    try:
        size = len(value)  # type: ignore[arg-type]
    except Exception:
        try:
            return [float(value)]
        except Exception:
            return []

    output: list[float] = []
    for idx in range(size):
        try:
            output.append(float(value[idx]))  # type: ignore[index]
        except Exception:
            output.append(_nan())
    return output


def _to_int_list(value: Any) -> list[int]:
    if value is None:
        return []
    if isinstance(value, bool):
        return []
    if isinstance(value, int):
        return [int(value)]
    if isinstance(value, float):
        return [int(value)]
    if isinstance(value, (str, bytes, bytearray)):
        try:
            return [int(value)]
        except Exception:
            return []

    try:
        size = len(value)  # type: ignore[arg-type]
    except Exception:
        try:
            return [int(value)]
        except Exception:
            return []

    output: list[int] = []
    for idx in range(size):
        try:
            output.append(int(value[idx]))  # type: ignore[index]
        except Exception:
            continue
    return output


def _typical_tick_step(ticks: list[int]) -> int | None:
    if len(ticks) < 2:
        return None
    deltas = sorted(
        ticks[idx] - ticks[idx - 1]
        for idx in range(1, len(ticks))
        if ticks[idx] > ticks[idx - 1]
    )
    if not deltas:
        return None
    return deltas[len(deltas) // 2]


class LabOneBridge:
    def __init__(self) -> None:
        self._lock = threading.RLock()
        self._session = None
        self._device = None
        self._device_id: str | None = None
        self._connected = False
        self._last_error: str | None = None
        self._last_latency_ms: float | None = None
        self._sources = list(DEFAULT_SOURCES)
        self._available_demods = 0
        self._clockbase_hz: float | None = None
        self._device_tick_origin: int | None = None
        self._poll_recording_time_s = POLL_RECORDING_TIME_DEFAULT_S
        self._poll_timeout_s = POLL_TIMEOUT_DEFAULT_S
        self._last_source_values = [_nan()] * 8
        self._subscribed_demods: set[int] = set()

    @property
    def connected(self) -> bool:
        return self._connected

    def status(self) -> dict[str, Any]:
        with self._lock:
            demod_rates = self._read_demod_rates_sps()
            mapped_indices = {
                int(source.get("index", -1))
                for source in self._sources
                if isinstance(source, dict)
                and bool(source.get("enabled"))
            }
            mapped_rates = [
                demod_rates[idx]
                for idx in sorted(mapped_indices)
                if 0 <= idx < len(demod_rates) and demod_rates[idx] is not None
            ]
            return {
                "ok": Session is not None,
                "connected": self._connected,
                "device_id": self._device_id,
                "available_demods": self._available_demods,
                "sources": self._sources,
                "supported_fields": sorted(ALLOWED_DEMOD_FIELDS),
                "phase_unit": PHASE_UNIT,
                "clockbase_hz": self._clockbase_hz,
                "demod_rates_sps": demod_rates,
                "mapped_max_rate_sps": max(mapped_rates) if mapped_rates else None,
                "stream_config": {
                    "recording_time_ms": int(round(self._poll_recording_time_s * 1000)),
                    "timeout_ms": int(round(self._poll_timeout_s * 1000)),
                },
                "last_error": self._last_error,
                "last_latency_ms": self._last_latency_ms,
                "import_error": ZHINST_IMPORT_ERROR,
            }

    def _read_demod_rates_sps(self) -> list[float | None]:
        if not self._connected or self._device is None or self._available_demods <= 0:
            return []
        rates: list[float | None] = []
        for demod_index in range(self._available_demods):
            rate_value: float | None = None
            try:
                raw = self._device.demods[demod_index].rate()
                if isinstance(raw, (list, tuple)):
                    raw = raw[-1] if raw else None
                if raw is not None:
                    candidate = float(raw)
                    if math.isfinite(candidate) and candidate > 0:
                        rate_value = candidate
            except Exception:
                rate_value = None
            rates.append(rate_value)
        return rates

    def _normalize_field(self, field: Any) -> str:
        raw = str(field or "").strip().lower()
        normalized = FIELD_ALIASES.get(raw)
        if normalized is None:
            raise ValueError(f"unsupported field '{field}'")
        return normalized

    def _extract_sample_value(self, sample: Any, field: str) -> float:
        values = self._extract_sample_series(sample, field)
        if not values:
            return _nan()
        return values[-1]

    def _extract_sample_series(self, sample: Any, field: str) -> list[float]:
        if not sample:
            return []

        if field == "r":
            xs = _to_float_list(sample.get("x"))
            ys = _to_float_list(sample.get("y"))
            n = min(len(xs), len(ys))
            if n <= 0:
                return []
            out: list[float] = []
            for idx in range(n):
                x = xs[idx]
                y = ys[idx]
                out.append(math.hypot(x, y) if math.isfinite(x) and math.isfinite(y) else _nan())
            return out

        if field == "phase":
            xs = _to_float_list(sample.get("x"))
            ys = _to_float_list(sample.get("y"))
            n = min(len(xs), len(ys))
            if n > 0:
                out: list[float] = []
                for idx in range(n):
                    x = xs[idx]
                    y = ys[idx]
                    out.append(math.degrees(math.atan2(y, x)) if math.isfinite(x) and math.isfinite(y) else _nan())
                return out

            phase_raw_list = _to_float_list(sample.get("phase"))
            out: list[float] = []
            for phase_raw in phase_raw_list:
                if not math.isfinite(phase_raw):
                    out.append(_nan())
                    continue
                phase_deg = (
                    math.degrees(phase_raw)
                    if abs(phase_raw) <= (2 * math.pi + 0.5)
                    else phase_raw
                )
                out.append((phase_deg + 180.0) % 360.0 - 180.0)
            return out

        if field == "auxin0":
            return _to_float_list(sample.get("auxin0"))
        if field == "auxin1":
            return _to_float_list(sample.get("auxin1"))
        return _to_float_list(sample.get(field))

    def _align_series_to_ticks(
        self,
        series: list[float],
        ticks: list[int],
        reference_ticks: list[int],
    ) -> list[float]:
        if not reference_ticks:
            return []
        if not series or not ticks:
            return [_nan()] * len(reference_ticks)
        n = min(len(series), len(ticks))
        if n <= 0:
            return [_nan()] * len(reference_ticks)
        if n == len(reference_ticks) and ticks[:n] == reference_ticks:
            return series[:n]

        by_tick: dict[int, float] = {}
        for idx in range(n):
            by_tick[ticks[idx]] = series[idx]
        exact = [by_tick.get(ref_tick, _nan()) for ref_tick in reference_ticks]
        exact_count = sum(1 for value in exact if math.isfinite(value))
        if exact_count >= max(1, int(len(reference_ticks) * 0.8)):
            return exact

        # Different HF2 demods do not always return identical timestamp grids
        # in one poll window. Use nearest samples within a conservative tick
        # tolerance so multi-demod channel maps do not collapse into NaNs.
        source_ticks = ticks[:n]
        source_series = series[:n]
        ref_step = _typical_tick_step(reference_ticks)
        source_step = _typical_tick_step(source_ticks)
        step_candidates = [step for step in (ref_step, source_step) if step and step > 0]
        tolerance = max(step_candidates) if step_candidates else None

        aligned: list[float] = []
        source_idx = 0
        for ref_tick in reference_ticks:
            while (
                source_idx < n - 1
                and abs(source_ticks[source_idx + 1] - ref_tick)
                <= abs(source_ticks[source_idx] - ref_tick)
            ):
                source_idx += 1
            distance = abs(source_ticks[source_idx] - ref_tick)
            if tolerance is None or distance <= tolerance:
                aligned.append(source_series[source_idx])
            else:
                aligned.append(_nan())
        return aligned

    def _sync_subscriptions_locked(self) -> None:
        if not self._connected or self._device is None:
            self._subscribed_demods = set()
            return

        wanted = {
            int(source.get("index", -1))
            for source in self._sources[:8]
            if isinstance(source, dict)
            and bool(source.get("enabled"))
            and 0 <= int(source.get("index", -1)) < self._available_demods
        }

        for demod_index in sorted(self._subscribed_demods - wanted):
            try:
                self._device.demods[demod_index].sample.unsubscribe()
            except Exception:
                pass
            self._subscribed_demods.discard(demod_index)

        for demod_index in sorted(wanted - self._subscribed_demods):
            try:
                self._device.demods[demod_index].sample.subscribe()
                self._subscribed_demods.add(demod_index)
            except Exception as exc:
                self._last_error = str(exc)

    def connect(self, device_id: str) -> dict[str, Any]:
        if Session is None:
            raise RuntimeError(ZHINST_IMPORT_ERROR or "zhinst.toolkit is not available")

        with self._lock:
            self.disconnect()
            normalized_id = device_id.strip().upper()
            if normalized_id == "DEVXXXX" or not re.fullmatch(r"DEV\d+", normalized_id):
                raise ValueError("Invalid device serial. Use the exact serial, e.g. DEV1234.")
            self._device_id = normalized_id
            # Allow LabOne client/server minor version mismatch so the bridge can
            # still connect while keeping HF2 read-only monitoring alive.
            self._session = Session("localhost", hf2=True, allow_version_mismatch=True)
            self._device = self._session.connect_device(self._device_id)
            self._clockbase_hz = None
            self._device_tick_origin = None
            try:
                clockbase = float(self._device.clockbase())
                if clockbase > 0:
                    self._clockbase_hz = clockbase
            except Exception:
                self._clockbase_hz = None

            self._available_demods = min(len(self._device.demods), 8)
            self._last_source_values = [_nan()] * 8
            self._connected = True
            self._subscribed_demods = set()
            self._sync_subscriptions_locked()
            self._last_error = None
            self._last_latency_ms = None
            return self.status()

    def set_sources(self, sources: list[dict[str, Any]]) -> dict[str, Any]:
        with self._lock:
            if not isinstance(sources, list) or len(sources) != 8:
                raise ValueError("sources must be a list of 8 source objects")

            normalized: list[dict[str, Any]] = []
            for idx, source in enumerate(sources):
                if not isinstance(source, dict):
                    raise ValueError(f"sources[{idx}] must be an object")
                kind = str(source.get("kind") or "").strip().lower()
                if kind != "demod":
                    raise ValueError(f"sources[{idx}].kind must be 'demod'")
                demod_index = int(source.get("index"))
                field = self._normalize_field(source.get("field"))
                if demod_index < 0:
                    raise ValueError(f"sources[{idx}].index must be >= 0")
                if field not in ALLOWED_DEMOD_FIELDS:
                    raise ValueError(
                        f"sources[{idx}].field must be one of {sorted(ALLOWED_DEMOD_FIELDS)}"
                    )
                enabled = bool(source.get("enabled"))
                label = str(source.get("label") or f"Demod {demod_index + 1} {field}")
                normalized.append(
                    {
                        "kind": "demod",
                        "index": demod_index,
                        "field": field,
                        "label": label,
                        "enabled": enabled,
                    }
                )

            self._sources = normalized
            self._last_source_values = [_nan()] * 8
            self._sync_subscriptions_locked()
            return self.status()

    def set_stream_config(
        self,
        recording_time_ms: Any | None = None,
        timeout_ms: Any | None = None,
    ) -> dict[str, Any]:
        with self._lock:
            if recording_time_ms is not None:
                next_recording_s = _clamp_float(
                    float(recording_time_ms) / 1000.0,
                    POLL_RECORDING_TIME_MIN_S,
                    POLL_RECORDING_TIME_MAX_S,
                    POLL_RECORDING_TIME_DEFAULT_S,
                )
                self._poll_recording_time_s = next_recording_s

            if timeout_ms is not None:
                next_timeout_s = _clamp_float(
                    float(timeout_ms) / 1000.0,
                    POLL_TIMEOUT_MIN_S,
                    POLL_TIMEOUT_MAX_S,
                    POLL_TIMEOUT_DEFAULT_S,
                )
                self._poll_timeout_s = next_timeout_s

            # Keep timeout safely above recording window.
            self._poll_timeout_s = max(
                self._poll_timeout_s,
                min(POLL_TIMEOUT_MAX_S, self._poll_recording_time_s + 0.03),
            )

            return self.status()

    def disconnect(self) -> None:
        with self._lock:
            if self._device is not None:
                try:
                    for demod_index in sorted(self._subscribed_demods):
                        try:
                            self._device.demods[demod_index].sample.unsubscribe()
                        except Exception:
                            pass
                except Exception:
                    pass
            self._session = None
            self._device = None
            self._available_demods = 0
            self._connected = False
            self._clockbase_hz = None
            self._device_tick_origin = None
            self._last_source_values = [_nan()] * 8
            self._subscribed_demods = set()

    def poll(self) -> dict[str, Any]:
        with self._lock:
            if not self._connected or self._session is None or self._device is None:
                raise RuntimeError("Not connected")

            started = time.perf_counter()
            try:
                # Recording window is user-configurable from the Web UI.
                poll_result = self._session.poll(
                    recording_time=self._poll_recording_time_s,
                    timeout=self._poll_timeout_s,
                )
            except Exception as exc:
                self._last_error = str(exc)
                raise

            sample_cache: dict[int, Any] = {}

            def get_demod_sample(demod_index: int) -> Any:
                if demod_index in sample_cache:
                    return sample_cache[demod_index]
                if demod_index < 0 or demod_index >= self._available_demods:
                    sample_cache[demod_index] = None
                    return None
                try:
                    sample = poll_result[self._device.demods[demod_index].sample]
                except Exception:
                    sample = None
                sample_cache[demod_index] = sample
                return sample

            reference_ticks: list[int] = []
            for source in self._sources[:8]:
                if not bool(source.get("enabled")):
                    continue
                demod_index = int(source.get("index", -1))
                sample = get_demod_sample(demod_index)
                if not sample:
                    continue
                ticks = _to_int_list(sample.get("timestamp"))
                if len(ticks) > len(reference_ticks):
                    reference_ticks = ticks

            raw = [_nan()] * 8
            raw_batch: list[list[float]] = []
            sample_tick: int | None = None
            device_time_s = None
            stream_time_s = None
            stream_time_s_batch: list[float] = []
            channel_sample_counts = [0] * 8
            channel_hold_counts = [0] * 8
            channel_nan_counts = [0] * 8

            if reference_ticks:
                sample_tick = reference_ticks[-1]
                if self._clockbase_hz and self._clockbase_hz > 0:
                    if self._device_tick_origin is None:
                        self._device_tick_origin = reference_ticks[0]
                    stream_time_s_batch = [
                        (tick - self._device_tick_origin) / self._clockbase_hz
                        for tick in reference_ticks
                    ]
                    stream_time_s = stream_time_s_batch[-1]
                    device_time_s = sample_tick / self._clockbase_hz

                aligned_channels: list[list[float]] = []
                for source_index in range(8):
                    source = self._sources[source_index] if source_index < len(self._sources) else {}
                    if not bool(source.get("enabled")):
                        aligned_channels.append([_nan()] * len(reference_ticks))
                        continue
                    demod_index = int(source.get("index", -1))
                    field = self._normalize_field(source.get("field") or "r")
                    sample = get_demod_sample(demod_index)
                    if not sample:
                        aligned_channels.append([_nan()] * len(reference_ticks))
                        continue
                    ticks = _to_int_list(sample.get("timestamp"))
                    series = self._extract_sample_series(sample, field)
                    channel_sample_counts[source_index] = min(len(ticks), len(series))
                    aligned = self._align_series_to_ticks(series, ticks, reference_ticks)
                    if not aligned:
                        aligned = [_nan()] * len(reference_ticks)
                    filled: list[float] = []
                    last_value = self._last_source_values[source_index]
                    for value in aligned:
                        if math.isfinite(value):
                            last_value = value
                            filled.append(value)
                        elif math.isfinite(last_value):
                            channel_hold_counts[source_index] += 1
                            filled.append(last_value)
                        else:
                            channel_nan_counts[source_index] += 1
                            filled.append(_nan())
                    self._last_source_values[source_index] = last_value
                    aligned = filled
                    aligned_channels.append(aligned)

                batch_len = len(reference_ticks)
                for row_idx in range(batch_len):
                    row = [
                        aligned_channels[ch][row_idx]
                        if row_idx < len(aligned_channels[ch])
                        else _nan()
                        for ch in range(8)
                    ]
                    raw_batch.append(row)

                if raw_batch:
                    raw = raw_batch[-1]

            latency_ms = (time.perf_counter() - started) * 1000.0
            self._last_latency_ms = latency_ms
            self._last_error = None
            return {
                "ok": True,
                "connected": True,
                "device_id": self._device_id,
                "available_demods": self._available_demods,
                "sources": self._sources,
                "phase_unit": PHASE_UNIT,
                "raw": raw,
                "raw_batch": raw_batch,
                "latency_ms": latency_ms,
                "timestamp": time.time(),
                "device_tick": sample_tick,
                "device_tick_batch": reference_ticks,
                "device_time_s": device_time_s,
                "stream_time_s": stream_time_s,
                "stream_time_s_batch": stream_time_s_batch,
                "clockbase_hz": self._clockbase_hz,
                "samples_in_batch": len(raw_batch),
                "batch_quality": {
                    "reference_samples": len(reference_ticks),
                    "channel_samples": channel_sample_counts,
                    "held_points": channel_hold_counts,
                    "nan_points": channel_nan_counts,
                },
                "last_error": None,
            }


BRIDGE = LabOneBridge()


class RequestHandler(BaseHTTPRequestHandler):
    server_version = "HF2LIBridge/0.1"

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

    def do_OPTIONS(self) -> None:  # noqa: N802
        self._set_headers()

    def do_GET(self) -> None:  # noqa: N802
        path = self.path.split("?", 1)[0]
        if path == "/health":
            self._json(BRIDGE.status())
            return
        if path == "/state":
            try:
                payload = BRIDGE.poll()
                self._json(payload)
            except Exception as exc:
                self._json(
                    {
                        "ok": False,
                        "connected": False,
                        "last_error": str(exc),
                        "raw": [_nan()] * 8,
                        "raw_batch": [],
                        "stream_time_s_batch": [],
                        "samples_in_batch": 0,
                    },
                    status=HTTPStatus.SERVICE_UNAVAILABLE,
                )
            return
        self._json({"ok": False, "error": "not_found"}, status=HTTPStatus.NOT_FOUND)

    def do_POST(self) -> None:  # noqa: N802
        path = self.path.split("?", 1)[0]
        payload = self._read_json()
        try:
            if path == "/connect":
                device_id = str(payload.get("device_id") or "").strip()
                if not device_id:
                    raise ValueError("device_id is required")
                result = BRIDGE.connect(device_id)
                self._json(result)
                return
            if path == "/disconnect":
                BRIDGE.disconnect()
                self._json(BRIDGE.status())
                return
            if path == "/sources":
                sources = payload.get("sources")
                result = BRIDGE.set_sources(sources)
                self._json(result)
                return
            if path == "/stream_config":
                result = BRIDGE.set_stream_config(
                    recording_time_ms=payload.get("recording_time_ms"),
                    timeout_ms=payload.get("timeout_ms"),
                )
                self._json(result)
                return
            self._json({"ok": False, "error": "not_found"}, status=HTTPStatus.NOT_FOUND)
        except Exception as exc:
            self._json({"ok": False, "error": str(exc)}, status=HTTPStatus.BAD_REQUEST)

    def _read_json(self) -> dict[str, Any]:
        length = int(self.headers.get("Content-Length", "0") or "0")
        if length <= 0:
            return {}
        body = self.rfile.read(length)
        if not body:
            return {}
        try:
            return json.loads(body.decode("utf-8"))
        except Exception:
            return {}

    def log_message(self, format: str, *args: Any) -> None:  # noqa: A003
        return


def main() -> None:
    parser = argparse.ArgumentParser(description="HF2LI LabOne bridge")
    parser.add_argument("--host", default="127.0.0.1")
    parser.add_argument("--port", type=int, default=8766)
    args = parser.parse_args()

    server = ThreadingHTTPServer((args.host, args.port), RequestHandler)
    print(f"HF2LI bridge listening on http://{args.host}:{args.port}")
    print("Use POST /connect with {\"device_id\":\"DEVXXXX\"}, then GET /state.")
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\nHF2LI bridge stopped by user.")
    finally:
        server.server_close()


if __name__ == "__main__":
    main()
