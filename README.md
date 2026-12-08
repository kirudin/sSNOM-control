# sSNOM Control

Integrated control software workspace for s-SNOM hardware modules.

## Modules

- `delaystage/`: Limotion delay stage controller with Python serial bridge and browser UI.
- `HF2LI/`: Zurich Instruments HF2LI companion UI with LabOne Python bridge, channel mapping, reconstruction formulas, dual-axis plotting, export, FT preview, and trace styling.
- `MVI/`: VistaScan/MVI scripting testbed for future imaging integration.

## Current Status

- Delay stage module: v2.1.0 delaylim (2026-12-08), with VistaScan-linked Spectrum and Map / Plan acquisition.
- HF2LI module: v0.3 prototype for LabOne readout and signal reconstruction.
- VistaScan/MVI integration: measurement integration in `delaystage/`; scripting experiments in `MVI/`.

## Notes

Local backup folders, virtual environments, generated logs, and raw measurement files are intentionally excluded from Git.
