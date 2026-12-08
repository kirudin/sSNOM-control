# Delaylim Release History

## Unreleased

- Remove the conservative XY move-envelope check against the rotated scan image.
  Targets must still be inside the image. Scan-id/angle checks, scan-idle interlock,
  configured hardware limits, settled arrival and post-acquisition drift checks
  remain in place. Intermediate travel is not guaranteed to stay inside the image.
- Shift-drag snaps Line creation/endpoint edits to horizontal or vertical scan-image
  axes, and Grid creation/corner edits to a physical square in micrometers.
  Releasing Shift restores free sizing; grid point counts and scanner angle remain
  unchanged. Square sizing clips both dimensions together at image boundaries.

## v2.1.0 - 2026-12-08

### Added

- Map / Plan alongside Spectrum, sharing connection, readout and curve comparison.
- Latest saved VistaScan image/channel loading, calibrated integer raster scaling,
  physical scan ranges and angle-aware image/scanner coordinate conversion.
- Mouse-edited point, line and serpentine-grid plans with Undo, physical dimensions
  and point spacing. Matching physical scan frames retain the existing plan.
- Sequential acquisition: move to each planned XY point, confirm arrival, acquire
  its spectrum, save it, then proceed to the next point.
- Separate directory for each Plan, point spectrum TXT files and atomic `plan.json`
  updates recording geometry, target/readback coordinates and actual sample counts.
- Show tip refreshes position without movement; Open data folder opens the MVI
  save directory in both measurement tabs, not the Plan spectrum subfolder.
- Estimated maximum Curve points from A-B motion time and measured capture-cycle
  timing. Requested points remain editable; estimates do not force input changes.

### Safety And Reliability

- Reject acquisition while VistaScan scans or its status is unknown. Exclusive
  command admission prevents overlapping control/acquisition commands.
- Keep scan identity, coordinate conversion, stage status and XY arrival checks.
  Initial entry from outside the saved image is allowed only to the first planned
  point. All targets remain inside the image; subsequent moves retain path checks.
  Configured hardware travel limits remain enforced.
- XY command responses have a separate 10-second deadline. A timeout is not a
  confirmed stop and never causes an automatic move retry.
- Ready to map explicitly verifies stable XY readback before clearing an uncertain
  motion latch. It never starts or resumes acquisition automatically.
- A completed sweep with fewer samples than requested is saved with a warning and
  does not stop the Plan. Stop, readout errors, failed saves and uncertain movement
  still stop subsequent points. No interpolation or duplicate samples are added.
- Remove routine confirmation dialogs; report failures inline. Clear supports Undo.

### Performance And UI

- Group channel curves by acquisition set and apply comparison offsets per set.
- Avoid identical MAP progress redraws and sampling-estimate UI updates.
- Count planned positions without allocating coordinate arrays; reuse the overlay
  canvas buffer until its dimensions change.
- Keep acquisition polling, settling times and safety checks unchanged during the
  UI optimization pass. The agent did not start live hardware tests or restart
  the instrument server.

### Validation And Upgrade

- Regression suite: 52 Python tests, 7 geometry tests and two mocked browser suites.
- User reported successful instrument operation before the optimization checkpoint;
  automated verification uses mock devices, not a hardware safety certification.
- Pre-optimization backup includes the dirty working directory, Git history and
  verified file hashes; details are in `docs/SPATIAL_PLAN.md`.
- Stop scanning/acquisition before restarting the API; refresh the browser afterward.
  Existing data is not migrated. Reloading the page loses unsaved in-memory plans.
- Stop cannot be assumed to interrupt an already-issued native XY command. No
  automatic return, retraction, pause/resume or hardware emergency stop is added.

## v2.0 - 2026-06-04

- Previous UI/README version baseline before the spatial-acquisition release.
