# Spatial Planning And Acquisition

Release: `v2.1.0 delaylim`, updated `2026-12-08`.
Developed on `codex/line-spectroscopy` for integration into `main`.

The **Map / Plan** and **Spectrum** tabs replace only the central plot area.
The MVI/readout sidebar, acquisition toolbar and curve comparison remain in place.
Map supports planning and sequential Plan acquisition. The standalone
Move selected point button and its frontend request path have been removed;
selecting or dragging a point only edits the plan. Scanner motion is initiated
through Plan Acquire. The legacy diagnostic XY API remains available internally.
Acquire in Map / Plan measures all numbered positions; Acquire in Spectrum
retains the original current-position measurement behavior.
Each acquisition is displayed as one set of channel curves, with
set-wide visibility and per-axis set offsets.

## Editing

- **Show tip**, beside Refresh scan, reads current XY once and redraws the green
  Tip marker. It does not move the scanner or release an XY safety latch. It is
  unavailable during execution or image loading. Failed reads clear the stale
  marker; mismatched scan IDs require Refresh scan. Scan rotation is respected.
- Curve points remains user-entered. **Est. max** uses predicted A-B duration
  including acceleration, divided by the last measured 90th-percentile capture
  cycle, plus the initial point, capped at the software limit of 2000. Capture
  timing includes stage/status/SDK reads and polling delay, not target-spacing
  waits. At least five capture cycles from a completed sweep are required.
  Changing channels invalidates the displayed estimate until matching timing is
  available. This is a non-guaranteed capacity estimate, not an input clamp; no
  background benchmarking or extra instrument polling is added.

- Connect MVI in Spectrum, then open Map / Plan to load the latest saved scan.
- Point: click to add; drag an existing point to move it.
- Line: drag on empty image space; edit the two endpoint handles or drag the
  line to move the entire shape. Line points includes both endpoints.
- Grid: drag a rectangle; edit its four corner handles or drag its interior
  to move the entire shape. Grid X and Grid Y set the number of positions.
  The preview uses serpentine row order. Grid rotation is not implemented yet.
- Click a position in the list to select its shape.
- Selected Line has Length / Spacing inputs in micrometers; selected Grid has
  Size X/Y and Step X/Y. Values apply on Enter or blur, not on every keystroke.
  Escape discards the numeric edit. Size changes keep the first drawn anchor,
  direction and counts; the opposite endpoint/corner moves. Spacing changes keep
  the shape extent and calculate `round(length / spacing) + 1` points including
  both endpoints. Applied spacing is `length / (count - 1)` and is reported after
  applying, so a non-divisible requested interval is not silently assumed exact.
  Manual point-count changes and dragging update the physical fields as well.
  Geometry stays in full precision; numeric display uses six significant digits.
  Invalid values, image-boundary violations and point/repeat workload limits
  reject the edit without modifying the shape. Undo restores accepted edits.
  Numeric fields are locked during measurement and image loading. All calculations
  are local geometry operations; no extra device queries or movement are issued.
- Delete selected or Delete on the image removes a shape. Undo or Ctrl+Z
  restores an edit. Escape cancels an active drag. Clear acts immediately and
  can be reversed with Undo; no confirmation popup is shown.
- Line permits 2-500 points; Grid permits 2-256 points per axis. A Plan may contain
  up to 65536 positions across at most 5000 shapes. These limits apply to creation,
  physical spacing edits, file loading and server validation alike.
  Coordinate lists page 200 positions at a time with direct page selection.
  Above 2000 positions the canvas samples markers and omits the dense route; the
  label says `sampled preview`. This never decimates actual planned measurements.
- Hold Shift while drawing or resizing a line to snap to the image's horizontal
  or vertical axis (not the global scanner axes). For a grid, Shift makes physical
  width and height equal in micrometers, including on non-square scans. The opposite
  endpoint/corner stays fixed; image boundaries limit both square dimensions
  together. Shift can be pressed/released during a drag. Whole-shape translation,
  point counts and acquisition behavior are unchanged.

