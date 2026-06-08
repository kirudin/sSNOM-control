#!/usr/bin/env python3
from __future__ import annotations

import importlib.util
import math
import os
import time
from pathlib import Path


TEST_CHANNEL = "User 1"
SLEEP_S = 0.05
MAX_S = 20.0


def load_vistascan():
    vs_py = Path(os.environ.get("ProgramFiles", r"C:\Program Files")) / "Molecular Vista" / "VistaScan" / "scripting.22" / "VistaScan.py"
    spec = importlib.util.spec_from_file_location("VistaScan", str(vs_py))
    mod = importlib.util.module_from_spec(spec)
    assert spec.loader is not None
    spec.loader.exec_module(mod)
    return mod


def main() -> None:
    vs = load_vistascan()
    vs.Connect()
    print("Connected to VistaScan")
    print(f"Writing synthetic signal to channel: {TEST_CHANNEL!r}")
    print("If VistaScan has a writable user/external channel, change TEST_CHANNEL in this file.")

    start = time.perf_counter()
    count = 0
    last_row = -1
    vs.RegisterForEvent(vs.NAME_EVENT_SCAN_ROWCOMPLETE)
    try:
        while time.perf_counter() - start < MAX_S:
            t = time.perf_counter() - start
            value = 0.5 + 0.5 * math.sin(2.0 * math.pi * 0.5 * t)

            try:
                vs.WriteChannel(TEST_CHANNEL, value)
                readback = vs.ReadChannel(TEST_CHANNEL)
                print(f"write {count:04d}: value={value:.6f} readback={readback:.6f}")
            except Exception as ex:
                print(f"Write/read failed for {TEST_CHANNEL!r}: {ex}")
                break

            event = vs.WaitForNextEvent(1)
            if event and event.get("name") == vs.NAME_EVENT_SCAN_ROWCOMPLETE:
                row = int(event.get("row", -1))
                last_row = row
                print(f"RowCompleted row={row}")
                for direction_name, direction in [
                    ("FWD", vs.SCRIPTING_LINESCANDIRECTION_FORWARD),
                    ("BWD", vs.SCRIPTING_LINESCANDIRECTION_BACKWARD),
                ]:
                    try:
                        data = vs.GetImageData(TEST_CHANNEL, row, direction)
                        print(f"  GetImageData {direction_name}: len={len(data)} first={data[:5]}")
                    except Exception as ex:
                        print(f"  GetImageData {direction_name} failed: {ex}")

            count += 1
            time.sleep(SLEEP_S)
    finally:
        try:
            vs.UnregisterForEvent(vs.NAME_EVENT_SCAN_ROWCOMPLETE)
        except Exception:
            pass
        vs.Disconnect()
        print(f"Done. last_row={last_row}")


if __name__ == "__main__":
    main()
