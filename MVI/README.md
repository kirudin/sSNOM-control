# MVI / VistaScan Integration

VistaScan scripting testbed for future MVI imaging integration.

## First Goal

Verify that the installed VistaScan scripting wrapper can connect to the running VistaScan application.

## Current Notebook

- `notebooks/check_vistascan_connection.ipynb`: safe read-only connection check.
- `notebooks/04_auto_capture_mvi_hf2li.ipynb`: row-event capture and mapping test.

## MVI Imaging MVP (Web UI)

- Bridge: `python/mvi_imaging_bridge.py`
- UI: `webui/index.html`
- Run: `run_mvi_imaging.bat`

### MVP behavior

- `X` pixel count uses `GetScanParameter_Resolution()`.
- `Y` grows from actual `RowCompleted` events (event-based strategy).
- Three image panels are updated line-by-line from selected HF2LI signals.

## Notes

- Start VistaScan before running the notebook.
- The current installed scripting folder is expected at:

```text
C:\Program Files\Molecular Vista\VistaScan\scripting.22
```

- The first integration target is a Python bridge that exposes VistaScan scan state, scanner position, events, and image/channel data to the web UI.