Scanner coordinates use the header's center, independent X/Y ranges and scan
angle. Image Y is inverted before the rotation. Physical positioning must still
be validated on the instrument before enabling automated multi-position sweeps.

Plans stay in memory across tab and image-channel changes. Refresh scan is
explicit once a scan is loaded and runs without a confirmation dialog;
a changed scan ID retains the plan when center X/Y, X/Y range, rotation,
scanner and calibration match. Different pixel resolution alone does not clear
the plan. Changed coordinates clear the plan; missing geometry fails closed.
Reloading or closing the page still loses the in-memory plan. Every move uses
the newly loaded scan ID even when its plan was retained.

## XY Movement Checks

1. Refresh the latest saved scan. Position and safety checks run internally.
2. Draw a point, line or grid, then click Acquire to execute the numbered plan.
   Selecting a row does not move the scanner or restrict acquisition to that row.
3. The server prepares each move internally with a single-use token that expires
   after 30 seconds. No separate move button or confirmation dialog is shown.
4. Executing the prepared move sends one native `SetScannerPosition` call. The server rechecks
   scan identity, live area/angle/scanner, current position, idle scan state,
   delay-stage status and the single-use token immediately before dispatch.
5. The result requires readback within 0.01 um for at least 200 ms. Timeout is
   5 seconds after the native command returns (the native call itself has a
   bounded wait). This verifies SDK readback, not an independent position sensor.

All planned targets must be **inside the loaded saved scan area**. The current
position may be outside. The axis-aligned move-envelope check has been removed:
the saved image constrains destinations, not the SDK's travel path. Intermediate
motion is not guaranteed to stay within the rotated image rectangle. Scan-angle
coordinate conversion is unchanged. Unexpected drift after acquisition still
stops the Plan; removing the path check does not bypass arrival verification.
Arrival must be inside the image, within 0.01 um of the target, and stable before
acquisition. Configured hardware limits still apply to targets and now also to
current/readback coordinates. The image is not a hardware travel-limit map.
Plan JSON records initial_position and entry_from_outside. No return-to-origin
or tip retraction is added.

The SDK angle is radians; the file angle is degrees. On 2026-12-08, a read-only
check of sample10024 confirmed 15 x 8 um, 156 degrees, and a raw position of
approximately (-5.383702e-6, -1.316142e-6), corresponding to micrometers after
conversion. Raw coordinate scale is accepted only when live center/width match
the saved geometry. It is not guessed from the magnitude of position values.
The SDK exposes a single scan width, not an independent Y range: the saved
header's Y range defines the authorized vertical extent. Save/refresh the scan
after changing its geometry. No actual movement was performed during development.

Native XY motion cannot be assumed interruptible by the available StopScan API.
Stop cancels a move before dispatch or requests cancellation of subsequent work;
an already-issued single-point move may complete. A timeout or mismatched readback
latches XY as unconfirmed and blocks further execution. The UI has no manual
Read XY, Verify XY or preflight buttons. Clicking **Ready to map** explicitly
requests read-only recovery when XY completion is unconfirmed and scanning is
confirmed idle. The server rejects recovery during active XY/Plan/acquisition,
unconfirmed stage stop, or a still-pending native command. It checks live scan
geometry, finite coordinates, configured hardware limits and four stable position reads before releasing
the XY latch. Failed verification keeps the latch and shows the reason inline.
Startup, connection and acquisition safety checks never request recovery.
Successful recovery refreshes safety and the position display but sends no move
and never starts or resumes Acquire; the operator must click Acquire separately.
It is not a hardware emergency stop.

XY `SetScannerPosition` (SETANDQUERY) has a separate 10-second response deadline;
ordinary SDK reads retain their one-second deadline. Responses return immediately
when available, followed by the existing target/settling verification. A command
timeout never triggers retry or latch clearing. Errors distinguish command
response timeout from context/readback timeout. This prevents a normal slower
move response from being treated as a one-second read failure.

