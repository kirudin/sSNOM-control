# HF2LI Companion

HF2LI -> Python bridge -> Web UI (read-only companion mode).

## What it does

- Keeps LabOne/HF2LI as the main control app.
- Python bridge reads subscribed HF2LI demod sample data.
- Web UI displays:
  - reconstructed traces (formula slots)
  - raw channel traces (8 channels)
  - numeric monitor

## Run order

1. Start LabOne and connect HF2LI.
2. Double-click:

```text
HF2LI/run_hf2li.bat
```

This starts the Python bridge and opens the browser UI.

Manual bridge start:

```bash
python HF2LI/python/labone_bridge.py
```

Manual UI open:

```text
HF2LI/webui/index.html
```

3. In Connection panel, set the device serial such as `DEV388`, then click `Connect`.

## Notes

- Bridge default URL: `http://127.0.0.1:8766`
- Web UI polls bridge state at 80 ms.
- LabOne should stay open while monitoring HF2LI signals.
