#!/usr/bin/env python3
from __future__ import annotations

import csv
import importlib.util
import json
import math
import os
import time
import urllib.request
from pathlib import Path
from typing import Any


HF2_STATE_URL = "http://127.0.0.1:8766/state"
HF2_TIMEOUT_S = 0.8
HF2_POLL_S = 0.05
EVENT_WAIT_MS = 20
MAX_ROWS = 6
OUT_CSV = Path(__file__).resolve().parent / "line_compare_topography_r1.csv"


def load_vistascan():
    vs_py = Path(os.environ.get("ProgramFiles", r"C:\Program Files")) / "Molecular Vista" / "VistaScan" / "scripting.22" / "VistaScan.py"
    spec = importlib.util.spec_from_file_location("VistaScan", str(vs_py))
    mod = importlib.util.module_from_spec(spec)
    assert spec.loader is not None
    spec.loader.exec_module(mod)
    return mod


def fetch_hf2_state(since: int | None) -> tuple[dict[str, Any], int | None]:
    url = HF2_STATE_URL if since is None else f"{HF2_STATE_URL}?since={since}"
    req = urllib.request.Request(url, headers={"Accept": "application/json"})
    with urllib.request.urlopen(req, timeout=HF2_TIMEOUT_S) as resp:
        payload = json.loads(resp.read().decode("utf-8"))
    seq = payload.get("sample_sequence")
    if isinstance(seq, (int, float)) and math.isfinite(seq):
        since = int(seq)
    return payload, since


def append_hf2_samples(payload: dict[str, Any], elapsed_s: float, out: list[dict[str, float]]) -> None:
    raw_batch = payload.get("raw_batch") or []
    t_batch = payload.get("stream_time_s_batch") or []
    if raw_batch and t_batch and len(raw_batch) == len(t_batch):
        last_t = float(t_batch[-1])
        for raw, t in zip(raw_batch, t_batch):
            if not isinstance(raw, list) or not raw:
                continue
            local_t = elapsed_s - (last_t - float(t))
            r1 = raw[0]
            if r1 is not None:
                out.append({"t": float(local_t), "r1": float(r1)})
        return

    raw = payload.get("raw")
    if isinstance(raw, list) and raw and raw[0] is not None:
        out.append({"t": float(elapsed_s), "r1": float(raw[0])})


def interp_line(samples: list[dict[str, float]], t0: float, t1: float, resolution: int) -> list[float]:
    if t1 <= t0 or len(samples) < 2:
        return [float("nan")] * resolution
    samples = sorted(samples, key=lambda s: s["t"])
    st = [s["t"] for s in samples]
    sy = [s["r1"] for s in samples]
    line: list[float] = []
    j = 0
    for i in range(resolution):
        x = t0 + (t1 - t0) * (i / resolution)
        while j + 1 < len(st) and st[j + 1] < x:
            j += 1
        if j + 1 >= len(st):
            line.append(sy[-1])
            continue
        if st[j + 1] <= st[j]:
            line.append(float("nan"))
            continue
        a = (x - st[j]) / (st[j + 1] - st[j])
        line.append(sy[j] + (sy[j + 1] - sy[j]) * a)
    return line


def safe_image_data(vs, row: int, direction: int) -> list[float]:
    try:
        data = vs.GetImageData("Topography", row, direction)
        return [float(v) for v in data]
    except Exception as ex:
        print(f"GetImageData failed row={row} direction={direction}: {ex}")
        return []


def main() -> None:
    vs = load_vistascan()
    vs.Connect()
    print("Connected to VistaScan")
    print("Waiting for MVI scan. Start scan in VistaScan UI.")

    resolution = int(vs.GetScanParameter_Resolution())
    rows: list[dict[str, float]] = []
    hf2_samples: list[dict[str, float]] = []
    since: int | None = None
    t_scan0: float | None = None
    next_poll = time.perf_counter()

    vs.RegisterForEvent(vs.NAME_EVENT_SCAN_ROWCOMPLETE)
    try:
        while not vs.IsScannerScanning():
            time.sleep(0.05)

        t_scan0 = time.perf_counter()
        print(f"Scan detected. resolution={resolution}")

        while vs.IsScannerScanning() and len(rows) < MAX_ROWS + 1:
            now = time.perf_counter()
            elapsed = now - t_scan0
            if now >= next_poll:
                try:
                    payload, since = fetch_hf2_state(since)
                    append_hf2_samples(payload, elapsed, hf2_samples)
                except Exception as ex:
                    print("HF2 read error:", ex)
                next_poll = now + HF2_POLL_S

            event = vs.WaitForNextEvent(EVENT_WAIT_MS)
            if event and event.get("name") == vs.NAME_EVENT_SCAN_ROWCOMPLETE:
                row = int(event.get("row", -1))
                rows.append({"row": row, "t": time.perf_counter() - t_scan0})
                print(f"RowCompleted row={row} | rows={len(rows)} | hf2_samples={len(hf2_samples)}")
    finally:
        try:
            vs.UnregisterForEvent(vs.NAME_EVENT_SCAN_ROWCOMPLETE)
        except Exception:
            pass

    records: list[dict[str, Any]] = []
    for i in range(1, len(rows)):
        row = int(rows[i]["row"])
        t0 = float(rows[i - 1]["t"])
        t1 = float(rows[i]["t"])
        mid = 0.5 * (t0 + t1)
        topo_fwd = safe_image_data(vs, row, vs.SCRIPTING_LINESCANDIRECTION_FORWARD)
        topo_bwd = safe_image_data(vs, row, vs.SCRIPTING_LINESCANDIRECTION_BACKWARD)
        r1_fwd = interp_line(hf2_samples, t0, mid, resolution)
        r1_bwd = list(reversed(interp_line(hf2_samples, mid, t1, resolution)))

        for x in range(resolution):
            records.append(
                {
                    "row": row,
                    "x": x,
                    "t0": t0,
                    "tmid": mid,
                    "t1": t1,
                    "topography_fwd": topo_fwd[x] if x < len(topo_fwd) else "",
                    "topography_bwd": topo_bwd[x] if x < len(topo_bwd) else "",
                    "r1_fwd": r1_fwd[x],
                    "r1_bwd": r1_bwd[x],
                }
            )

    if records:
        with OUT_CSV.open("w", newline="", encoding="utf-8") as f:
            writer = csv.DictWriter(f, fieldnames=list(records[0].keys()))
            writer.writeheader()
            writer.writerows(records)
        print(f"Wrote {OUT_CSV}")
    else:
        print("No records written.")

    vs.Disconnect()


if __name__ == "__main__":
    main()