**Open data folder** opens Windows Explorer without changing instrument state.
Both Spectrum and Map / Plan open the current MVI save directory, not a Plan's
spectrum subfolder. During acquisition, directory queries are rejected rather
than competing with instrument reads. Missing folders
and shell errors are shown inline. Client-supplied filesystem paths are not accepted.

## Sequential Plan Acquisition (2026-12-08)

- Clicking Acquire in Map / Plan directly starts the entire numbered plan.
  No modal confirmation is shown; errors appear in the existing status panels.
  Refresh scan also runs without a modal: matching coordinates retain the plan,
  while changed coordinates clear it and show an inline notice.
  Shapes follow creation order, lines include both endpoints, and grids use
  the displayed serpentine order. No per-point dialogs interrupt the sequence.
- The server holds the exclusive command lock across all positions. Each point
  performs checked XY movement, settled readback, the existing delay sweep, then
  immediate spectrum saving. The next move is never issued before this finishes.
- Strict scan-id, live geometry/scanner, idle-scan, stage status and target-area
  checks run before execution. All targets are checked before the first movement;
  live checks repeat for each point. Failed/unknown scan state blocks. Travel-path
  envelopes are not checked against the saved image.
- A Stop request survives transitions between move and sweep. Errors, changed
  scan identity/folder, partial acquisitions and unconfirmed motion stop the plan
  without executing remaining positions. No automatic return or resume is made.
- A normally completed sweep with fewer samples than requested is a sampling
  warning, not an interrupted acquisition: save the actual samples and continue.
  TXT headers and the Plan JSON retain requested/actual counts and the warning;
  no interpolation, duplicate samples, automatic retry or speed change is used.
  Stop, readout errors, unconfirmed endpoints and failed saves still abort.
- Every spectrum contains Plan ID, point index, total, scan ID, target coordinates
  and calibrated XY readback. Each run creates a new `<source>_plan-<unique-id>`
  directory inside the MVI save folder, containing the point TXT files and
  `plan.json`. Existing directories are never reused or overwritten.
  The JSON records geometry, the full point list, original MVI source context
  and saved-file mappings, updated atomically at checkpoints and on completion,
  Stop or error. Its per-point
  `spectrum_file` is relative to the Plan directory for portability; absolute
  paths in `saved` remain provenance. Ordinary Spectrum saves remain in the
  original MVI folder. No existing files are migrated.
  The output destination is pinned separately from the MVI source, so source
  identity/folder change checks remain effective. Directory creation and the
  first JSON write must succeed before moving. Earlier files remain on failure.
- Progress shows point index and saved count. The most recent six point sets are
  available in Curve compare; all spectra are retained on disk. The status API
  sends new sets only (`plan_after`) to avoid repeatedly transferring old curves.
- UI editing/connection changes are locked during execution. A lost request
  response triggers a Stop request and retains the lock until matching server
  status confirms completion. Closing the browser is NOT a stop command; the
  sequence is server-owned, so use Stop before closing the UI.
- Tests use fake SDK/serial devices only. Real XY/spectrum commissioning has not
  been performed by the coding agent. Pause/resume is not implemented.

## Plan Files, Repeats And Timing

- `Save plan` downloads `<scan>.plan.json` (format `delaylim-plan`, version 1).
  It contains normalized shapes, scan geometry/scanner/calibration, repeat options
  and a reference snapshot of the current measurement settings. `Load plan` uses
  a local file chooser; it does not send movement commands. Only matching physical
  frames are accepted, independent of filename, scan ID or pixel resolution.
  Invalid JSON, shape counts/bounds or mismatched geometry leave the current plan
  unchanged. Loads are undoable; A/B, velocity, readout channels and other current
  measurement settings are never replaced. Definition files are limited to 2 MB.
