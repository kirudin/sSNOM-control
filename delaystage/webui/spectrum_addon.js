(() => {
  const API_BASE = window.DELAYLIM_API_BASE || "http://127.0.0.1:8765";
  const DEFAULT_READOUT_CHANNELS = "Topography\nAmplitude FWD\nPhase FWD";
  const READOUT_STORAGE_KEY = "delaylim-spectrum-readout-channels-v2";
  const ACQUISITION_STATUS_POLL_INTERVAL_MS = 250;
  const COLORS = ["#ef4444", "#2563eb", "#16a34a", "#111827", "#f59e0b", "#7c3aed", "#0891b2", "#db2777"];
  const state = {
    connected: false,
    safety: null,
    checkingSafety: false,
    starting: false,
    xyBusy: false,
    running: false,
    planRequest: null,
    planAfter: 0,
    planRecovering: false,
    recovering: false,
    recoveredJob: null,
    recoveredContext: false,
    serverId: null,
    syncRetry: null,
    pollingStatus: false,
    statusEpoch: 0,
    runTimer: null,
    statusTimer: null,
    runStartMs: 0,
    activeCurves: [],
    curves: [],
    runCounter: 0,
    saveContext: null,
    samplingEstimate: null,
    channelColorMap: {},
    selectedChannels: [],
    knownChannels: [],
    hiddenRunIds: new Set(),
    plotDomain: null,
    plotBox: { left: 56, top: 28, width: 900, height: 292 },
    plotRenderQueued: false,
    crosshairRenderQueued: false,
    crosshairPointer: null,
    savgolCoeffCache: new Map(),
    readoutSaveTimer: null,
    validation: {
      status: "idle",
      channels: [],
      results: [],
      message: "",
    },
  };

  const el = {
    pointTab: document.getElementById("pointSpectrumTab"),
    lineTab: document.getElementById("lineSpectrumTab"),
    connect: document.getElementById("spectrumConnectButton"),
    release: document.getElementById("spectrumReleaseButton"),
    validate: document.getElementById("spectrumValidateButton"),
    acquire: document.getElementById("spectrumAcquireButton"),
    stop: document.getElementById("spectrumStopButton"),
    exportCsv: document.getElementById("spectrumExportButton"),
    normalize: document.getElementById("spectrumNormalizeToggle"),
    offset: document.getElementById("spectrumOffsetToggle"),
    offsetRange: document.getElementById("spectrumOffsetRange"),
    offsetValue: document.getElementById("spectrumOffsetValue"),
    alphaRange: document.getElementById("spectrumAlphaRange"),
    alphaValue: document.getElementById("spectrumAlphaValue"),
    lineWidthRange: document.getElementById("spectrumLineWidthRange"),
    lineWidthValue: document.getElementById("spectrumLineWidthValue"),
    savgolWindowRange: document.getElementById("spectrumSavgolWindowRange"),
    savgolWindowValue: document.getElementById("spectrumSavgolWindowValue"),
    savgolOrderRange: document.getElementById("spectrumSavgolOrderRange"),
    savgolOrderValue: document.getElementById("spectrumSavgolOrderValue"),
    connectionDot: document.getElementById("spectrumConnectionDot"),
    connectionText: document.getElementById("spectrumConnectionText"),
    connectionDetail: document.getElementById("spectrumConnectionDetail"),
    channel: document.getElementById("spectrumChannelInput"),
    validationList: document.getElementById("spectrumValidationList"),
    points: document.getElementById("spectrumPointsInput"),
    dwell: document.getElementById("spectrumDwellValue"),
    runTitle: document.getElementById("spectrumRunTitle"),
    runMeta: document.getElementById("spectrumRunMeta"),
    svg: document.getElementById("spectrumSvg"),
    grid: document.getElementById("spectrumGrid"),
    axes: document.getElementById("spectrumAxes"),
    labels: document.getElementById("spectrumAxisLabels"),
    paths: document.getElementById("spectrumPaths"),
    crosshair: document.getElementById("spectrumCrosshair"),
    curveList: document.getElementById("spectrumCurveList"),
    a: document.getElementById("targetAInput"),
    b: document.getElementById("targetBInput"),
    velocity: document.getElementById("velocityInput"),
    accel: document.getElementById("accelInput"),
    timeZero: document.getElementById("timeZeroInput"),
    umPerPs: document.getElementById("umPerPsInput"),
    delaySign: document.getElementById("delaySignInput"),
    currentMm: document.getElementById("currentMmValue"),
  };

  const measurementTabs = [el.pointTab, el.lineTab].filter(Boolean);

  function selectMeasurementTab(activeTab) {
    if (!activeTab || activeTab.disabled) return;
    measurementTabs.forEach((tab) => {
      const selected = tab === activeTab;
      tab.classList.toggle("active", selected);
      tab.setAttribute("aria-selected", String(selected));
      tab.tabIndex = selected ? 0 : -1;
      const panel = document.getElementById(tab.getAttribute("aria-controls"));
      if (panel) panel.hidden = !selected;
    });
    if (activeTab === el.lineTab) activeTab.dispatchEvent(new Event("line-spectrum-opened"));
    renderConnection();
    if (activeTab === el.pointTab) schedulePlotRender();
  }

  function parseNumber(value, fallback = 0) {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : fallback;
  }

  function clamp(value, min, max) {
    return Math.min(Math.max(value, min), max);
  }

  function formatNumber(value, digits = 3) {
    if (!Number.isFinite(value)) return "--";
    return value.toFixed(digits);
  }

  function parseChannels(value) {
    const channels = String(value || "")
      .split(/[\n,;]+/)
      .map((channel) => channel.trim())
      .filter(Boolean);
    return [...new Set(channels)].slice(0, 8);
  }

  function loadStoredReadoutChannels() {
    if (el.channel) el.channel.value = DEFAULT_READOUT_CHANNELS;
    try {
      const saved = localStorage.getItem(READOUT_STORAGE_KEY);
      if (saved && el.channel) el.channel.value = saved;
    } catch (_error) {
      // Ignore storage failures; readout validation still works normally.
    }
  }

  function saveReadoutChannels() {
    clearTimeout(state.readoutSaveTimer);
    state.readoutSaveTimer = null;
    try {
      localStorage.setItem(READOUT_STORAGE_KEY, el.channel?.value || "");
    } catch (_error) {
      // Ignore storage failures.
    }
  }

  function scheduleReadoutSave() {
    clearTimeout(state.readoutSaveTimer);
    state.readoutSaveTimer = setTimeout(saveReadoutChannels, 250);
  }

  function getOffsetPercent() {
    return clamp(parseNumber(el.offsetRange?.value, 18), 0, 100);
  }

  function getBaseAlpha() {
    return clamp(parseNumber(el.alphaRange?.value, 100), 25, 100) / 100;
  }

  function getLineWidth() {
    return clamp(parseNumber(el.lineWidthRange?.value, 2.3), 0.8, 5);
  }

  function getSavgolSettings(pointCount = Infinity) {
    let windowSize = Math.round(parseNumber(el.savgolWindowRange?.value, 5));
    windowSize = clamp(windowSize, 3, 31);
    if (windowSize % 2 === 0) windowSize += 1;
    if (Number.isFinite(pointCount) && pointCount >= 3) {
      windowSize = Math.min(windowSize, pointCount % 2 === 0 ? pointCount - 1 : pointCount);
    }
    windowSize = Math.max(windowSize, 3);
    let order = Math.round(parseNumber(el.savgolOrderRange?.value, 2));
    order = clamp(order, 0, Math.max(windowSize - 1, 0));
    return { windowSize, order };
  }

  function invertMatrix(matrix) {
    const size = matrix.length;
    const augmented = matrix.map((row, rowIndex) => [
      ...row,
      ...Array.from({ length: size }, (_, colIndex) => (rowIndex === colIndex ? 1 : 0)),
    ]);

    for (let pivotIndex = 0; pivotIndex < size; pivotIndex += 1) {
      let bestRow = pivotIndex;
      for (let row = pivotIndex + 1; row < size; row += 1) {
        if (Math.abs(augmented[row][pivotIndex]) > Math.abs(augmented[bestRow][pivotIndex])) {
          bestRow = row;
        }
      }
      if (Math.abs(augmented[bestRow][pivotIndex]) < 1e-12) return null;
      if (bestRow !== pivotIndex) {
        const tmp = augmented[pivotIndex];
        augmented[pivotIndex] = augmented[bestRow];
        augmented[bestRow] = tmp;
      }

      const pivot = augmented[pivotIndex][pivotIndex];
      for (let col = 0; col < size * 2; col += 1) augmented[pivotIndex][col] /= pivot;
      for (let row = 0; row < size; row += 1) {
        if (row === pivotIndex) continue;
        const factor = augmented[row][pivotIndex];
        for (let col = 0; col < size * 2; col += 1) {
          augmented[row][col] -= factor * augmented[pivotIndex][col];
        }
      }
    }

    return augmented.map((row) => row.slice(size));
  }

  function getSavgolCoefficients(windowSize, order) {
    const cacheKey = `${windowSize}:${order}`;
    if (state.savgolCoeffCache.has(cacheKey)) {
      return state.savgolCoeffCache.get(cacheKey);
    }

    const half = Math.floor(windowSize / 2);
    const offsets = Array.from({ length: windowSize }, (_, index) => index - half);
    const terms = order + 1;
    const normal = Array.from({ length: terms }, () => Array.from({ length: terms }, () => 0));

    for (let row = 0; row < terms; row += 1) {
      for (let col = 0; col < terms; col += 1) {
        normal[row][col] = offsets.reduce((sum, x) => sum + (x ** (row + col)), 0);
      }
    }

    const inverse = invertMatrix(normal);
    if (!inverse) return null;
    const coeffs = offsets.map((x) => {
      let coeff = 0;
      for (let term = 0; term < terms; term += 1) {
        coeff += inverse[0][term] * (x ** term);
      }
      return coeff;
    });
    state.savgolCoeffCache.set(cacheKey, coeffs);
    return coeffs;
  }

  function getChannelColor(channel) {
    const key = String(channel || "").trim().toLowerCase();
    if (!key) return COLORS[0];
    if (!state.channelColorMap[key]) {
      const used = Object.keys(state.channelColorMap).length;
      state.channelColorMap[key] = COLORS[used % COLORS.length];
    }
    return state.channelColorMap[key];
  }

  function channelAxis(channel) {
    const normalized = String(channel || "").trim().toLowerCase();
    return /\b(phase|phi|theta)\b|\u03c6|\u03b8/.test(normalized) ? "phase" : "amp";
  }

  function formatDurationMs(value) {
    if (!Number.isFinite(value)) return "-- ms";
    if (value >= 1000) return `${(value / 1000).toFixed(3)} s`;
    if (value >= 10) return `${value.toFixed(1)} ms`;
    return `${value.toFixed(2)} ms`;
  }

  async function apiRequest(path, method = "GET", body = null) {
    const init = { method, cache: "no-store" };
    if (path.startsWith("/spectrum/status") || path === "/spectrum/stop_acquire") init.signal = AbortSignal.timeout(5000);
    if (path.startsWith("/spectrum/recovery")) init.signal = AbortSignal.timeout(5000);
    if (path === "/spectrum/xy_verify") init.signal = AbortSignal.timeout(10000);
    if (body !== null) {
      init.headers = { "Content-Type": "application/json" };
      init.body = JSON.stringify(body);
    }
    const response = await fetch(`${API_BASE}${path}`, init);
    const payload = await response.json();
    if (!response.ok || payload.ok === false) {
      const error = new Error(payload.error || `HTTP ${response.status}`);
      error.status = response.status;
      throw error;
    }
    if (payload.acquisition && Object.hasOwn(payload.acquisition, "sampling_estimate")) {
      const next = payload.acquisition.sampling_estimate;
      const previous = state.samplingEstimate;
      if (next?.cycle_s !== previous?.cycle_s || !sameChannels(next?.channels || [], previous?.channels || [])) {
        state.samplingEstimate = next;
        renderPlotControls();
      }
    }
    return payload;
  }

  function sameChannels(a, b) {
    return a.length === b.length && a.every((channel, index) => channel === b[index]);
  }

  function spectrumDisplayName(saved, fallback = "MVI save pending") {
    const rawName = String(saved?.filename || saved?.path || saved?.next_filename || "");
    const match = rawName.match(/(?:^|[_-])spectrum[_-]?(\d+)/i);
    if (match) return `Spectrum ${match[1]}`;
    if (!rawName) return fallback;
    return rawName.split(/[\\/]/).pop();
  }

  function formatPointCount(actual, requested = actual) {
    const actualCount = Math.max(Number(actual || 0), 0);
    const requestedCount = Math.max(Number(requested || actualCount || 0), 0);
    if (!requestedCount || actualCount === requestedCount) return `${actualCount} pts`;
    return `${actualCount}/${requestedCount} pts`;
  }

  function getGroupedRuns() {
    const groups = [];
    state.curves.forEach((curve) => {
      let group = groups.find((entry) => entry.runId === curve.runId);
      if (!group) {
        group = {
          runId: curve.runId,
          runName: curve.runName || curve.name,
          createdAt: curve.createdAt,
          saved: curve.saved || null,
          saveError: curve.saveError || "",
          pointCount: curve.pointCount || curve.points?.length || 0,
          requestedPointCount: curve.requestedPointCount || curve.settings?.points || curve.pointCount || curve.points?.length || 0,
          sampleCount: curve.sampleCount || 0,
          curves: [],
        };
        groups.push(group);
      }
      if (curve.saved && !group.saved) group.saved = curve.saved;
      if (curve.saveError && !group.saveError) group.saveError = curve.saveError;
      group.pointCount = Math.max(group.pointCount || 0, curve.pointCount || curve.points?.length || 0);
      group.requestedPointCount = Math.max(group.requestedPointCount || 0, curve.requestedPointCount || curve.settings?.points || 0);
      group.sampleCount = Math.max(group.sampleCount || 0, curve.sampleCount || 0);
      group.curves.push(curve);
    });
    return groups;
  }

  function getAvailableChannels() {
    return [...new Set(state.curves.map((curve) => curve.channel))];
  }

  function syncSelectedChannels() {
    const available = getAvailableChannels();
    const newChannels = available.filter((channel) => !state.knownChannels.includes(channel));
    state.selectedChannels = state.selectedChannels.filter((channel) => available.includes(channel));
    newChannels.forEach((channel) => {
      if (!state.selectedChannels.includes(channel)) state.selectedChannels.push(channel);
    });
    state.knownChannels = available;
  }

  function channelIsSelected(channel) {
    return state.selectedChannels.includes(channel);
  }

  function runIsVisible(runId) {
    return !state.hiddenRunIds.has(String(runId));
  }

  async function refreshSaveContext() {
    if (!state.connected) {
      state.saveContext = null;
      return;
    }
    try {
      const payload = await apiRequest("/spectrum/save_context");
      state.saveContext = payload.save_context || null;
    } catch (_error) {
      state.saveContext = null;
    }
  }

  async function openDataFolder() {
    const button = document.getElementById("spectrumOpenFolder");
    const status = document.getElementById("spectrumFolderStatus");
    button.disabled = true;
    status.hidden = false;
    status.textContent = "Opening data folder...";
    try {
      const result = await apiRequest("/spectrum/open_data_folder", "POST", {scope: "current"});
      status.textContent = "Data folder opened.";
      button.title = result.folder.path;
    } catch (error) {
      status.textContent = `Cannot open folder: ${error.message}`;
    } finally {
      button.disabled = false;
    }
  }

  function renderPlotFrame() {
    renderPlotControls();
    renderPlot();
  }

  function schedulePlotRender() {
    if (state.plotRenderQueued) return;
    state.plotRenderQueued = true;
    requestAnimationFrame(() => {
      state.plotRenderQueued = false;
      renderPlotFrame();
    });
  }

  function invalidateValidation() {
    renderPlotControls();
    scheduleReadoutSave();
    state.validation = {
      status: "idle",
      channels: [],
      results: [],
      message: "Channels not validated.",
    };
    renderValidation();
  }

  function getDelaySettings() {
    const a = Math.round(parseNumber(el.a?.value, 40000));
    const b = Math.round(parseNumber(el.b?.value, 60000));
    const current = Number.isFinite(window.DELAYLIM_CURRENT_POS_UM)
      ? Number(window.DELAYLIM_CURRENT_POS_UM)
      : parseNumber(el.currentMm?.textContent, a / 1000) * 1000;
    const startFromA = Math.abs(current - a) <= Math.abs(current - b);
    const start = startFromA ? a : b;
    const end = startFromA ? b : a;
    return {
      a,
      b,
      start,
      end,
      direction: startFromA ? "A -> B" : "B -> A",
      velocity: Math.max(parseNumber(el.velocity?.value, 10000), 1),
      accel: Math.max(parseNumber(el.accel?.value, 100), 1),
      timeZero: parseNumber(el.timeZero?.value, 30000),
      umPerPs: Math.max(parseNumber(el.umPerPs?.value, 150), 1),
      delaySign: parseNumber(el.delaySign?.value, 1) < 0 ? -1 : 1,
      points: clamp(Math.round(parseNumber(el.points?.value, 240)), 10, 2000),
      channels: parseChannels(el.channel?.value || "Topography"),
    };
  }

  function getMotionProfile(settings) {
    const distance = Math.abs(settings.end - settings.start);
    const tAcc = Math.max(settings.accel / 1000, 0.001);
    const velocity = Math.max(settings.velocity, 1);
    const accelRate = velocity / tAcc;
    const fullRampDistance = velocity * tAcc;
    if (distance <= fullRampDistance) {
      const triAcc = Math.sqrt(distance / accelRate);
      return { distance, tAcc: triAcc, tCruise: 0, tTotal: triAcc * 2 };
    }
    const tCruise = (distance - fullRampDistance) / velocity;
    return { distance, tAcc, tCruise, tTotal: (tAcc * 2) + tCruise };
  }

  window.DELAYLIM_PLAN_SETTINGS = () => {
    const settings = getDelaySettings();
    return {...settings, expected_time_s: getMotionProfile(settings).tTotal};
  };

  function posToDelayPs(pos, settings) {
    return settings.delaySign * (pos - settings.timeZero) / settings.umPerPs;
  }

  function makeTestCurve(settings, channelIndex = 0) {
    const points = [];
    const count = settings.points;
    const phase = channelIndex * 0.85;
    const amplitude = 1 - (channelIndex * 0.08);
    const baseline = channelIndex * 0.035;
    for (let i = 0; i < count; i += 1) {
      const t = count <= 1 ? 0 : i / (count - 1);
      const pos = settings.start + ((settings.end - settings.start) * t);
      const x = posToDelayPs(pos, settings);
      const center = 0;
      const width = Math.max(Math.abs(posToDelayPs(settings.end, settings) - posToDelayPs(settings.start, settings)) / 5, 0.8);
      const envelope = Math.exp(-((x - center) ** 2) / (2 * width ** 2));
      const ripple = 0.08 * Math.sin((t * Math.PI * 8) + phase + (Date.now() % 1000) / 1000);
      const noise = (Math.random() - 0.5) * 0.025;
      points.push({
        x,
        y: (envelope * amplitude) + baseline + ripple + noise,
        pos,
      });
    }
    return points;
  }

  function normalizePoints(points) {
    const ys = points.map((point) => point.y);
    const min = Math.min(...ys);
    const max = Math.max(...ys);
    const range = Math.max(max - min, 1e-12);
    return points.map((point) => ({ ...point, y: (point.y - min) / range }));
  }

  function getVisibleCurves() {
    syncSelectedChannels();
    const curves = state.curves.filter((curve) => channelIsSelected(curve.channel) && runIsVisible(curve.runId));
    if (state.activeCurves.length > 0) {
      curves.unshift(...state.activeCurves.filter((curve) => channelIsSelected(curve.channel)));
    }
    return curves;
  }

  function getDisplayCurves() {
    const normalize = Boolean(el.normalize?.checked);
    const offset = Boolean(el.offset?.checked);
    const curves = getVisibleCurves().map((curve) => {
      const points = normalize ? normalizePoints(curve.points) : curve.points.map((point) => ({ ...point }));
      return { ...curve, axis: curve.axis || channelAxis(curve.channel), points };
    });

    const runIds = [...new Set(curves.map((curve) => curve.runId || curve.id))];
    // All channels from one acquisition share the same offset index; units remain separate.
    if (offset) {
      for (const axis of ["amp", "phase"]) {
        const axisCurves = curves.filter(curve => curve.axis === axis);
        const values = axisCurves.flatMap(curve => curve.points.map(p => p.y)).filter(Number.isFinite);
        const span = values.length ? Math.max(...values) - Math.min(...values) : 1;
        const step = Math.max(span, 1e-12) * getOffsetPercent() / 100;
        axisCurves.forEach(curve => {
          const index = runIds.indexOf(curve.runId || curve.id);
          curve.points.forEach(point => { point.y += index * step; });
        });
      }
    }
    const baseAlpha = getBaseAlpha();
    return curves.map((curve) => {
      const runIndex = Math.max(runIds.indexOf(curve.runId || curve.id), 0);
      const runAlpha = clamp(baseAlpha - (runIndex * 0.12), 0.22, 1);
      return { ...curve, alpha: runAlpha };
    });
  }

  function getDomains(curves) {
    const all = curves.flatMap((curve) => curve.points);
    if (all.length === 0) {
      return {
        xMin: -10,
        xMax: 10,
        amp: { yMin: 0, yMax: 1 },
        phase: { yMin: -180, yMax: 180 },
        hasAmp: true,
        hasPhase: false,
      };
    }
    const xs = all.map((point) => point.x);
    let xMin = Math.min(...xs);
    let xMax = Math.max(...xs);
    if (Math.abs(xMax - xMin) < 1e-9) {
      xMin -= 1;
      xMax += 1;
    }
    const ampValues = [];
    const phaseValues = [];
    curves.forEach((curve) => {
      const target = (curve.axis || channelAxis(curve.channel)) === "phase" ? phaseValues : ampValues;
      curve.points.forEach((point) => {
        if (Number.isFinite(point.y)) target.push(point.y);
      });
    });
    const buildY = (values, fallbackMin, fallbackMax) => {
      if (values.length === 0) return { yMin: fallbackMin, yMax: fallbackMax };
      let yMin = Math.min(...values);
      let yMax = Math.max(...values);
      if (Math.abs(yMax - yMin) < 1e-9) {
        yMin -= 0.5;
        yMax += 0.5;
      }
      const yPad = (yMax - yMin) * 0.12;
      return { yMin: yMin - yPad, yMax: yMax + yPad };
    };
    return {
      xMin,
      xMax,
      amp: buildY(ampValues, 0, 1),
      phase: buildY(phaseValues, -180, 180),
      hasAmp: ampValues.length > 0,
      hasPhase: phaseValues.length > 0,
    };
  }

  function scaleYForDomain(plot, yDomain) {
    return (y) => plot.top + plot.height - ((y - yDomain.yMin) / (yDomain.yMax - yDomain.yMin)) * plot.height;
  }

  function formatYAxisTick(value, span) {
    const absSpan = Math.abs(span);
    if (absSpan >= 100) return formatNumber(value, 0);
    if (absSpan >= 10) return formatNumber(value, 1);
    return formatNumber(value, 2);
  }

  function renderConnection() {
    const planning = el.lineTab?.getAttribute("aria-selected") === "true";
    document.dispatchEvent(new CustomEvent("plan-execution-state", { detail: { busy: state.running || state.starting || state.xyBusy } }));
    if (el.connectionText) el.connectionText.textContent = state.connected ? "Ready" : "Disconnected";
    if (el.connectionDetail) {
      if (!state.connected) {
        el.connectionDetail.textContent = "VistaScan bridge not attached";
      } else if (state.saveContext?.next_filename) {
        el.connectionDetail.textContent = `Next: ${spectrumDisplayName({ next_filename: state.saveContext.next_filename }, state.saveContext.next_filename)}`;
      } else {
        el.connectionDetail.textContent = "VistaScan add-on attached";
      }
    }
    if (el.connectionDot) {
      el.connectionDot.className = `status-dot ${state.connected ? "connected" : ""}`;
    }
    if (el.acquire) {
      const blocked = !state.connected ? "Connect the MVI add-on first."
        : state.running ? "Acquisition is running."
        : state.starting ? "Preparing acquisition."
        : state.xyBusy ? "XY operation is running."
        : state.checkingSafety ? "Checking VistaScan state."
        : state.safety?.allowed === false ? state.safety.reason || "Safety status is unavailable."
        : planning && !window.DELAYLIM_GET_PLAN?.() ? window.DELAYLIM_PLAN_ERROR?.() || "Load a scan and add at least one planned point." : "";
      el.acquire.disabled = !!blocked;
      el.acquire.title = blocked ? `Acquire blocked: ${blocked}` : planning
        ? "Acquire a spectrum at every planned position in numbered order" : "Acquire at the current scanner position";
    }
    if (el.stop) {
      el.stop.disabled = !state.running && !state.xyBusy;
      el.stop.title = state.xyBusy ? "Cancel pending work. An already dispatched XY move may still complete; use VistaScan/hardware controls if needed." : "Stop acquisition and confirm delay stage stop";
    }
    if (el.release) el.release.disabled = !state.connected || state.running || state.starting || state.xyBusy;
    if (el.connect) el.connect.disabled = state.running || state.starting || state.xyBusy || state.checkingSafety;
    if (el.validate) el.validate.disabled = !state.connected || state.running || state.starting || state.xyBusy;
    if (el.channel) el.channel.disabled = state.running || state.starting || state.xyBusy;
    if (el.points) el.points.disabled = state.running || state.starting || state.xyBusy;
    const readyButton = document.getElementById("spectrumCheckSafety");
    const readyLed = document.getElementById("spectrumMapReadyLed");
    const waiting = state.checkingSafety || state.running || state.starting || state.xyBusy;
    const ready = state.connected && state.safety?.allowed === true && !!window.DELAYLIM_GET_PLAN?.();
    const blocked = state.connected && state.safety?.allowed === false;
    if (readyLed) readyLed.className = `status-dot${waiting ? " pending" : blocked ? " offline" : ready ? " connected" : ""}`;
    if (readyButton) {
      readyButton.disabled = waiting;
      readyButton.dataset.state = waiting ? "checking" : blocked ? "blocked" : ready ? "ready" : "unknown";
      readyButton.title = waiting ? "Checking or executing."
        : !state.connected ? "MVI connection not confirmed. Click to refresh readiness."
        : blocked ? `Not ready: ${state.safety.reason || "Safety state unknown"}. Click to recheck; an XY lock is released only after stable readback. No movement is sent.`
        : !ready ? "Load a scan and add a plan. Click to refresh scan readiness."
        : "Plan ready at last check. Click to recheck; safety and geometry are checked again before Acquire.";
      readyButton.setAttribute("aria-label", `Ready to map: ${readyButton.dataset.state}. Recheck readiness`);
    }
  }

  async function checkSafety({ recoverXY = false, restoreFinished = false } = {}) {
    if (state.checkingSafety || (recoverXY && (state.running || state.starting || state.xyBusy))) return false;
    state.checkingSafety = true;
    const label = document.getElementById("spectrumSafetyStatus");
    const button = document.getElementById("spectrumCheckSafety");
    button.disabled = true;
    label.textContent = "Checking VistaScan scan status...";
    renderConnection();
    try {
      const status = await apiRequest("/spectrum/status?plan_after=0");
      state.connected = Boolean(status.spectrum?.connected);
      if ((!state.running || state.recovering) && await attachMeasurement(status.acquisition, restoreFinished)) return false;
      async function readSafety() {
        const response = await fetch(`${API_BASE}/spectrum/safety`, { cache: "no-store", signal: AbortSignal.timeout(2500) });
        const payload = await response.json();
        if (!response.ok || !payload.safety) throw new Error(response.status === 404
          ? "Safety API unavailable. Restart the API after scanning/measurement has stopped."
          : payload.error || "Safety status unavailable.");
        return payload.safety;
      }
      state.safety = await readSafety();
      let verified = false;
      // Only an explicit readiness click may release the latch, never startup or Acquire.
      if (recoverXY && state.connected && state.safety.xy_unconfirmed && state.safety.scanning === false &&
          !state.safety.xy_running && !state.safety.acquiring && !state.safety.stop_unconfirmed && !status.acquisition?.plan?.running) {
        label.textContent = "Verifying stable XY position; no motion will be sent...";
        const result = await apiRequest("/spectrum/xy_verify", "POST", {confirm: true});
        if (result.xy?.phase !== "verified") throw new Error("Stable XY position could not be verified.");
        document.dispatchEvent(new CustomEvent("xy-readback-verified", {detail: result.xy}));
        state.safety = await readSafety();
        verified = true;
        if (state.validation.status === "error") {
          state.validation = {status: "idle", channels: [], results: [], message: "Channels not validated."};
          renderValidation();
        }
      }
      label.textContent = state.safety.allowed
        ? verified ? "XY verified; lock released. Press Acquire to start." : "VistaScan idle at last check. Rechecked before Acquire."
        : `Blocked: ${state.safety.reason}`;
      return !!state.safety.allowed;
    } catch (error) {
      state.safety = { allowed: false, reason: error.message };
      label.textContent = `Blocked: ${error.message}`;
      if (restoreFinished) {
        clearTimeout(state.syncRetry);
        state.syncRetry = setTimeout(() => checkSafety({restoreFinished: true}), 2000);
      }
      return false;
    } finally {
      state.checkingSafety = false; button.disabled = false; renderConnection();
    }
  }

  function renderValidation() {
    if (!el.validationList) return;
    const { status, results, message } = state.validation;
    if (status === "idle") {
      el.validationList.innerHTML = `<p class="preset-empty">${message || "Channels not validated."}</p>`;
      return;
    }
    if (status === "checking") {
      el.validationList.innerHTML = `<p class="preset-empty">Validating channels...</p>`;
      return;
    }
    if (status === "error") {
      el.validationList.innerHTML = `<p class="spectrum-channel-status fail">${message || "Validation failed."}</p>`;
      return;
    }
    el.validationList.innerHTML = results
      .map((item) => `
        <div class="spectrum-channel-status ${item.ok ? "ok" : "fail"}">
          <strong>${item.channel}</strong>
          <span>${item.ok ? `OK | ${formatNumber(item.value, 6)}` : item.error}</span>
        </div>
      `)
      .join("");
  }

  function svgLine(x1, y1, x2, y2) {
    return `<line x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}"></line>`;
  }

  function svgText(x, y, text, anchor = "start", className = "") {
    const classAttr = className ? ` class="${className}"` : "";
    return `<text${classAttr} x="${x}" y="${y}" text-anchor="${anchor}">${text}</text>`;
  }

  function pointsToPath(points, scaleX, scaleY) {
    if (points.length === 0) return "";
    return points
      .map((point, index) => `${index === 0 ? "M" : "L"} ${scaleX(point.x).toFixed(2)} ${scaleY(point.y).toFixed(2)}`)
      .join(" ");
  }

  function pointsToDotPath(points, scaleX, scaleY, radius = 2.2) {
    if (points.length === 0) return "";
    const r = Math.max(radius, 0.5);
    return points
      .map((point) => {
        const x = scaleX(point.x).toFixed(2);
        const y = scaleY(point.y).toFixed(2);
        return `M ${x} ${y} m -${r} 0 a ${r} ${r} 0 1 0 ${r * 2} 0 a ${r} ${r} 0 1 0 -${r * 2} 0`;
      })
      .join(" ");
  }

  function savgolSmoothPoints(points) {
    if (points.length < 3) return points.map((point) => ({ ...point }));
    const { windowSize, order } = getSavgolSettings(points.length);
    if (points.length < windowSize) return points.map((point) => ({ ...point }));
    const coeffs = getSavgolCoefficients(windowSize, order);
    if (!coeffs) return points.map((point) => ({ ...point }));
    const half = Math.floor(windowSize / 2);
    return points.map((point, index) => {
      if (index < half || index > points.length - half - 1) return { ...point };
      const y = coeffs.reduce((sum, coeff, offset) => {
        return sum + coeff * points[index + offset - half].y;
      }, 0);
      return { ...point, y };
    });
  }

  function renderPlot() {
    const plot = state.plotBox;
    const curves = getDisplayCurves();
    const domain = getDomains(curves);
    plot.width = domain.hasAmp && domain.hasPhase ? 860 : 900;
    el.svg?.querySelector(".spectrum-plot-bg")?.setAttribute("width", plot.width);
    state.plotDomain = domain;
    const lineWidth = getLineWidth();
    const scaleX = (x) => plot.left + ((x - domain.xMin) / (domain.xMax - domain.xMin)) * plot.width;
    const scaleAmpY = scaleYForDomain(plot, domain.amp);
    const scalePhaseY = scaleYForDomain(plot, domain.phase);
    const hasDualAxis = domain.hasAmp && domain.hasPhase;

    if (el.grid) {
      const lines = [];
      for (let i = 0; i <= 5; i += 1) {
        const x = plot.left + (plot.width / 5) * i;
        lines.push(svgLine(x, plot.top, x, plot.top + plot.height));
      }
      for (let i = 0; i <= 4; i += 1) {
        const y = plot.top + (plot.height / 4) * i;
        lines.push(svgLine(plot.left, y, plot.left + plot.width, y));
      }
      el.grid.innerHTML = lines.join("");
    }

    if (el.axes) {
      el.axes.innerHTML = [
        svgLine(plot.left, plot.top + plot.height, plot.left + plot.width, plot.top + plot.height),
        svgLine(plot.left, plot.top, plot.left, plot.top + plot.height),
        hasDualAxis ? svgLine(plot.left + plot.width, plot.top, plot.left + plot.width, plot.top + plot.height) : "",
      ].join("");
    }

    if (el.labels) {
      const leftAxis = domain.hasAmp ? domain.amp : domain.phase;
      const leftUnit = domain.hasAmp ? "Amplitude" : "Phase (deg)";
      const leftSpan = leftAxis.yMax - leftAxis.yMin;
      const phaseSpan = domain.phase.yMax - domain.phase.yMin;
      el.labels.innerHTML = [
        svgText(plot.left, plot.top + plot.height + 22, `${formatNumber(domain.xMin, 2)} ps`, "start", "spectrum-x-tick"),
        svgText(plot.left + plot.width, plot.top + plot.height + 22, `${formatNumber(domain.xMax, 2)} ps`, "end", "spectrum-x-tick"),
        svgText(plot.left - 10, plot.top + 4, formatYAxisTick(leftAxis.yMax, leftSpan), "end", "spectrum-y-tick amp-axis"),
        svgText(plot.left - 10, plot.top + plot.height, formatYAxisTick(leftAxis.yMin, leftSpan), "end", "spectrum-y-tick amp-axis"),
        hasDualAxis ? svgText(plot.left + plot.width + 10, plot.top + 4, formatYAxisTick(domain.phase.yMax, phaseSpan), "start", "spectrum-y-tick phase-axis") : "",
        hasDualAxis ? svgText(plot.left + plot.width + 10, plot.top + plot.height, formatYAxisTick(domain.phase.yMin, phaseSpan), "start", "spectrum-y-tick phase-axis") : "",
        svgText(plot.left + 8, plot.top + 16, leftUnit, "start", domain.hasAmp ? "spectrum-axis-title amp-axis" : "spectrum-axis-title phase-axis"),
        hasDualAxis ? svgText(plot.left + plot.width - 8, plot.top + 16, "Phase (deg)", "end", "spectrum-axis-title phase-axis") : "",
        svgText(plot.left + plot.width / 2, 350, "Delay time (ps)", "middle", "spectrum-x-title"),
        svgText(18, plot.top + plot.height / 2, "Signal", "middle", "spectrum-y-title"),
      ].join("");
    }

    if (el.paths) {
      el.paths.innerHTML = curves
        .map((curve) => {
          const axis = (curve.axis || channelAxis(curve.channel)) === "phase" ? "phase" : "amp";
          const scaleY = axis === "phase" ? scalePhaseY : scaleAmpY;
          const smoothPoints = savgolSmoothPoints(curve.points);
          const dotRadius = Math.max(1.35, Math.min(2.35, lineWidth * 0.72));
          return [
            `<path class="spectrum-path ${axis}" d="${pointsToPath(smoothPoints, scaleX, scaleY)}" stroke="${curve.color}" stroke-opacity="${curve.alpha}" style="stroke-width:${lineWidth}px"></path>`,
            `<path class="spectrum-dot-path ${axis}" d="${pointsToDotPath(curve.points, scaleX, scaleY, dotRadius)}" fill="${curve.color}" fill-opacity="${Math.min(curve.alpha, 0.72)}"></path>`,
          ].join("");
        })
        .join("");
    }
  }

  function hidePlotCrosshair() {
    if (!el.crosshair) return;
    state.crosshairPointer = null;
    state.crosshairRenderQueued = false;
    el.crosshair.hidden = true;
    el.crosshair.innerHTML = "";
  }

  function renderPlotCrosshairAt(clientX, clientY) {
    if (!el.svg || !el.crosshair || !state.plotDomain) return;
    const rect = el.svg.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;
    const viewX = ((clientX - rect.left) / rect.width) * 980;
    const viewY = ((clientY - rect.top) / rect.height) * 360;
    const plot = state.plotBox;
    const inside =
      viewX >= plot.left &&
      viewX <= plot.left + plot.width &&
      viewY >= plot.top &&
      viewY <= plot.top + plot.height;
    if (!inside) {
      hidePlotCrosshair();
      return;
    }
    const domain = state.plotDomain;
    const ratio = (viewX - plot.left) / plot.width;
    const delayPs = domain.xMin + ratio * (domain.xMax - domain.xMin);
    const label = `${formatNumber(delayPs, 3)} ps`;
    const labelWidth = Math.max(74, label.length * 7.2 + 18);
    const labelX = clamp(viewX + 10, plot.left + 4, plot.left + plot.width - labelWidth - 4);
    const labelY = viewY < plot.top + 36 ? viewY + 18 : viewY - 28;
    const barWidth = 8;
    const barX = clamp(viewX - (barWidth / 2), plot.left, plot.left + plot.width - barWidth);
    el.crosshair.hidden = false;
    el.crosshair.innerHTML = `
      <rect class="spectrum-crosshair-bar" x="${barX.toFixed(2)}" y="${plot.top}" width="${barWidth}" height="${plot.height}"></rect>
      <line class="spectrum-crosshair-line" x1="${viewX.toFixed(2)}" y1="${plot.top}" x2="${viewX.toFixed(2)}" y2="${plot.top + plot.height}"></line>
      <rect class="spectrum-crosshair-label-bg" x="${labelX.toFixed(2)}" y="${labelY.toFixed(2)}" width="${labelWidth.toFixed(2)}" height="22" rx="11"></rect>
      <text class="spectrum-crosshair-label" x="${(labelX + labelWidth / 2).toFixed(2)}" y="${(labelY + 15).toFixed(2)}" text-anchor="middle">${label}</text>
    `;
  }

  function updatePlotCrosshair(event) {
    state.crosshairPointer = { clientX: event.clientX, clientY: event.clientY };
    if (state.crosshairRenderQueued) return;
    state.crosshairRenderQueued = true;
    requestAnimationFrame(() => {
      state.crosshairRenderQueued = false;
      const pointer = state.crosshairPointer;
      if (!pointer) return;
      renderPlotCrosshairAt(pointer.clientX, pointer.clientY);
    });
  }

  function renderPlotControls() {
    if (el.offsetValue) el.offsetValue.textContent = `${Math.round(getOffsetPercent())}%`;
    if (el.alphaValue) el.alphaValue.textContent = `${Math.round(getBaseAlpha() * 100)}%`;
    if (el.lineWidthValue) el.lineWidthValue.textContent = getLineWidth().toFixed(1);
    const sg = getSavgolSettings();
    if (el.savgolWindowValue) el.savgolWindowValue.textContent = String(sg.windowSize);
    if (el.savgolOrderValue) el.savgolOrderValue.textContent = String(sg.order);
    if (el.savgolOrderRange) el.savgolOrderRange.max = String(Math.min(6, sg.windowSize - 1));
    if (el.dwell) {
      const settings = getDelaySettings();
      const profile = getMotionProfile(settings);
      const dwellMs = (profile.tTotal * 1000) / Math.max(settings.points, 1);
      el.dwell.textContent = `${formatDurationMs(dwellMs)}/pt | ${formatDurationMs(profile.tTotal * 1000)} total`;
      document.dispatchEvent(new Event("plan-timing-changed"));
      const output = document.getElementById("spectrumMaxPoints");
      const estimate = state.samplingEstimate;
      if (output) {
        const valid = estimate && Number.isFinite(estimate.cycle_s) && estimate.cycle_s > 0 &&
          sameChannels(settings.channels, estimate.channels || []);
        const maximum = valid ? Math.min(2000, Math.floor(profile.tTotal / estimate.cycle_s) + 1) : null;
        output.dataset.over = String(valid && settings.points > maximum);
        output.textContent = valid
          ? `Est. max: ~${maximum} pts | ${(estimate.cycle_s * 1000).toFixed(1)} ms/sample${settings.points > maximum ? " | Request exceeds estimate" : ""}`
          : "Est. max: -- (measure these channels first)";
        output.title = "Estimated from A-B sweep duration (including acceleration) and the last measured 90th-percentile capture cycle. Not guaranteed; input is unchanged. Software limit: 2000 points.";
      }
    }
  }

  function renderCurveList() {
    if (!el.curveList) return;
    if (state.curves.length === 0) {
      el.curveList.innerHTML = `<p class="preset-empty">No curves yet.</p>`;
      return;
    }
    syncSelectedChannels();
    const availableChannels = getAvailableChannels();
    const channelControls = availableChannels
      .map((channel, index) => `
        <button class="spectrum-channel-select ${channelIsSelected(channel) ? "active" : ""}" type="button" data-channel-index="${index}">
          <span class="spectrum-curve-color" style="background:${getChannelColor(channel)}"></span>
          <span>${channel}</span>
        </button>
      `)
      .join("");
    const runs = getGroupedRuns()
      .map((run) => `
        <div class="spectrum-run-item ${runIsVisible(run.runId) ? "" : "is-muted"}" data-run-id="${run.runId}">
          <div class="spectrum-run-head">
            <div class="spectrum-run-copy">
              <strong>${run.runName.replace(/^Run /, "Set ")}</strong>
              <span>${run.curves.some(curve => curve.settings?.incomplete) ? "Incomplete | " : run.curves.some(curve => curve.settings?.sampling_shortfall) ? "Fewer samples | " : ""}${run.saveError || spectrumDisplayName(run.saved)}</span>
            </div>
            <button class="spectrum-run-toggle ${runIsVisible(run.runId) ? "active" : ""}" type="button" data-run-toggle="${run.runId}">
              ${runIsVisible(run.runId) ? "on" : "off"}
            </button>
            <span class="spectrum-run-count">${run.curves.length}ch / set | ${formatPointCount(run.pointCount, run.requestedPointCount)}</span>
          </div>
        </div>
      `)
      .join("");
    el.curveList.innerHTML = `
      <div class="spectrum-channel-selectors">
        ${channelControls}
      </div>
      <div class="spectrum-run-list">
        ${runs}
      </div>
    `;
  }

  function render() {
    renderConnection();
    renderValidation();
    renderPlotFrame();
    renderCurveList();
  }

  async function connectAddon() {
    if (state.running || state.starting || state.xyBusy || state.checkingSafety) return;
    try {
      if (el.connectionText) el.connectionText.textContent = "Connecting";
      const payload = await apiRequest("/spectrum/connect", "POST", {});
      state.connected = Boolean(payload.spectrum?.connected);
      await checkSafety();
      await refreshSaveContext();
      state.validation = {
        status: "idle",
        channels: [],
        results: [],
        message: "Channels not validated.",
      };
      render();
    } catch (error) {
      state.connected = false;
      state.validation = {
        status: "error",
        channels: [],
        results: [],
        message: error.message,
      };
      render();
    }
  }

  async function releaseAddon() {
    await stopAcquire();
    try {
      await apiRequest("/spectrum/disconnect", "POST", {});
    } catch (_error) {
      // Local UI should still release even if VistaScan already disconnected.
    } finally {
      state.connected = false;
      state.saveContext = null;
      state.validation = {
        status: "idle",
        channels: [],
        results: [],
        message: "Channels not validated.",
      };
      render();
    }
  }

  async function validateReadoutChannels() {
    saveReadoutChannels();
    const channels = parseChannels(el.channel?.value);
    if (!state.connected) return false;
    if (channels.length === 0) {
      state.validation = {
        status: "error",
        channels: [],
        results: [],
        message: "No readout channels entered.",
      };
      renderValidation();
      return false;
    }
    state.validation = {
      status: "checking",
      channels,
      results: [],
      message: "",
    };
    renderValidation();
    try {
      const payload = await apiRequest("/spectrum/validate_channels", "POST", { channels });
      const validation = payload.validation || {};
      state.validation = {
        status: validation.valid ? "valid" : "invalid",
        channels,
        results: validation.results || [],
        message: validation.valid ? "" : "Some channels failed validation.",
      };
      renderValidation();
      return Boolean(validation.valid);
    } catch (error) {
      state.validation = {
        status: "error",
        channels,
        results: [],
        message: error.message,
      };
      renderValidation();
      return false;
    }
  }

  function buildSpectrumRows(curves) {
    const pointCount = Math.max(...curves.map((curve) => curve.points.length));
    const rows = [];
    for (let index = 0; index < pointCount; index += 1) {
      const reference = curves.find((curve) => curve.points[index])?.points[index];
      if (!reference) continue;
      const values = {};
      const valid = {};
      curves.forEach((curve) => {
        const point = curve.points[index];
        const ok = point && Number.isFinite(point.y);
        values[curve.channel] = ok ? point.y : null;
        valid[curve.channel] = ok ? 1 : 0;
      });
      rows.push({
        delay_ps: reference.x,
        position_um: reference.pos,
        values,
        valid,
      });
    }
    return rows;
  }

  function buildSavePayload(curves) {
    return {
      channels: curves.map((curve) => curve.channel),
      settings: curves[0]?.settings || {},
      created_at: curves[0]?.createdAt || new Date().toISOString(),
      rows: buildSpectrumRows(curves),
    };
  }

  function curvesFromAcquisition(acquisition, runId, runName, createdAt) {
    const rows = acquisition?.rows || [];
    const channels = acquisition?.channels || [];
    const settings = acquisition?.settings || {};
    const saved = acquisition?.saved || null;
    const pointCount = rows.length;
    const requestedPointCount = Number(acquisition?.requested_points || settings.points || pointCount || 0);
    const sampleCount = Number(acquisition?.sample_count || 0);
    return channels.map((channel, index) => ({
      id: `curve-${runId}-${index}`,
      runId: `run-${runId}`,
      runName,
      name: `${runName} ${channel}`,
      color: getChannelColor(channel),
      axis: channelAxis(channel),
      settings,
      channel,
      pointCount,
      requestedPointCount,
      sampleCount,
      points: rows
        .filter((row) => row?.valid?.[channel] && Number.isFinite(Number(row?.values?.[channel])))
        .map((row) => ({
          x: Number(row.delay_ps),
          y: Number(row.values[channel]),
          pos: Number(row.position_um),
        })),
      createdAt,
      saved,
      saveError: "",
    }));
  }

  async function saveFinishedRun(curves) {
    try {
      const payload = await apiRequest("/spectrum/save_spectrum", "POST", buildSavePayload(curves));
      const saved = payload.saved || null;
      curves.forEach((curve) => {
        curve.saved = saved;
        curve.saveError = "";
      });
      await refreshSaveContext();
      if (el.runTitle) el.runTitle.textContent = "Saved";
      if (el.runMeta) el.runMeta.textContent = spectrumDisplayName(saved, "Curve saved to VistaScan folder");
    } catch (error) {
      curves.forEach((curve) => {
        curve.saveError = error.message;
      });
      if (el.runTitle) el.runTitle.textContent = "Save failed";
      if (el.runMeta) el.runMeta.textContent = error.message;
    } finally {
      render();
    }
  }

  async function pollAcquisitionStatus() {
    if (!state.running || state.pollingStatus) return;
    state.pollingStatus = true;
    const epoch = state.statusEpoch;
    try {
      const payload = await apiRequest(`/spectrum/status${state.planRequest || state.recoveredJob?.kind === "plan" ? `?plan_after=${state.planAfter}` : ""}`);
      // A pre-submission status response must not resolve a later lost-response recovery.
      if (!state.running || epoch !== state.statusEpoch) return;
      const acquisition = payload.acquisition || {};
      window.DELAYLIM_APPLY_SPECTRUM_STATUS?.(acquisition);
      if (state.recovering) {
        await updateRecoveredMeasurement(acquisition);
        return;
      }
      if (state.planRequest) {
        const plan = acquisition.plan;
        if (plan?.request_id === state.planRequest) {
          applyPlanProgress(plan);
          if (state.planRecovering && !plan.running) await finishPlanAcquire();
        }
        return;
      }
      if (el.runMeta) {
        const phase = acquisition.phase || "acquiring";
        const count = Number(acquisition.sample_count || 0);
        const requested = Number(acquisition.requested_points || 0);
        const label = phase === "sweeping"
          ? `Sweeping A-B/B-A | ${formatPointCount(count, requested || count)}`
          : `${phase} | ${acquisition.message || ""}`;
        el.runMeta.textContent = label;
      }
    } catch (_error) {
      if (el.runMeta) el.runMeta.textContent = "Connection interrupted; retrying status. Server measurement is not stopped. Stop is available when connected.";
    } finally { state.pollingStatus = false; }
  }

  function startAcquisitionStatusPoll() {
    clearInterval(state.statusTimer);
    state.statusTimer = setInterval(pollAcquisitionStatus, ACQUISITION_STATUS_POLL_INTERVAL_MS);
    pollAcquisitionStatus();
  }

  function stopAcquisitionStatusPoll() {
    clearInterval(state.statusTimer);
    state.statusTimer = null;
  }

  async function attachMeasurement(acquisition, restoreFinished = false) {
    if (!acquisition) return false;
    const active = acquisition.acquiring || acquisition.plan?.running || acquisition.single_job?.running;
    const job = acquisition.recovery_job || (acquisition.plan?.running
      ? {kind: "plan", id: acquisition.plan.id} : active ? {kind: "single", id: "legacy"} : null);
    if (!job || (!active && (!restoreFinished || state.recoveredJob?.id === job.id))) return false;
    state.serverId = acquisition.server_id;
    state.recoveredJob = job;
    state.recoveredContext = false;
    state.statusEpoch++;
    state.recovering = true;
    state.running = true;
    state.planAfter = 0;
    state.planRequest = job.kind === "plan" ? acquisition.plan?.request_id : null;
    state.safety = {allowed: false, reason: "Restoring server measurement."};
    window.DELAYLIM_SPECTRUM_BUSY = true;
    renderConnection();
    selectMeasurementTab(job.kind === "plan" ? el.lineTab : el.pointTab);
    try { await updateRecoveredMeasurement(acquisition); }
    finally { if (state.running) startAcquisitionStatusPoll(); }
    return !!active;
  }

  async function updateRecoveredMeasurement(acquisition) {
    const job = state.recoveredJob;
    let viewChanged = false;
    if (job.id === "pending") {
      const active = acquisition.acquiring || acquisition.plan?.running || acquisition.single_job?.running;
      const requestId = acquisition.recovery_job?.kind === "plan" ? acquisition.plan?.request_id : acquisition.single_job?.request_id;
      if (active || (acquisition.recovery_job && requestId === job.request_id)) {
        await attachMeasurement(acquisition, true);
        return;
      }
      state.running = state.recovering = false;
      state.planRequest = null;
      window.DELAYLIM_SPECTRUM_BUSY = false;
      stopAcquisitionStatusPoll();
      state.safety = {allowed: false, reason: "No running measurement confirmed. Recheck readiness before retrying."};
      el.runTitle.textContent = "No active measurement";
      el.runMeta.textContent = state.safety.reason;
      render();
      return;
    }
    if ((state.serverId && acquisition.server_id !== state.serverId) ||
        (acquisition.recovery_job && acquisition.recovery_job.id !== job.id)) {
      state.running = state.recovering = false;
      state.planRequest = null;
      window.DELAYLIM_SPECTRUM_BUSY = false;
      stopAcquisitionStatusPoll();
      state.safety = {allowed: false, reason: "Server or measurement changed. Recheck readiness; nothing was restarted."};
      if (el.runTitle) el.runTitle.textContent = "Measurement changed";
      if (el.runMeta) el.runMeta.textContent = state.safety.reason;
      render();
      // Adopt a newer server-owned job, never send an Acquire or Connect command.
      if (acquisition.recovery_job) await attachMeasurement(acquisition, true);
      return;
    }
    const plan = acquisition.plan;
    const active = job.kind === "plan" ? plan?.running : acquisition.single_job?.running || acquisition.acquiring;
    if (!state.recoveredContext || (job.kind === "single" && !active)) {
      try {
        const payload = await apiRequest(`/spectrum/recovery?id=${encodeURIComponent(job.id)}`);
        const context = payload.context;
        if (context) {
          viewChanged = true;
          state.recoveredContext = true;
          const channels = context.channels || context.definition?.settings?.channels;
          if (channels?.length) el.channel.value = channels.join("\n");
          const settings = context.settings || context.definition?.settings;
          if (settings?.points) el.points.value = settings.points;
          if (job.kind === "plan") document.dispatchEvent(new CustomEvent("measurement-restored", {detail: context}));
          else if (!active) {
            const result = context.result;
            if (result) {
              const curves = curvesFromAcquisition(result, job.id, "Recovered spectrum", context.created_at);
              state.curves = [...curves, ...state.curves.filter(c => c.runId !== `run-${job.id}`)];
              const keep = new Set([...new Set(state.curves.map(c => c.runId))].slice(0, 6));
              state.curves = state.curves.filter(c => keep.has(c.runId));
            }
            el.runTitle.textContent = context.error ? "Acquire failed" : result?.incomplete ? "Incomplete set" : result?.stopped ? "Stopped" : result?.sampling_shortfall ? "Saved with warning" : "Saved";
            el.runMeta.textContent = context.error || result?.error || `${spectrumDisplayName(result?.saved, "No saved spectrum")} | ${formatPointCount(result?.actual_points ?? result?.rows?.length ?? 0, result?.requested_points ?? 0)}`;
          }
        }
      } catch (error) {
        if (error.status === 404) state.recoveredContext = true; // Older server: progress/Stop only.
        else throw error;
      }
    }
    if (job.kind === "plan" && plan?.id === job.id) applyPlanProgress(plan);
    else if (active) {
      el.runTitle.textContent = "Acquiring (reconnected)";
      el.runMeta.textContent = `${acquisition.phase || "acquiring"} | ${acquisition.sample_count || 0}/${acquisition.requested_points || "?"} pts`;
    }
    if (!active) {
      state.running = state.recovering = false;
      state.planRequest = null;
      stopAcquisitionStatusPoll();
      window.DELAYLIM_SPECTRUM_BUSY = false;
      // Do not query live SDK save context while recovering a view.
      state.safety = {allowed: false, reason: "Measurement finished. Recheck readiness before the next Acquire."};
      if (job.id === "legacy") {
        el.runTitle.textContent = "Measurement finished";
        el.runMeta.textContent = "Older server: final spectrum recovery needs an API restart when idle. Saved files are unchanged.";
      }
    }
    document.getElementById("spectrumSafetyStatus").textContent = active
      ? "Reconnected to server measurement. Editing and new Acquire are locked."
      : state.safety.reason;
    if (viewChanged || !active) render();
    else renderConnection();
  }

  async function startAcquire() {
    if (!state.connected || state.running || state.starting || state.xyBusy) return;
    if (el.lineTab?.getAttribute("aria-selected") === "true") return startPlanAcquire();
    state.starting = true;
    renderConnection();
    try {
      if (!(await checkSafety())) return;
      saveReadoutChannels();
      const settings = getDelaySettings();
      if (settings.channels.length === 0) return;
      const alreadyValid =
        state.validation.status === "valid" &&
        sameChannels(settings.channels, state.validation.channels);
      if (!alreadyValid && !(await validateReadoutChannels())) {
        if (el.runTitle) el.runTitle.textContent = "Validation failed";
        if (el.runMeta) el.runMeta.textContent = "Fix failed readout channels before acquisition";
        return;
      }
      await refreshSaveContext();
      const runId = Date.now();
      const requestId = `${runId}-${Math.random().toString(36).slice(2)}`;
      const runNumber = state.runCounter + 1;
      const runName = `Run ${String(runNumber).padStart(3, "0")}`;
      const createdAt = new Date().toISOString();
      const profile = getMotionProfile(settings);
      settings.expected_time_s = profile.tTotal;
      settings.expected_ms_per_point = (profile.tTotal * 1000) / Math.max(settings.points, 1);
      state.activeCurves = [];
      state.statusEpoch++;
      state.running = true;
      state.runStartMs = performance.now();
      window.DELAYLIM_SPECTRUM_BUSY = true;
      if (el.runTitle) el.runTitle.textContent = "Acquiring";
      if (el.runMeta) {
        el.runMeta.textContent = `${settings.direction} | preparing start position`;
      }
      render();
      startAcquisitionStatusPoll();
      try {
        const payload = await apiRequest("/spectrum/acquire", "POST", {
          request_id: requestId,
          channels: settings.channels,
          settings,
          sample_interval_s: clamp(settings.expected_ms_per_point / 2000, 0.002, 0.02),
        });
        const acquisition = payload.acquisition || {};
        const curves = curvesFromAcquisition(acquisition, runId, runName, createdAt);
        state.curves.unshift(...curves);
        const keepRunIds = [...new Set(state.curves.map((curve) => curve.runId))].slice(0, 6);
        state.curves = state.curves.filter((curve) => keepRunIds.includes(curve.runId));
        state.hiddenRunIds.forEach((runId) => {
          if (!keepRunIds.some(id => String(id) === runId)) state.hiddenRunIds.delete(runId);
        });
        state.runCounter += 1;
        state.activeCurves = [];
        await refreshSaveContext();
        if (el.runTitle) el.runTitle.textContent = acquisition.incomplete ? "Incomplete set" : acquisition.stopped ? "Stopped" : acquisition.sampling_shortfall ? "Saved with warning" : "Saved";
        if (el.runMeta) {
          const savedName = spectrumDisplayName(acquisition.saved, "spectrum saved");
          const pointCount = Array.isArray(acquisition.rows)
            ? acquisition.rows.length
            : Number(acquisition.settings?.points || settings.points || 0);
          const requestedPointCount = Number(acquisition.requested_points || acquisition.settings?.points || settings.points || pointCount || 0);
          el.runMeta.textContent = acquisition.error
            ? `${acquisition.error} | ${acquisition.recovery_path || savedName}`
            : `${savedName} | ${formatPointCount(pointCount, requestedPointCount)}`;
        }
      } catch (error) {
        if (error.status >= 400 && error.status < 500) {
          if (el.runTitle) el.runTitle.textContent = "Acquire rejected";
          if (el.runMeta) el.runMeta.textContent = error.message;
        } else {
          state.statusEpoch++;
          state.recovering = true;
          state.recoveredJob = {kind: "single", id: "pending", request_id: requestId};
          state.recoveredContext = false;
          if (el.runTitle) el.runTitle.textContent = "Reconnecting measurement";
          if (el.runMeta) el.runMeta.textContent = "Response lost; checking server. No automatic Stop or retry Acquire.";
        }
      } finally {
        if (!state.recovering) {
          state.running = false;
          stopAcquisitionStatusPoll();
          window.DELAYLIM_SPECTRUM_BUSY = false;
        }
        render();
      }
    } finally {
      state.starting = false;
      if (!state.recovering) await checkSafety();
      renderConnection();
    }
  }

  function applyPlanProgress(plan) {
    let changed = false;
    for (const entry of plan.results || []) {
      if (entry.index <= state.planAfter) continue;
      state.planAfter = entry.index;
      const curves = curvesFromAcquisition(entry.acquisition, `${plan.id}-${entry.index}`,
        `Point ${String(entry.point_index || entry.index).padStart(3, "0")}${entry.repeat_index ? ` / R${entry.repeat_index}` : ""}`, entry.started_at || new Date().toISOString());
      state.curves.unshift(...curves);
      changed = true;
    }
    if (changed) {
      const keep = new Set([...new Set(state.curves.map(c => c.runId))].slice(0, 6));
      state.curves = state.curves.filter(c => keep.has(c.runId));
      state.hiddenRunIds.forEach(id => { if (!keep.has(id)) state.hiddenRunIds.delete(id); });
      renderCurveList(); schedulePlotRender();
    }
    if (el.runTitle) el.runTitle.textContent = plan.running ? `Plan ${plan.index || 0}/${plan.total}` : `Plan ${plan.phase}`;
    const eta = plan.running && Number.isFinite(plan.remaining_s)
      ? ` | ${Math.floor(plan.progress_percent || 0)}% | Left ~${formatDurationMs(plan.remaining_s * 1000)}` : "";
    if (el.runMeta) el.runMeta.textContent = `${plan.completed}/${plan.total} saved | ${plan.message || ""}${eta}${plan.running && plan.warning_count ? ` | ${plan.warning_count} sample-count warning(s)` : ""}`;
    document.dispatchEvent(new CustomEvent("plan-acquisition-progress", {detail: plan}));
  }

  async function finishPlanAcquire() {
    state.running = false;
    state.recovering = false;
    state.planRequest = null;
    state.planRecovering = false;
    stopAcquisitionStatusPoll();
    window.DELAYLIM_SPECTRUM_BUSY = false;
    await refreshSaveContext();
    await checkSafety();
    render();
  }

  async function startPlanAcquire() {
    const plan = window.DELAYLIM_GET_PLAN?.();
    if (!plan) return;
    state.starting = true;
    renderConnection();
    try {
      if (!(await checkSafety())) return;
      try {
        const status = await apiRequest("/spectrum/status");
        const caps = status.acquisition?.plan_capabilities;
        const exceedsServer = plan.point_count > (caps?.max_positions ?? 5000) || plan.shapes.some(s =>
          s.type === "line" ? s.count > (caps?.max_line_points ?? 200) : s.type === "grid" && Math.max(s.nx, s.ny) > (caps?.max_grid_axis ?? 50));
        if (caps?.repeat !== true || exceedsServer) {
          if (el.runTitle) el.runTitle.textContent = "Server update required";
          if (el.runMeta) el.runMeta.textContent = "Stop scanning/measurement, then restart the API to enable current Plan limits, repeats and storage.";
          return;
        }
      } catch (error) {
        if (el.runTitle) el.runTitle.textContent = "Plan unavailable";
        if (el.runMeta) el.runMeta.textContent = `Could not verify server capabilities: ${error.message}`;
        return;
      }
      saveReadoutChannels();
      const settings = getDelaySettings();
      if (!settings.channels.length) return;
      if (!(state.validation.status === "valid" && sameChannels(settings.channels, state.validation.channels)) && !(await validateReadoutChannels())) return;
      const profile = getMotionProfile(settings);
      settings.expected_time_s = profile.tTotal;
      settings.expected_ms_per_point = profile.tTotal * 1000 / Math.max(settings.points, 1);
      state.planRequest = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
      state.planAfter = 0;
      state.planRecovering = false;
      state.statusEpoch++;
      state.running = true;
      window.DELAYLIM_SPECTRUM_BUSY = true;
      render(); startAcquisitionStatusPoll();
      try {
        const result = await apiRequest("/spectrum/plan_acquire", "POST", {
          ...plan, request_id: state.planRequest, confirm: true, channels: settings.channels, settings,
          sample_interval_s: clamp(settings.expected_ms_per_point / 2000, 0.002, 0.02),
        });
        if (!result.plan) throw new Error("Plan response missing. Check API version.");
        applyPlanProgress(result.plan);
        await finishPlanAcquire();
      } catch (error) {
        if (error.status >= 400 && error.status < 500) {
          if (el.runTitle) el.runTitle.textContent = "Plan rejected";
          if (el.runMeta) el.runMeta.textContent = error.status === 404 ? "Restart the API when scanning and measurement are idle to enable Plan Acquire." : error.message;
          await finishPlanAcquire();
          return;
        }
        // A lost HTTP response does not prove hardware work has stopped.
        state.planRecovering = true;
        state.statusEpoch++;
        state.recovering = true;
        state.recoveredJob = {kind: "plan", id: "pending", request_id: state.planRequest};
        state.recoveredContext = false;
        if (el.runTitle) el.runTitle.textContent = "Plan state unconfirmed";
        if (el.runMeta) el.runMeta.textContent = `${error.message} | Reconnecting; server measurement continues. No automatic Stop.`;
      }
    } finally {
      state.starting = false;
      renderConnection();
    }
  }

  function finishAcquire() {
    if (state.activeCurves.length === 0) return;
    clearInterval(state.runTimer);
    state.runTimer = null;
    state.running = false;
    const finishedAt = Date.now();
    const finishedCurves = state.activeCurves.map((curve, index) => ({
      ...curve,
      id: `curve-${finishedAt}-${index}`,
    }));
    state.curves.unshift(...finishedCurves);
    const keepRunIds = [...new Set(state.curves.map((curve) => curve.runId))].slice(0, 6);
    state.curves = state.curves.filter((curve) => keepRunIds.includes(curve.runId));
    state.hiddenRunIds.forEach((runId) => {
      if (!keepRunIds.some(id => String(id) === runId)) state.hiddenRunIds.delete(runId);
    });
    state.activeCurves = [];
    state.runCounter += 1;
    if (el.runTitle) el.runTitle.textContent = "Saving";
    if (el.runMeta) el.runMeta.textContent = "Writing spectrum next to current VistaScan data";
    render();
    saveFinishedRun(finishedCurves);
  }

  async function stopAcquire() {
    clearInterval(state.runTimer);
    state.runTimer = null;
    if (state.running || state.xyBusy) {
      try {
        await apiRequest("/spectrum/stop_acquire", "POST", {});
      } catch (_error) {
        // The acquisition request will surface any backend stop failure.
      }
    }
    if (el.runTitle && (state.running || state.xyBusy)) el.runTitle.textContent = "Stop requested";
    if (el.runMeta) el.runMeta.textContent = state.xyBusy ? "XY cancellation requested; an already dispatched native move may still complete. Check VistaScan." : "Stop requested; awaiting confirmation";
    render();
  }

  function exportCsv() {
    syncSelectedChannels();
    const curves = state.curves.filter((curve) => channelIsSelected(curve.channel) && runIsVisible(curve.runId));
    if (curves.length === 0) return;
    const rows = [
      [
        "curve",
        "channel",
        "axis",
        "direction",
        "delay_ps",
        "position_um",
        "signal",
        "a_um",
        "b_um",
        "velocity",
        "accel_ms",
        "points",
        "expected_ms_per_point",
        "time_zero_um",
        "created_at",
      ],
    ];
    curves.forEach((curve) => {
      curve.points.forEach((point) => {
        rows.push([
          curve.name,
          curve.channel,
          curve.axis || channelAxis(curve.channel),
          curve.settings.direction,
          point.x,
          point.pos,
          point.y,
          curve.settings.a,
          curve.settings.b,
          curve.settings.velocity,
          curve.settings.accel,
          curve.settings.points,
          curve.settings.expected_ms_per_point,
          curve.settings.timeZero,
          curve.createdAt,
        ]);
      });
    });
    const csv = rows
      .map((row) => row.map((value) => `"${String(value).replaceAll('"', '""')}"`).join(","))
      .join("\n");
    const blob = new Blob([csv], { type: "text/csv;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = `delaylim_spectrum_${new Date().toISOString().replaceAll(":", "-").slice(0, 19)}.csv`;
    link.click();
    URL.revokeObjectURL(url);
  }

  function handleCurveListClick(event) {
    const runToggle = event.target?.closest?.("[data-run-toggle]");
    if (runToggle) {
      const runId = runToggle.dataset.runToggle;
      if (state.hiddenRunIds.has(runId)) {
        state.hiddenRunIds.delete(runId);
      } else {
        state.hiddenRunIds.add(runId);
      }
      render();
      return;
    }
    const channelButton = event.target?.closest?.("[data-channel-index]");
    if (!channelButton) return;
    const channel = getAvailableChannels()[Number(channelButton.dataset.channelIndex)];
    if (!channel) return;
    if (state.selectedChannels.includes(channel)) {
      state.selectedChannels = state.selectedChannels.filter((entry) => entry !== channel);
    } else {
      state.selectedChannels.push(channel);
    }
    render();
  }

  measurementTabs.forEach((tab) => {
    tab.addEventListener("click", () => selectMeasurementTab(tab));
    tab.addEventListener("keydown", (event) => {
      const enabledTabs = measurementTabs.filter((item) => !item.disabled);
      const index = enabledTabs.indexOf(tab);
      let nextTab;
      if (event.key === "ArrowRight") nextTab = enabledTabs[(index + 1) % enabledTabs.length];
      if (event.key === "ArrowLeft") nextTab = enabledTabs[(index + enabledTabs.length - 1) % enabledTabs.length];
      if (event.key === "Home") nextTab = enabledTabs[0];
      if (event.key === "End") nextTab = enabledTabs[enabledTabs.length - 1];
      if (!nextTab) return;
      event.preventDefault();
      selectMeasurementTab(nextTab);
      nextTab.focus();
    });
  });

  el.connect?.addEventListener("click", connectAddon);
  el.release?.addEventListener("click", releaseAddon);
  el.validate?.addEventListener("click", validateReadoutChannels);
  el.acquire?.addEventListener("click", startAcquire);
  document.getElementById("spectrumCheckSafety")?.addEventListener("click", () => checkSafety({recoverXY: true}));
  document.getElementById("spectrumOpenFolder")?.addEventListener("click", openDataFolder);
  document.addEventListener("plan-changed", renderConnection);
  document.addEventListener("xy-operation-state", event => {
    state.xyBusy = event.detail.busy;
    window.DELAYLIM_SPECTRUM_BUSY = state.running || state.xyBusy;
    renderConnection();
    if (!state.xyBusy) checkSafety();
  });
  el.stop?.addEventListener("click", stopAcquire);
  el.exportCsv?.addEventListener("click", exportCsv);
  el.normalize?.addEventListener("change", schedulePlotRender);
  el.offset?.addEventListener("change", schedulePlotRender);
  el.offsetRange?.addEventListener("input", schedulePlotRender);
  el.alphaRange?.addEventListener("input", schedulePlotRender);
  el.lineWidthRange?.addEventListener("input", schedulePlotRender);
  el.savgolWindowRange?.addEventListener("input", schedulePlotRender);
  el.savgolOrderRange?.addEventListener("input", schedulePlotRender);
  el.channel?.addEventListener("input", invalidateValidation);
  el.channel?.addEventListener("blur", saveReadoutChannels);
  [el.a, el.b, el.velocity, el.accel, el.points, el.timeZero, el.umPerPs, el.delaySign].forEach((input) => {
    input?.addEventListener("input", schedulePlotRender);
    input?.addEventListener("change", schedulePlotRender);
  });
  el.curveList?.addEventListener("click", handleCurveListClick);
  el.svg?.addEventListener("mousemove", updatePlotCrosshair);
  el.svg?.addEventListener("mouseleave", hidePlotCrosshair);
  window.addEventListener("resize", schedulePlotRender);
  window.addEventListener("beforeunload", saveReadoutChannels);
  loadStoredReadoutChannels();
  render();
  // Synchronize an existing bridge after a page reload without reconnecting hardware.
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", () => checkSafety({restoreFinished: true}), {once: true});
  else checkSafety({restoreFinished: true});
  window.addEventListener("online", () => { if (!state.running) checkSafety({restoreFinished: true}); });
  window.addEventListener("focus", () => { if (!state.running && !state.starting) checkSafety(); });
})();
