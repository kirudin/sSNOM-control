(() => {
  const $ = id => document.getElementById(id);
  const G = window.PlanGeometry;
  const overlay = $("planOverlay");
  const image = $("lineImageCanvas");
  const preview = $("lineImagePreview");
  const tools = $("planTools");
  const fields = { count: $("planCount"), nx: $("planNx"), ny: $("planNy") };
  let scan = null, ready = false, shapes = [], selected = -1, mode = "point";
  let busy = false;
  let readingTip = false, tipRevision = 0;
  let selectedPoint = null, currentPosition = null;
  let drag = null, history = [], frame = 0;
  const copy = value => JSON.parse(JSON.stringify(value));
  const total = () => shapes.reduce((sum, s) => sum + G.pointCount(s), 0);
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
  const save = () => ({ shapes: copy(shapes), selected, selectedPoint });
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
  function refreshDimensions() {
    const output = $("planDimensions"), s = shapes[selected];
    output.hidden = !ready || !s;
    if (output.hidden) { output.textContent = ""; return; }
    const value = n => n.toFixed(3);
    const unit = "\u00b5m";
    const d = G.dimensions(scan.geometry, s);
    if (s.type === "line") {
      output.textContent = `Length ${value(d.length)} ${unit}\nSpacing ${value(d.spacing)} ${unit}`;
    } else if (s.type === "grid") {
      output.textContent = `Size ${value(d.width)} \u00d7 ${value(d.height)} ${unit}\nStep ${value(d.spacingX)} \u00d7 ${value(d.spacingY)} ${unit}`;
    } else {
      const xy = G.scannerPosition(scan.geometry, s.a.u, s.a.v);
      output.textContent = `X ${value(xy.x)} ${unit}\nY ${value(xy.y)} ${unit}`;
    }
    output.title = s.type === "point" ? "Scanner coordinates" : "Physical dimensions along the scan image axes. Spacing includes both endpoints; scan rotation preserves distances.";
  }
  function refreshList() {
    refreshDimensions();
    $("planSafety").textContent = "";
    $("planSummary").textContent = `${total()} positions | ${shapes.length} shapes`;
    $("planSelection").textContent = selectedPoint !== null
      ? `Selected: ${String(selectedPoint + 1).padStart(3, "0")}`
      : selected < 0 ? "No selection" : `${shapes[selected].type} ${selected + 1}`;
    $("planDelete").disabled = selected < 0;
    $("planUndo").disabled = history.length === 0;
    $("planClear").disabled = shapes.length === 0;
    const fragment = document.createDocumentFragment();
    let index = 0;
    for (const [shapeIndex, s] of shapes.entries()) {
      for (const p of G.points(s)) {
        index++;
        const positionIndex = index - 1;
        const xy = G.scannerPosition(scan.geometry, p.u, p.v);
        const row = document.createElement("button");
        row.type = "button";
        row.className = "plan-position";
        row.classList.toggle("selected", shapeIndex === selected);
        row.classList.toggle("move-target", positionIndex === selectedPoint);
        row.textContent = `${String(index).padStart(3, "0")}   ${xy.x.toFixed(3)}, ${xy.y.toFixed(3)} um`;
        row.title = `Scanner X, Y; ${s.type} ${shapeIndex + 1}`;
        row.disabled = !ready || busy;
        row.addEventListener("click", () => { select(shapeIndex); selectedPoint = positionIndex; refreshList(); schedule(); });
        fragment.append(row);
      }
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
    const showLabels = total() <= 100;
    let number = 0;
    shapes.forEach((s, index) => {
      const active = selected === index;
      const pts = G.points(s);
      ctx.strokeStyle = active ? "#ffe39a" : "#d7e7ff";
      ctx.lineWidth = active ? 1.6 : 1;
      if (s.b) {
        ctx.beginPath();
        pts.forEach((p, i) => i ? ctx.lineTo(x(p), y(p)) : ctx.moveTo(x(p), y(p)));
        ctx.stroke();
        if (s.type === "grid") {
          ctx.setLineDash([4, 4]);
          ctx.strokeRect(x(s.a), y(s.a), x(s.b) - x(s.a), y(s.b) - y(s.a));
          ctx.setLineDash([]);
        }
      }
      for (const p of pts) {
        number++;
        ctx.beginPath(); ctx.arc(x(p), y(p), active ? 4 : 3, 0, Math.PI * 2);
        ctx.fillStyle = active ? "rgba(255,195,83,.65)" : "rgba(66,138,236,.55)";
        ctx.fill(); ctx.stroke();
        if (showLabels) {
          const text = String(number);
          ctx.font = "11px sans-serif";
          const w = ctx.measureText(text).width;
          const tx = Math.min(rect.width - w - 5, Math.max(2, x(p) + 6));
          const ty = Math.max(13, y(p) - 5);
          ctx.fillStyle = "rgba(8,18,32,.8)"; ctx.fillRect(tx - 2, ty - 11, w + 4, 14);
          ctx.fillStyle = "#fff"; ctx.fillText(text, tx, ty);
        }
      }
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
      if (total() + G.pointCount(s) > 5000) { $("planHelp").textContent = "Limit: 5000 planned positions."; return; }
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
    if (prior) { shapes = prior.shapes; select(prior.selected); selectedPoint = prior.selectedPoint; refreshList(); schedule(); }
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
    input.value = G.clamp(Math.round(Number(input.value) || Number(input.min)), Number(input.min), Number(input.max));
    const s = shapes[selected];
    if (s && key in s) {
      const before = save(); s[key] = Number(input.value);
      if (total() > 5000) { shapes = before.shapes; input.value = shapes[selected][key]; $("planHelp").textContent = "Limit: 5000 planned positions."; }
      else remember(before);
      refreshList(); schedule();
    }
  });
  $("planDelete").addEventListener("click", remove);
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
    if (busy) tipRevision++;
    updateTipButton();
    if (busy) cancel();
    tools.disabled = !ready || busy;
    $("lineRefreshScan").disabled = busy;
    $("lineImageChannel").disabled = busy || !ready;
    refreshList();
  });
  window.DELAYLIM_GET_PLAN = () => ready && shapes.length
    ? {scan_id: scan.id, shapes: copy(shapes), point_count: total()} : null;
  document.addEventListener("plan-acquisition-progress", event => {
    const progress = event.detail;
    const position = progress.position;
    if (position && (position.x_um !== currentPosition?.x_um || position.y_um !== currentPosition?.y_um)) {
      currentPosition = position;
      schedule();
    }
    const message = `${progress.completed}/${progress.total} saved | ${progress.message || progress.phase}`;
    if ($("planXYStatus").textContent !== message) $("planXYStatus").textContent = message;
  });
  document.addEventListener("xy-readback-verified", event => {
    currentPosition = event.detail.position;
    $("planXYStatus").textContent = "XY position verified. No movement sent; press Acquire to start.";
    schedule();
  });
  refreshList();
})();