- `Repeat: Point` measures P1 R1, P1 R2, then P2 R1, P2 R2. Consecutive repeats
  at the same point do not issue another XY move, but recheck position, scan-idle,
  stage status and source identity. `Repeat: Plan` measures P1, P2, ... and repeats
  the complete numbered route. One-point plans do not make redundant XY moves.
  Default is Point x1. Repeats remain 1-100. The previous 50000-spectrum cap is
  removed, so 65536 positions can be repeated without that conflicting limit
  (up to 6553600 spectra at 100 repeats). These are software limits, not hardware
  specifications; consider estimated runtime and available disk space.
- New acquisition folders contain `point001_repeat001.txt`, etc. No average
  replaces raw data. Same-name spectra are refused rather than overwritten.
  `plan-definition.json` is automatically saved before the first move, and can be
  loaded using `Load plan`. `plan.json` is the separate acquisition manifest,
  now schema 3: `positions` is the unique planned point list; `measurements.index`
  is the sequential acquisition ordinal, `point_index` and `repeat_index` are
  one-based, and `repeat_mode`, start/finish ISO timestamps, target/readback,
  requested/actual sample counts and partial/error flags are retained for each
  acquisition. `spectrum_file` remains the relative filename. Downstream MVI
  readers should use these mappings, not assume filenames contain `spectrumNNNN`.
  Older saved folders are not modified. Point TXT headers also contain sequence,
  repeat index/count/mode and the original MVI source filename.
- Memory retains the planned coordinates and the most recent six raw spectra,
  not all measured spectra or all measurement-history entries. Every measurement
  appends one metadata record to `measurements.jsonl` and flushes/fsyncs it before
  continuing. `progress.json` is atomically updated after each saved measurement.
  Raw TXT spectra remain independent files, including partial-data recovery.
  Jobs of up to 256 spectra keep updating the full `plan.json` every time. Larger
  jobs checkpoint it at intervals starting at 256 records and growing with the
  history length. On completion, Stop or error, the full schema-3 `measurements`
  array is assembled by streaming journal lines, not by loading all history.
  Final assembly keeps acquisition controls locked until it finishes.
  Readers viewing an active large job should use `progress.json` and the complete
  newline-terminated records in `measurements.jsonl`; do not assume a checkpoint
  `plan.json` contains the latest measurements. After a process crash the journal
  and TXT files remain recoverable; ignore an incomplete trailing journal line.
- Before starting, total spectra = positions x repeat count. Time is a sweep-only
  estimate from A/B, velocity and acceleration; the UI explicitly adds `+ overhead`.
  After each completed spectrum, remaining time uses mean observed cycle duration
  (including XY checks/moves and acquisition/save work). It is approximate, not a
  deadline. Progress percent counts successfully saved complete spectra; normal
  sampling shortfalls count as saved with warnings, interruptions do not.
  Stopped/error runs show no completion ETA. Existing status polling is reused;
  no new hardware polling, extra dwell, averaging or speed change is introduced.

## Safety Guards

- The installed VistaScan `scripting.22/VistaScan.py` provides
  `IsScannerScanning()`. Its read-only query was verified on 2026-12-08 and
  reported scanning. No live motion/acquisition tests were performed.
- Backend acquisition checks require a strict boolean idle response before
  positioning and before the sweep, then refresh it at most every 0.5 seconds
  while moving/reading. Unknown, stale, failed or timed-out reads fail closed.
- SDK scan-status and channel reads have bounded waits (approximately one second).
  A hung native call may continue in its daemon thread, but no additional read
  is issued on that gate until it returns. These are software interlocks, not a
  hardware emergency stop or an atomic lock against VistaScan's own controls.
- Exclusive server-side control admission rejects overlapping measurement,
  parameter, connection and motion requests rather than queueing them. Stop
  remains available and requests cancellation without waiting for the long
  acquisition lock.
- Stage alarm, limit, servo-off and missing status/position abort acquisition.
  Positioning and sweep completion require stopped status and target agreement
  within 5 controller units, with finite timeouts.
- Stop requires two non-moving status reads. Failed confirmation latches a
  block on subsequent commands until Stop is confirmed. No automatic return,
  scanner movement, or tip retraction is performed.
