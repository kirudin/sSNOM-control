(() => {
  const $ = id => document.getElementById(id);
  const G = window.PlanGeometry;
  const POSITION_PAGE_SIZE = 200;
  let positionPage = 0;
  const overlay = $("planOverlay");
  const image = $("lineImageCanvas");
  const preview = $("lineImagePreview");
  const tools = $("planTools");
  const fields = { count: $("planCount"), nx: $("planNx"), ny: $("planNy") };
  const dimensionFields = [...document.querySelectorAll("[data-dimension]")];
  let scan = null, ready = false, shapes = [], selected = -1, mode = "point";
  let busy = false;
  let readingTip = false, tipRevision = 0;
  let selectedPoint = null, currentPosition = null;
  let drag = null, history = [], frame = 0;
  let loadingPlan = false, latestProgress = null;
  let estimateSignature = "";
  const copy = value => JSON.parse(JSON.stringify(value));
  const total = () => shapes.reduce((sum, s) => sum + G.pointCount(s), 0);
  const repeat = () => G.validateRepeat({mode: $("planRepeatMode").value, count: Number($("planRepeatCount").value)}, total());
  const duration = seconds => {
    if (!Number.isFinite(seconds)) return "--";
    const s = Math.max(0, Math.ceil(seconds));
    return s >= 3600 ? `${Math.floor(s / 3600)}h ${Math.ceil(s % 3600 / 60)}m` : s >= 60 ? `${Math.floor(s / 60)}m ${s % 60}s` : `${s}s`;
  };
  function refreshEstimate() {
    const output = $("planEstimate");
    const settings = window.DELAYLIM_PLAN_SETTINGS?.();
    const signature = JSON.stringify([shapes, $("planRepeatMode").value, $("planRepeatCount").value, settings?.expected_time_s]);
    if (!busy && signature !== estimateSignature) { latestProgress = null; $("planProgress").hidden = true; }
    estimateSignature = signature;
    $("planRepeatMode").title = $("planRepeatMode").value === "point" ? "Repeat at each point, then move." : "Repeat the entire path in order.";
    if (latestProgress) {
      const p = latestProgress;
      const timing = p.running ? `Left ~${duration(p.remaining_s)}` : `${p.phase || "Stopped"} | ${duration(p.elapsed_s)}`;
      output.textContent = `${p.completed}/${p.total} saved | ${Math.floor(p.progress_percent || 0)}% | ${timing}`;
      output.title = p.estimate_basis === "observed" ? "Estimate uses completed measurement cycles, including move/readback and acquisition." : "Initial sweep estimate; XY travel and save overhead are not calibrated yet.";
      return;
    }
    try {
      const count = total() * repeat().count;
      output.textContent = count ? `${count} spectra | Sweep ~${duration(count * (settings?.expected_time_s ?? NaN))} + overhead` : "Add positions to estimate time.";
      output.title = "Sweep-only estimate before acquisition; actual XY travel, settling and save time are added through measured cycle timing after acquisition starts.";
    } catch (error) { output.textContent = error.message; }
  }
  function updateTipButton() {
    $("planShowTip").disabled = !ready || busy || readingTip;
  }
  async function showTip() {
    if (!ready || busy || readingTip) return;
    const revision = tipRevision, scanId = scan.id;
    readingTip = true;
    currentPosition = null;
    updateTipButton(); schedule();
    $("planXYStatus").textContent = "Reading tip position...";
    try {
      const base = window.DELAYLIM_API_BASE || "http://127.0.0.1:8765";
      const response = await fetch(`${base}/spectrum/xy_position`, {cache: "no-store", signal: AbortSignal.timeout(6000)});
      const payload = await response.json();
      if (revision !== tipRevision || !ready || busy) return;
      if (!response.ok || !payload.ok) throw new Error(payload.error || "Tip position unavailable.");
      if (payload.xy?.scan_id !== scanId) throw new Error("Saved scan changed. Refresh scan before showing the tip.");
      const position = payload.xy.position;
      if (!position || !Number.isFinite(position.x_um) || !Number.isFinite(position.y_um)) throw new Error("Invalid tip coordinates.");
      const p = G.imagePosition(scan.geometry, position.x_um, position.y_um);
      if (p.u < 0 || p.u > 1 || p.v < 0 || p.v > 1) throw new Error("Tip is outside the displayed scan.");
      currentPosition = position;
      $("planXYStatus").textContent = `Tip X ${position.x_um.toFixed(3)} um | Y ${position.y_um.toFixed(3)} um (snapshot)`;
    } catch (error) {
      if (revision === tipRevision && !busy) $("planXYStatus").textContent = `Show tip: ${error.message}`;
    } finally {
      readingTip = false; updateTipButton(); schedule();
    }
  }
  const save = () => ({ shapes: copy(shapes), selected, selectedPoint,
    repeatMode: $("planRepeatMode").value, repeatCount: $("planRepeatCount").value });
  function remember(state) {
    selectedPoint = null;
    history.push(state);
    if (history.length > 50) history.shift();
  }
  function setMode(next) {
    mode = next;
    document.querySelectorAll("[data-plan-tool]").forEach(b => b.setAttribute("aria-pressed", String(b.dataset.planTool === mode)));
    $("planCountField").hidden = mode !== "line";
    $("planNxField").hidden = $("planNyField").hidden = mode !== "grid";
    $("planHelp").textContent = mode === "point"
      ? "Click to add; drag to reposition."
      : mode === "line" ? "Drag to draw; handles resize. Shift: horizontal / vertical."
      : "Drag to draw; handles resize. Shift: square (um).";
  }
  function select(index) {
    selected = index;
    selectedPoint = null;
    const s = shapes[index];
    if (s) {
      if (s.type === "point") selectedPoint = shapes.slice(0, index).reduce((n, shape) => n + G.pointCount(shape), 0);
      setMode(s.type);
      for (const key of Object.keys(fields)) if (key in s) fields[key].value = s[key];
    }
  }
  const dimensionValue = n => String(Number(n.toPrecision(6)));
  function refreshDimensions(force = false) {
    const output = $("planDimensions"), s = shapes[selected];
    output.hidden = !ready || !s || s.type !== "point";
    $("planDimensionInputs").hidden = !ready || !s || s.type === "point";
    output.textContent = "";
    if (!ready || !s) return;
    if (s.type === "point") {
      const xy = G.scannerPosition(scan.geometry, s.a.u, s.a.v);
      output.textContent = `X ${xy.x.toFixed(3)} \u00b5m\nY ${xy.y.toFixed(3)} \u00b5m`;
      return;
    }
    const d = G.dimensions(scan.geometry, s);
    for (const input of dimensionFields) {
      const applies = input.parentElement.dataset.dimensionKind === s.type;
      input.parentElement.hidden = !applies;
      input.disabled = busy || loadingPlan || !!drag || !applies;
      if (!applies) continue;
      if (force || document.activeElement !== input) input.value = dimensionValue(d[input.dataset.dimension]);
      input.title = input.dataset.dimension.startsWith("spacing")
        ? "Keeps size and endpoints; sets nearest point count. Actual spacing is shown after applying."
        : "Keeps first point, direction and point count; resizes the opposite endpoint. Enter or Tab to apply.";
    }
    for (const [key, input] of Object.entries(fields)) {
      if (key in s && (force || document.activeElement !== input)) input.value = s[key];
    }
  }
  function refreshList() {
    refreshDimensions();
    refreshEstimate();
    $("planSave").disabled = !ready || busy || !shapes.length || loadingPlan;
    $("planLoad").disabled = !ready || busy || loadingPlan;
    $("planSafety").textContent = "";
    const count = total();
    $("planSummary").textContent = `${count} positions | ${shapes.length} shapes${count > 2000 ? " | sampled preview" : ""}`;
    $("planSelection").textContent = selectedPoint !== null
      ? `Selected: ${String(selectedPoint + 1).padStart(3, "0")}`
      : selected < 0 ? "No selection" : `${shapes[selected].type} ${selected + 1}`;
    $("planDelete").disabled = selected < 0;
    $("planUndo").disabled = history.length === 0;
    $("planClear").disabled = shapes.length === 0;
    const fragment = document.createDocumentFragment();
    const pages = Math.max(1, Math.ceil(count / POSITION_PAGE_SIZE));
    positionPage = G.clamp(positionPage, 0, pages - 1);
    const start = positionPage * POSITION_PAGE_SIZE, end = Math.min(count, start + POSITION_PAGE_SIZE);
    $("planPositionPager").hidden = pages === 1;
    $("planPageNumber").value = positionPage + 1;
    $("planPageNumber").max = pages;
    $("planPageNumber").disabled = busy || !ready;
    $("planPageTotal").textContent = `/ ${pages}`;
    $("planPagePrev").disabled = busy || !ready || positionPage === 0;
    $("planPageNext").disabled = busy || !ready || positionPage === pages - 1;
    let offset = 0;
    for (const [shapeIndex, s] of shapes.entries()) {
      const size = G.pointCount(s);
      for (let i = Math.max(0, start - offset); i < Math.min(size, end - offset); i++) {
        const p = G.pointAt(s, i);
        const positionIndex = offset + i;
        const xy = G.scannerPosition(scan.geometry, p.u, p.v);
        const row = document.createElement("button");
        row.type = "button";
        row.className = "plan-position";
        row.classList.toggle("selected", shapeIndex === selected);
        row.classList.toggle("move-target", positionIndex === selectedPoint);
        row.textContent = `${String(positionIndex + 1).padStart(3, "0")}   ${xy.x.toFixed(3)}, ${xy.y.toFixed(3)} um`;
        row.title = `Scanner X, Y; ${s.type} ${shapeIndex + 1}`;
        row.disabled = !ready || busy;
        row.addEventListener("click", () => { select(shapeIndex); selectedPoint = positionIndex; refreshList(); schedule(); });
        fragment.append(row);
      }
      offset += size;
      if (offset >= end) break;
    }
    $("planPositions").replaceChildren(fragment);
    document.dispatchEvent(new Event("plan-changed"));
  }
  function schedule() {
    if (!frame) frame = requestAnimationFrame(() => { frame = 0; draw(); });
  }
  function handles(s) {
    if (s.type !== "grid") return s.b ? [s.a, s.b] : [s.a];
    return [s.a, { u: s.b.u, v: s.a.v }, s.b, { u: s.a.u, v: s.b.v }];
  }
  function draw() {
    refreshDimensions();
    const panel = $("lineSpectrumPanel");
    if (!panel.hidden && !preview.hidden) {
      const available = panel.clientHeight - (preview.getBoundingClientRect().top - panel.getBoundingClientRect().top + panel.scrollTop) - 38;
      preview.style.setProperty("--plan-image-height", `${Math.max(90, Math.floor(available))}px`);
    }
    const rect = image.getBoundingClientRect();
    if (!rect.width || !rect.height || preview.hidden) return;
    const dpr = window.devicePixelRatio || 1;
    const width = Math.round(rect.width * dpr), height = Math.round(rect.height * dpr);
    if (overlay.width !== width) overlay.width = width;
    if (overlay.height !== height) overlay.height = height;
    const ctx = overlay.getContext("2d");
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, rect.width, rect.height);
    const x = p => p.u * rect.width, y = p => p.v * rect.height;
    const count = total(), showLabels = count <= 100;
    const markerStride = Math.max(1, Math.ceil(count / 2000));
    let number = 0;
    shapes.forEach((s, index) => {
      const active = selected === index;
      const size = G.pointCount(s);
      ctx.strokeStyle = active ? "#ffe39a" : "#d7e7ff";
      ctx.lineWidth = active ? 1.6 : 1;
      if (s.b) {
        ctx.beginPath();
        if (s.type === "line") {
          ctx.moveTo(x(s.a), y(s.a)); ctx.lineTo(x(s.b), y(s.b));
        } else if (markerStride === 1) {
          // A serpentine row is straight: endpoints suffice regardless of its point count.
          for (let row = 0; row < s.ny; row++) {
            for (const i of [row * s.nx, (row + 1) * s.nx - 1]) {
              const p = G.pointAt(s, i);
              i ? ctx.lineTo(x(p), y(p)) : ctx.moveTo(x(p), y(p));
            }
          }
        }
        ctx.stroke();
        if (s.type === "grid") {
          ctx.setLineDash([4, 4]);
          ctx.strokeRect(x(s.a), y(s.a), x(s.b) - x(s.a), y(s.b) - y(s.a));
          ctx.setLineDash([]);
        }
      }
      const firstMarker = active ? 0 : (markerStride - number % markerStride) % markerStride;
      const markers = s.type === "grid" && markerStride > 1 ? G.previewIndices(s, Math.floor(size * 2000 / count))
        : Array.from({length: Math.max(0, Math.ceil((size - firstMarker) / markerStride))}, (_, i) => firstMarker + i * markerStride);
      for (const i of markers) {
        const p = G.pointAt(s, i);
        ctx.beginPath(); ctx.arc(x(p), y(p), markerStride > 1 ? 1.5 : active ? 4 : 3, 0, Math.PI * 2);
        ctx.fillStyle = active ? "rgba(255,195,83,.65)" : "rgba(66,138,236,.55)";
        ctx.fill(); ctx.stroke();
        if (showLabels) {
          const text = String(number + i + 1);
          ctx.font = "11px sans-serif";
          const w = ctx.measureText(text).width;
          const tx = Math.min(rect.width - w - 5, Math.max(2, x(p) + 6));
          const ty = Math.max(13, y(p) - 5);
          ctx.fillStyle = "rgba(8,18,32,.8)"; ctx.fillRect(tx - 2, ty - 11, w + 4, 14);
          ctx.fillStyle = "#fff"; ctx.fillText(text, tx, ty);
        }
      }
      number += size;
      if (active && s.b) handles(s).forEach(p => {
        ctx.fillStyle = "#14243c"; ctx.fillRect(x(p) - 5, y(p) - 5, 10, 10);
        ctx.strokeStyle = "#ffe39a"; ctx.strokeRect(x(p) - 5, y(p) - 5, 10, 10);
      });
    });
    if (currentPosition && scan?.geometry) {
      const p = G.imagePosition(scan.geometry, currentPosition.x_um, currentPosition.y_um);
      if (p.u >= 0 && p.u <= 1 && p.v >= 0 && p.v <= 1) {
        ctx.strokeStyle = "#65ffb5"; ctx.lineWidth = 2;
        ctx.beginPath(); ctx.arc(x(p), y(p), 8, 0, Math.PI * 2); ctx.stroke();
        ctx.font = "11px sans-serif";
        ctx.fillStyle = "#65ffb5"; ctx.fillText("Tip", Math.min(rect.width - 20, x(p) + 10), Math.max(12, y(p) - 8));
      }
    }
  }
  function position(event) {
    const r = overlay.getBoundingClientRect();
    return { u: G.clamp((event.clientX - r.left) / r.width), v: G.clamp((event.clientY - r.top) / r.height) };
  }
  function hit(p) {
    const r = overlay.getBoundingClientRect();
    const distance = (a, b) => Math.hypot((a.u - b.u) * r.width, (a.v - b.v) * r.height);
    if (selected >= 0) {
      const h = handles(shapes[selected]).findIndex(h => distance(h, p) <= 11);
      if (h >= 0) return { index: selected, handle: h };
    }
    for (let i = shapes.length - 1; i >= 0; i--) {
      const s = shapes[i];
      if (s.type === "grid" && p.u >= Math.min(s.a.u, s.b.u) && p.u <= Math.max(s.a.u, s.b.u)
        && p.v >= Math.min(s.a.v, s.b.v) && p.v <= Math.max(s.a.v, s.b.v)) return { index: i, handle: -1 };
      if (s.type === "line") {
        const dx = (s.b.u - s.a.u) * r.width, dy = (s.b.v - s.a.v) * r.height;
        const length2 = dx * dx + dy * dy;
        const t = length2 ? G.clamp(((p.u - s.a.u) * r.width * dx + (p.v - s.a.v) * r.height * dy) / length2) : 0;
        if (distance(p, { u: s.a.u + t * (s.b.u - s.a.u), v: s.a.v + t * (s.b.v - s.a.v) }) <= 10) return { index: i, handle: -1 };
      } else if (distance(s.a, p) <= 11) return { index: i, handle: -1 };
    }
    return null;
  }
  function cancel() {
    if (!drag) return;
    shapes = drag.before.shapes; selected = drag.before.selected; selectedPoint = drag.before.selectedPoint;
    const id = drag.pointer; drag = null;
    if (overlay.hasPointerCapture(id)) overlay.releasePointerCapture(id);
    refreshList(); schedule();
  }
  overlay.addEventListener("pointerdown", event => {
    if (!ready || busy || event.button !== 0 || drag) return;
    event.preventDefault(); overlay.focus({ preventScroll: true });
    const p = position(event), found = hit(p), before = save();
    if (found) select(found.index);
    else {
      const s = { type: mode, a: p };
      if (mode !== "point") s.b = { ...p };
      if (mode === "line") s.count = Number(fields.count.value);
      if (mode === "grid") { s.nx = Number(fields.nx.value); s.ny = Number(fields.ny.value); }
      if (shapes.length >= G.LIMITS.shapes || total() + G.pointCount(s) > G.LIMITS.positions) { $("planHelp").textContent = `Limit: ${G.LIMITS.positions} positions / ${G.LIMITS.shapes} shapes.`; return; }
      shapes.push(s); selected = shapes.length - 1;
    }
    drag = { before, pointer: event.pointerId, start: p, last: p, original: copy(shapes[selected]), handle: found?.handle ?? -1, create: !found };
    overlay.setPointerCapture(event.pointerId); refreshList(); schedule();
  });
  overlay.addEventListener("pointermove", event => {
    if (!ready || busy) return;
    const p = position(event), xy = G.scannerPosition(scan.geometry, p.u, p.v);
    $("lineScannerXY").textContent = `Scanner X ${xy.x.toFixed(3)} um | Y ${xy.y.toFixed(3)} um | Scan angle ${scan.geometry.angle_deg} deg`;
    if (!drag || drag.pointer !== event.pointerId) return;
    updateDrag(p, event.shiftKey);
  });
  function updateDrag(pointer, constrain) {
    if (!drag || !ready || busy) return;
    drag.last = pointer;
    const s = copy(drag.original);
    let p = pointer;
    if (constrain && s.b && (drag.create || drag.handle >= 0)) {
      const anchor = drag.create ? s.a : s.type === "grid"
        ? handles(s)[(drag.handle + 2) % 4] : drag.handle === 0 ? s.b : s.a;
      p = G.constrainedEndpoint(scan.geometry, s.type, anchor, pointer);
    }
    if (drag.create) {
      if (s.b) s.b = p; else s.a = p;
    } else if (drag.handle >= 0) {
      if (s.type === "grid") {
        if (drag.handle === 0) s.a = p;
        if (drag.handle === 1) { s.b.u = p.u; s.a.v = p.v; }
        if (drag.handle === 2) s.b = p;
        if (drag.handle === 3) { s.a.u = p.u; s.b.v = p.v; }
      } else if (drag.handle === 0) s.a = p; else s.b = p;
    } else {
      shapes[selected] = G.translate(s, p.u - drag.start.u, p.v - drag.start.v);
      schedule(); return;
    }
    shapes[selected] = s; schedule();
  }
  overlay.addEventListener("pointerup", event => {
    if (!drag || drag.pointer !== event.pointerId) return;
    updateDrag(position(event), event.shiftKey);
    const s = shapes[selected], r = overlay.getBoundingClientRect();
    const dx = s.b ? Math.abs(s.a.u - s.b.u) * r.width : 0;
    const dy = s.b ? Math.abs(s.a.v - s.b.v) * r.height : 0;
    if ((s.type === "line" && Math.hypot(dx, dy) < 3) || (s.type === "grid" && Math.min(dx, dy) < 3)) { cancel(); return; }
    if (JSON.stringify(drag.before.shapes) !== JSON.stringify(shapes)) remember(drag.before);
    drag = null; overlay.releasePointerCapture(event.pointerId); select(selected); refreshList(); schedule();
  });
  overlay.addEventListener("pointercancel", cancel);
  overlay.addEventListener("lostpointercapture", cancel);
  function undo() {
    if (!ready || busy) return;
    cancel(); const prior = history.pop();
    if (prior) {
      shapes = prior.shapes;
      $("planRepeatMode").value = prior.repeatMode;
      $("planRepeatCount").value = prior.repeatCount;
      select(prior.selected); selectedPoint = prior.selectedPoint; refreshList(); schedule();
    }
  }
  function remove() {
    if (!ready || busy || selected < 0) return;
    remember(save()); shapes.splice(selected, 1); selected = -1; refreshList(); schedule();
  }
  overlay.addEventListener("keydown", e => {
    if (e.key === "Shift" && drag) { e.preventDefault(); updateDrag(drag.last, true); }
    if (e.key === "Escape") cancel();
    if (e.key === "Delete" || e.key === "Backspace") { e.preventDefault(); remove(); }
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "z") { e.preventDefault(); undo(); }
  });
  overlay.addEventListener("keyup", e => {
    if (e.key === "Shift" && drag) updateDrag(drag.last, false);
  });
  document.querySelectorAll("[data-plan-tool]").forEach(button => button.addEventListener("click", () => {
    selected = -1; selectedPoint = null; setMode(button.dataset.planTool); refreshList(); schedule();
  }));
  for (const [key, input] of Object.entries(fields)) input.addEventListener("change", () => {
    if (!ready || busy || loadingPlan || drag) { refreshDimensions(true); return; }
    input.value = G.clamp(Math.round(Number(input.value) || Number(input.min)), Number(input.min), Number(input.max));
    const s = shapes[selected];
    if (s && key in s) {
      const before = save(); s[key] = Number(input.value);
      if (total() > G.LIMITS.positions) { shapes = before.shapes; input.value = shapes[selected][key]; $("planHelp").textContent = `Limit: ${G.LIMITS.positions} planned positions.`; }
      else remember(before);
      refreshList(); schedule();
    }
  });
  for (const input of dimensionFields) {
    let discardChange = false;
    input.addEventListener("keydown", event => {
      if (event.key === "Enter") { event.preventDefault(); input.blur(); }
      if (event.key === "Escape") {
        event.preventDefault(); discardChange = true; refreshDimensions(true); input.blur(); discardChange = false;
      }
    });
    input.addEventListener("change", () => {
      if (discardChange || !ready || busy || loadingPlan || drag || selected < 0) { refreshDimensions(true); return; }
      const key = input.dataset.dimension;
      try {
        const original = shapes[selected];
        const next = G.editDimension(scan.geometry, original, key, Number(input.value));
        const nextCount = total() - G.pointCount(original) + G.pointCount(next);
        if (nextCount > G.LIMITS.positions) throw new Error(`Limit: ${G.LIMITS.positions} planned positions.`);
        G.validateRepeat({mode: $("planRepeatMode").value, count: Number($("planRepeatCount").value)}, nextCount);
        if (JSON.stringify(next) !== JSON.stringify(original)) { remember(save()); shapes[selected] = next; }
        refreshList(); refreshDimensions(true); schedule();
        if (key.startsWith("spacing")) {
          const actual = G.dimensions(scan.geometry, next)[key];
          $("planSafety").textContent = `Applied spacing ${dimensionValue(actual)} um; ${G.pointCount(next)} points, endpoints retained.`;
        }
      } catch (error) {
        refreshDimensions(true);
        $("planSafety").textContent = `Not applied: ${error.message}`;
      }
    });
  }
  $("planDelete").addEventListener("click", remove);
  $("planPagePrev").addEventListener("click", () => { if (!busy && ready) { positionPage--; refreshList(); } });
  $("planPageNext").addEventListener("click", () => { if (!busy && ready) { positionPage++; refreshList(); } });
  $("planPageNumber").addEventListener("change", () => {
    if (!busy && ready) { positionPage = Math.max(0, Math.round(Number($("planPageNumber").value) || 1) - 1); refreshList(); }
  });
  $("planSave").addEventListener("click", () => {
    if (!ready || busy || !shapes.length) return;
    try {
      const definition = {format: "delaylim-plan", version: 1, created_at: new Date().toISOString(),
        scan: {id: scan.id, filename: scan.filename, geometry: copy(scan.geometry),
          scanner: scan.scanner || "", scanner_calibration: scan.scanner_calibration || ""},
        shapes: copy(shapes), repeat: repeat(), settings: window.DELAYLIM_PLAN_SETTINGS?.() || null};
      G.loadDefinition(definition, scan);
      const url = URL.createObjectURL(new Blob([JSON.stringify(definition, null, 2)], {type: "application/json"}));
      const link = document.createElement("a");
      link.href = url; link.download = `${(scan.filename || "scan").replace(/\.[^.]+$/, "")}.plan.json`;
      link.click(); setTimeout(() => URL.revokeObjectURL(url), 1000);
      $("planSafety").textContent = "Plan exported. Measurement settings included for reference.";
    } catch (error) { $("planSafety").textContent = error.message; }
  });
  $("planLoad").addEventListener("click", () => { if (ready && !busy && !loadingPlan) $("planFile").click(); });
  $("planFile").addEventListener("change", async () => {
    const file = $("planFile").files[0];
    $("planFile").value = "";
    if (!file || !ready || busy || loadingPlan) return;
    const scanId = scan.id;
    loadingPlan = true;
    tools.disabled = true;
    $("planLoad").disabled = $("planSave").disabled = true;
    let message;
    try {
      if (file.size > 2 * 1024 * 1024) throw new Error("Plan file exceeds 2 MB.");
      const data = JSON.parse(await file.text());
      if (!ready || busy || scan.id !== scanId) throw new Error("Scan or acquisition state changed while loading. Try again when idle.");
      const loaded = G.loadDefinition(data, scan);
      cancel(); remember(save()); shapes = loaded.shapes; select(0); positionPage = 0;
      $("planRepeatMode").value = loaded.repeat.mode;
      $("planRepeatCount").value = loaded.repeat.count;
      latestProgress = null; $("planProgress").hidden = true;
      message = "Plan loaded. Current A/B, speed and readout settings unchanged.";
    } catch (error) { message = `Load plan: ${error.message}`; }
    finally {
      loadingPlan = false; tools.disabled = !ready || busy; refreshList(); schedule(); $("planSafety").textContent = message;
    }
  });
  for (const id of ["planRepeatMode", "planRepeatCount"]) $(id).addEventListener("input", () => {
    latestProgress = null; $("planProgress").hidden = true;
    refreshEstimate(); document.dispatchEvent(new Event("plan-changed"));
  });
  document.addEventListener("plan-timing-changed", refreshEstimate);
  $("planShowTip").addEventListener("click", showTip);
  $("planUndo").addEventListener("click", undo);
  $("planClear").addEventListener("click", () => {
    if (ready && !busy && shapes.length) {
      remember(save()); shapes = []; selected = -1; refreshList(); schedule();
      $("planSafety").textContent = "Plan cleared. Undo restores it.";
    }
  });
  preview.addEventListener("plan-before-refresh", event => {
    if (busy) { event.preventDefault(); return; }
  });
  preview.addEventListener("plan-image-loading", () => {
    tipRevision++; currentPosition = null;
    cancel(); ready = false; tools.disabled = true; refreshList();
    updateTipButton(); schedule();
  });
  preview.addEventListener("plan-image-ready", event => {
    const next = event.detail;
    const cleared = scan?.id !== next.id && shapes.length > 0 && !G.sameScanFrame(scan, next);
    const retained = scan?.id !== next.id && shapes.length > 0 && G.sameScanFrame(scan, next);
    if (scan?.id !== next.id && !G.sameScanFrame(scan, next)) { shapes = []; history = []; selected = -1; selectedPoint = null; }
    if (scan?.id !== next.id) currentPosition = null;
    scan = next; ready = !!scan.geometry; tools.disabled = !ready || busy;
    updateTipButton();
    $("planImageFrame").style.setProperty("--scan-aspect", scan.geometry ? scan.geometry.x_range_um / scan.geometry.y_range_um : scan.width / scan.height);
    if (!ready) $("planHelp").textContent = "Scan geometry is missing. Position editing is disabled.";
    else setMode(mode);
    refreshList(); schedule();
    if (retained) $("planSafety").textContent = "Plan retained: scan coordinates match. Move checks will use the new scan file.";
    if (cleared) $("planSafety").textContent = "Scan coordinates changed. Old plan cleared; draw a new plan before Acquire.";
  });
  new ResizeObserver(schedule).observe(image);
  new ResizeObserver(schedule).observe($("lineSpectrumPanel"));
  document.addEventListener("plan-execution-state", event => {
    if (busy === event.detail.busy) return;
    busy = event.detail.busy;
    if (busy) { latestProgress = null; $("planProgress").hidden = true; }
    if (busy) tipRevision++;
    updateTipButton();
    if (busy) cancel();
    tools.disabled = !ready || busy || loadingPlan;
    $("lineRefreshScan").disabled = busy;
    $("lineImageChannel").disabled = busy || !ready;
    refreshList();
  });
  window.DELAYLIM_GET_PLAN = () => {
    if (!ready || !shapes.length || loadingPlan) return null;
    try { return {scan_id: scan.id, image_channel: Number($("lineImageChannel").value) || 0,
      shapes: copy(shapes), point_count: total(), repeat: repeat()}; }
    catch (_) { return null; }
  };
  window.DELAYLIM_PLAN_ERROR = () => {
    try { repeat(); return "Load a scan and add at least one planned point."; }
    catch (error) { return error.message; }
  };
  document.addEventListener("plan-acquisition-progress", event => {
    const progress = event.detail;
    latestProgress = progress;
    $("planProgress").hidden = !progress.total;
    $("planProgress").max = Math.max(1, progress.total || 0);
    $("planProgress").value = progress.completed || 0;
    refreshEstimate();
    const position = progress.position;
    if (position && (position.x_um !== currentPosition?.x_um || position.y_um !== currentPosition?.y_um)) {
      currentPosition = position;
      schedule();
    }
    const message = `${progress.completed}/${progress.total} saved | ${progress.message || progress.phase}`;
    if ($("planXYStatus").textContent !== message) $("planXYStatus").textContent = message;
  });
  document.addEventListener("measurement-restored", event => {
    const context = event.detail;
    if (!context.scan?.geometry || !context.definition) return;
    const restored = G.loadDefinition(context.definition, context.scan);
    cancel(); history = []; scan = context.scan; shapes = restored.shapes;
    selectedPoint = null; positionPage = 0; ready = true;
    select(0);
    $("planRepeatMode").value = restored.repeat.mode;
    $("planRepeatCount").value = restored.repeat.count;
    tools.disabled = busy;
    $("planImageFrame").style.setProperty("--scan-aspect", scan.geometry.x_range_um / scan.geometry.y_range_um);
    refreshList(); schedule();
  });
  document.addEventListener("xy-readback-verified", event => {
    currentPosition = event.detail.position;
    $("planXYStatus").textContent = "XY position verified. No movement sent; press Acquire to start.";
    schedule();
  });
  refreshList();
})();
