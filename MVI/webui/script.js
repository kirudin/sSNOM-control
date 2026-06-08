const API = "http://127.0.0.1:8770";

const el = {
  armBtn: document.getElementById("armBtn"),
  startBtn: document.getElementById("startBtn"),
  stopBtn: document.getElementById("stopBtn"),
  hf2StateUrl: document.getElementById("hf2StateUrl"),
  hf2Signal: document.getElementById("hf2Signal"),
  hf2PollMs: document.getElementById("hf2PollMs"),
  pixelSampleMs: document.getElementById("pixelSampleMs"),
  statusLine: document.getElementById("statusLine"),
  pixelIndex: document.getElementById("pixelIndex"),
  pixelRow: document.getElementById("pixelRow"),
  fwdCount: document.getElementById("fwdCount"),
  bwdCount: document.getElementById("bwdCount"),
  debugBox: document.getElementById("debugBox"),
  titleFwd: document.getElementById("titleFwd"),
  titleBwd: document.getElementById("titleBwd"),
  canvasA: document.getElementById("canvasA"),
  canvasD: document.getElementById("canvasD"),
  canvasCountFwd: document.getElementById("canvasCountFwd"),
  canvasCountBwd: document.getElementById("canvasCountBwd"),
};

async function api(path, options = {}) {
  const res = await fetch(`${API}${path}`, options);
  const payload = await res.json();
  if (!res.ok) throw new Error(payload.error || `${res.status}`);
  return payload;
}

function clamp(v, lo, hi) {
  return Math.max(lo, Math.min(hi, v));
}

function drawImage(canvas, rows) {
  const ctx = canvas.getContext("2d");
  const h = canvas.height;
  const w = canvas.width;
  ctx.clearRect(0, 0, w, h);

  if (!Array.isArray(rows) || rows.length === 0) {
    ctx.fillStyle = "#eef4ff";
    ctx.fillRect(0, 0, w, h);
    return;
  }

  const yCount = rows.length;
  const xCount = Array.isArray(rows[0]) ? rows[0].length : 0;
  if (!xCount) return;

  let min = Number.POSITIVE_INFINITY;
  let max = Number.NEGATIVE_INFINITY;
  for (const line of rows) {
    for (const v of line) {
      const n = Number(v);
      if (Number.isFinite(n)) {
        if (n < min) min = n;
        if (n > max) max = n;
      }
    }
  }
  if (!Number.isFinite(min) || !Number.isFinite(max) || max <= min) {
    min = 0;
    max = 1;
  }

  const img = ctx.createImageData(xCount, yCount);
  let p = 0;
  for (let y = 0; y < yCount; y += 1) {
    const line = rows[y];
    for (let x = 0; x < xCount; x += 1) {
      const v = Number(line[x]);
      const a = Number.isFinite(v) ? (v - min) / (max - min) : 0;
      const g = Math.round(clamp(a, 0, 1) * 255);
      img.data[p++] = g;
      img.data[p++] = g;
      img.data[p++] = g;
      img.data[p++] = 255;
    }
  }

  const off = document.createElement("canvas");
  off.width = xCount;
  off.height = yCount;
  off.getContext("2d").putImageData(img, 0, 0);
  ctx.imageSmoothingEnabled = false;
  ctx.drawImage(off, 0, 0, w, h);
}

function drawLineCompare(canvas, data, title) {
  const ctx = canvas.getContext("2d");
  const w = canvas.width;
  const h = canvas.height;
  const pad = { left: 34, right: 12, top: 20, bottom: 26 };
  ctx.clearRect(0, 0, w, h);
  ctx.fillStyle = "#f7fbff";
  ctx.fillRect(0, 0, w, h);

  const mvi = Array.isArray(data?.mvi) ? data.mvi.map(Number) : [];
  const hf2 = Array.isArray(data?.hf2) ? data.hf2.map(Number) : [];
  const n = Math.max(mvi.length, hf2.length);
  if (n < 2) {
    ctx.fillStyle = "#7384a1";
    ctx.font = "13px Segoe UI, sans-serif";
    ctx.fillText("waiting for row data", 16, 28);
    return;
  }

  const x0 = pad.left;
  const x1 = w - pad.right;
  const y0 = pad.top;
  const y1 = h - pad.bottom;

  ctx.strokeStyle = "#d8e2f2";
  ctx.lineWidth = 1;
  for (let i = 0; i <= 4; i += 1) {
    const y = y0 + ((y1 - y0) * i) / 4;
    ctx.beginPath();
    ctx.moveTo(x0, y);
    ctx.lineTo(x1, y);
    ctx.stroke();
  }

  function plot(line, color, dash = []) {
    ctx.save();
    ctx.strokeStyle = color;
    ctx.lineWidth = 1.7;
    ctx.setLineDash(dash);
    ctx.beginPath();
    let started = false;
    for (let i = 0; i < line.length; i += 1) {
      const v = Number(line[i]);
      if (!Number.isFinite(v)) {
        started = false;
        continue;
      }
      const x = x0 + ((x1 - x0) * i) / Math.max(1, line.length - 1);
      const y = y1 - (y1 - y0) * clamp(v, 0, 1);
      if (!started) {
        ctx.moveTo(x, y);
        started = true;
      } else {
        ctx.lineTo(x, y);
      }
    }
    ctx.stroke();
    ctx.restore();
  }

  plot(mvi, "#111827");
  plot(hf2, "#2f73ff");

  ctx.fillStyle = "#172033";
  ctx.font = "12px Segoe UI, sans-serif";
  const corr = Number.isFinite(Number(data?.corr)) ? Number(data.corr).toFixed(3) : "--";
  const shift = Number.isFinite(Number(data?.shift)) ? `${data.shift}px` : "--";
  ctx.fillText(`${title} | corr ${corr} | shift ${shift}`, x0, 14);
  ctx.fillStyle = "#111827";
  ctx.fillText("MVI Topography", x0, h - 7);
  ctx.fillStyle = "#2f73ff";
  ctx.fillText("Demod R", x0 + 112, h - 7);
}