- Interrupted samples are saved as an incomplete set with a failure header.
  Save context is fixed at acquisition start. If the primary save fails, a
  recovery JSON is written under `%LOCALAPPDATA%/Delaylim/recovery`.
- The plan editor is locked while this page starts/runs an acquisition.
  Server-side checks validate scan identity, normalized coordinates, rotation,
  point counts and optional configured scanner limits. Selected-point motion
  requires an expiring token; Plan Acquire authorizes the frozen complete plan.
- Actual XY travel limits are NOT inferred from the displayed image. A verified
  scanner-specific envelope may be supplied through `DELAYLIM_SCANNER_LIMITS_UM`
  as JSON with `x_min`, `x_max`, `y_min`, `y_max` in micrometers. No limits are
  provided by default; if configured, these further restrict the saved-scan scope.
  Physical motion and ownership behavior require instrument commissioning before
  automated multi-position acquisition.

New backend code requires an API restart when measurement/scanning is idle.
The running instrument server was not restarted during development.

## UI Optimization Checkpoint (2026-12-08)

Before optimization the complete working directory (including untracked/ignored
files and .git) was archived outside the repository at
`../backups/line-spectroscopy-20261208-145710-pre-opt/working-tree.zip`.
`history.bundle` preserves Git refs/history separately. `manifest.json` records
the original branch, HEAD, dirty status, archive SHA-256 and 109 verified file
hashes. No commit, branch reset or change to instrument-server state was made.

Point counts use shape counts rather than generating coordinate arrays. The
plan overlay retains its canvas buffer until resized and redraws on changed XY
or edits/resizes, not unchanged acquisition-status polls. Status text and sampling
estimate controls skip identical updates. Acquisition polling, hardware reads,
movement/settling checks, safety guards and spectrum/JSON storage are unchanged.
Mock browser tests check that ten repeated status updates and a text-only update
cause zero overlay redraws, while a position change causes one.

## Browser Reconnection (2026-12-11)

- Browser close/reload is not a Stop instruction. The server owns acquisition;
  opening a new page attaches through GET `/spectrum/status?plan_after=0`.
- `/spectrum/recovery?id=<server-job-id>` returns the latest job's frozen view
  context without serial/SDK calls or the exclusive command lock. Plan metadata,
  repeat configuration, progress and the latest six result sets are restored.
  A single-spectrum job retains its final result (including partial/error status).
- One selected image channel is snapshotted before Plan movement. The restoration
  displays this raster plus the original geometry/shapes, not a newer MVI image.
  An unavailable raster shows geometry-only with an explicit message. No additional
  image/SDK polling is introduced; image context is fetched once per recovered job.
- An interrupted response triggers read-only status reconciliation, not automatic
  Stop, reconnect, retry Acquire or hardware movement. Explicit Stop remains usable.
  Status loss locks editing/new execution and keeps retrying. Completion requires
  readiness recheck before another run. Existing safety guards remain authoritative.
- Context is in memory for the latest job in the same API process. Server restart
  loses it and never resumes a measurement. Disk TXT/journal/manifest are unchanged.
  Older servers can supply active progress/Stop but need an idle API restart for
  full context and single-result recovery. Idle pages do not continuously poll the
  add-on; startup/readiness/focus checks discover server-owned work.
- New code was tested with mocked instruments only. Restart the API and refresh
  the UI only after real measurement, scanning and movement have ended.

## Test Commands

From `delaystage/webui`:

```powershell
node --test tests/plan_geometry.test.cjs
node tests/spatial_plan.browser.cjs
node tests/spectrum_workspace.browser.cjs
node tests/reconnect.browser.cjs
```

The browser test requires Playwright and installed Microsoft Edge. It intercepts
all network requests and uses synthetic image data; no hardware is contacted.
Optionally set `PLAN_SCREENSHOT` to a PNG path to capture both themes.
The workspace test accepts `WORKSPACE_SCREENSHOT`. Backend tests use mock
instruments: `python -m unittest discover -s delaystage/python/tests -v` from
the repository root.
