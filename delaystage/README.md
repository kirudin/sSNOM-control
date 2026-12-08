# Delay Stage Control

Delay Stage Control is a web-based UI plus Python RS232 API for a Limotion delay stage controller.

## Project Structure

- `webui/`: browser UI
- `python/`: Limotion RS232 API server
- `docs/USER_MANUAL.md`: user manual
- `run_delaylim.bat`: one-click launcher

## Quick Start

1. Run `run_delaylim.bat`.
2. The Python API server starts first.
3. When the browser opens, click `Connect`.

## Current Version

- App version: `v2.1.0 delaylim`
- Latest update: `2026.12.08`
- Release history: [CHANGELOG.md](CHANGELOG.md)

## Main Features

- Connection and disconnect control
- Homing
- Motion control for A target, B target, velocity, and accel/decel time
- Step move
- Go to T0
- Parameter monitor
- Time zero and unit conversion
- Stage schematic
- Time-zero preset storage by pump/probe wavelength
- Stage schematic right-click move-to-position menu
- Messages, alarms, and limit LEDs
- Bright / Dark theme toggle
- Spectrum and Map / Plan tabs with shared readout and acquisition controls
- Latest saved MVI image/channel loading with calibrated scan-angle coordinates
- Drag-to-edit point, line and serpentine-grid plans; sequential XY/spectrum acquisition
- Per-Plan directory containing point spectrum TXT files and `plan.json`
- Show tip read-only position refresh and MVI data-directory shortcut
- Measured sampling-capacity estimate without changing user-entered curve points
- Scan/motion interlocks and explicit read-only recovery via Ready to map

## Development Notes

- Hardware values are handled by the Python API.
- Screen rendering is handled by the web UI.
- `apply` sends motion parameters to the controller.
- `Go to A/B`, `Step`, `Go to T0`, and `Homing` are locked while motion is in progress.

## Manual

See [docs/USER_MANUAL.md](docs/USER_MANUAL.md).

For spatial acquisition, safety behavior and tests, see
[docs/SPATIAL_PLAN.md](docs/SPATIAL_PLAN.md). Stop scanning and measurement before
restarting the API to apply backend updates. A browser refresh alone does not
reload Python code. Browser closure does not stop a server-owned Plan.