function updateState(payload) {
  const scan = payload.scan_info || {};
  const signalName = payload.hf2_source_label || payload.hf2_signal || "Companion signal";
  const debug = payload.debug || {};
  const countMax = (payload.counts || []).map((panel) =>
    Math.max(0, ...panel.flat().map((v) => Number(v) || 0))
  );
  el.titleFwd.textContent = `${signalName} FWD`;
  el.titleBwd.textContent = `${signalName} BWD`;
  el.statusLine.textContent =
    `state: ${payload.state} | rows: ${payload.rows_captured} | y: ${payload.y_current} | ` +
    `res: ${scan.resolution ?? "--"} | speed: ${scan.speed_lps ?? "--"} | ` +
    `${signalName}`;
  el.pixelIndex.textContent = Number.isFinite(Number(debug.pixel_index))
    ? String(Math.round(Number(debug.pixel_index)))
    : "--";
  el.pixelRow.textContent = Number.isFinite(Number(debug.pixel_rows))
    ? String(Math.max(0, Number(debug.pixel_rows) - 1))
    : "--";
  el.fwdCount.textContent = String(countMax[0] ?? 0);
  el.bwdCount.textContent = String(countMax[3] ?? 0);
  drawImage(el.canvasA, payload.images?.[0] || []);
  drawImage(el.canvasD, payload.images?.[3] || []);
  drawImage(el.canvasCountFwd, payload.counts?.[0] || []);
  drawImage(el.canvasCountBwd, payload.counts?.[3] || []);
  el.debugBox.textContent = JSON.stringify(
    {
      signal: signalName,
      hf2_signal: payload.hf2_signal,
      hf2_state_url: payload.hf2_state_url,
      pixel_mapping: {
        y_current: payload.y_current,
        hf2_poll_ms: payload.hf2_poll_interval_ms,
        pixel_sample_ms: payload.pixel_sample_interval_ms,
        count_max: countMax,
        segment: debug.pixel_segment_finished,
      },
      line_diagnostic: {
        row: payload.line_diagnostic?.row,
        fwd: {
          corr: payload.line_diagnostic?.fwd?.corr,
          shift: payload.line_diagnostic?.fwd?.shift,
        },
        bwd: {
          corr: payload.line_diagnostic?.bwd?.corr,
          shift: payload.line_diagnostic?.bwd?.shift,
        },
      },
      debug: payload.debug,
      last_error: payload.last_error,
    },
    null,
    2
  );
}

async function arm() {
  const body = JSON.stringify({
    hf2_state_url: el.hf2StateUrl.value.trim(),
    hf2_signal: el.hf2Signal.value.trim(),
    hf2_poll_interval_ms: Number(el.hf2PollMs.value),
    pixel_sample_interval_ms: Number(el.pixelSampleMs.value),
  });
  const payload = await api("/arm", { method: "POST", headers: { "Content-Type": "application/json" }, body });
  updateState(payload);
}

async function startCapture() {
  const payload = await api("/start", { method: "POST" });
  updateState(payload);
}

async function stopCapture() {
  const payload = await api("/stop", { method: "POST" });
  updateState(payload);
}

async function poll() {
  try {
    const payload = await api("/state");
    updateState(payload);
  } catch (e) {
    el.statusLine.textContent = `state: bridge offline (${e.message})`;
  } finally {
    setTimeout(poll, 250);
  }
}

el.armBtn.addEventListener("click", () => arm().catch((e) => alert(e.message)));
el.startBtn.addEventListener("click", () => startCapture().catch((e) => alert(e.message)));
el.stopBtn.addEventListener("click", () => stopCapture().catch((e) => alert(e.message)));

// Default mode: armed follow. If arm fails, user can retry from button.
arm().catch(() => {});
poll();
