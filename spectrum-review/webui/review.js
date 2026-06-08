(() => {
  const API_BASE = window.SPECTRUM_REVIEW_API_BASE || window.location.origin;
  const THEME_STORAGE_KEY = "spectrum-review-theme";
  const COLORS = ["#2563eb", "#ef4444", "#16a34a", "#f59e0b", "#7c3aed", "#0891b2", "#db2777"];

  const state = {
    sessions: [],
    selectedSessionId: "",
    selectedSpectrumPath: "",
    selectedSpectrumPaths: new Set(),
    selectedImageChannel: "",
    markerFilter: "all",
    imageProcessing: {
      appliedFlatten: "cache",
      autoContrast: false,
      colormap: "blueorange",
      version: 0,
    },
    visibleSpectrumChannels: new Set(),
    spectrumData: null,
    spectrumDataByPath: new Map(),
    coeffCache: new Map(),
    localFiles: new Map(),
  };

  const el = {
    root: document.querySelector(".dataset-root strong"),
    scanStatus: document.querySelector(".dataset-scan-status"),
    tree: document.querySelector(".dataset-tree"),
    imageSubtitle: document.querySelector(".review-grid .review-panel-head span"),
    imageToolbar: document.querySelector(".image-toolbar"),
    imageControls: document.querySelector(".image-control-card"),
    imageFrame: document.querySelector(".image-frame"),
    imageFooter: document.querySelector(".image-footer"),
    selectedTitle: document.querySelector(".selected-card h3"),
    selectedMeta: document.querySelector(".selected-card p"),
    statusPill: document.querySelector(".status-pill"),
    preview: document.querySelector(".spectrum-preview"),
    markerStrip: document.querySelector(".marker-strip"),
    markerFilterRow: document.querySelector(".review-filter-row"),
    openFolder: [...document.querySelectorAll("button")].find((button) => button.textContent.trim() === "Open folder"),
    folderInput: document.querySelector("#folderPickerInput"),
    refresh: [...document.querySelectorAll("button")].find((button) => button.textContent.trim() === "Refresh index"),
    themeToggle: document.getElementById("themeToggleButton"),
    themeLabel: document.querySelector(".theme-toggle-label"),
    channelSelector: document.querySelector(".spectrum-channel-bar"),
    controls: document.querySelector(".spectrum-control-bar"),
  };

  function getStoredTheme() {
    try {
      return localStorage.getItem(THEME_STORAGE_KEY) || "dark";
    } catch (_error) {
      return "dark";
    }
  }

  function applyTheme(theme) {
    const isDark = theme !== "light";
    document.body.classList.toggle("dark-theme", isDark);
    if (el.themeToggle) el.themeToggle.setAttribute("aria-pressed", String(isDark));
    if (el.themeLabel) el.themeLabel.textContent = isDark ? "Dark" : "Light";
    if (state.spectrumData) renderSpectrumPlot();
  }

  function clamp(value, min, max) {
    return Math.min(Math.max(value, min), max);
  }

  function formatNumber(value, digits = 3) {
    const number = Number(value);
    if (!Number.isFinite(number)) return "--";
    return number.toFixed(digits);
  }

  function formatImageRange(range, unit = "") {
    const min = Number(range?.min);
    const max = Number(range?.max);
    if (!Number.isFinite(min) || !Number.isFinite(max)) return "";
    const span = Math.abs(max - min);
    const digits = span >= 10 ? 1 : span >= 1 ? 2 : 4;
    return `${formatNumber(min, digits)} to ${formatNumber(max, digits)}${unit ? ` ${unit}` : ""}`;
  }

  function escapeHtml(value) {
    return String(value ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function apiUrl(path) {
    return `${API_BASE}${path}`;
  }

  function currentSession() {
    return state.sessions.find((entry) => entry.id === state.selectedSessionId) || state.sessions[0] || null;
  }

  function imageCorrectionLabel() {
    const flattenLabels = {
      cache: "Raw preview",
      line1: "Line 1st flatten",
    };
    const colormapLabels = {
      blueorange: "blue-orange",
      gray_r: "gray-r",
    };
    const parts = [flattenLabels[state.imageProcessing.appliedFlatten] || "Raw preview"];
    parts.push(colormapLabels[state.imageProcessing.colormap] || state.imageProcessing.colormap);
    if (state.imageProcessing.autoContrast) parts.push("Auto contrast");
    return parts.join(" + ");
  }

  function buildImageUrl(session, image) {
    if (!session || !image) return "";
    const params = new URLSearchParams({
      base: session.base || session.id || "",
      channel: image.channel || "",
      flatten: state.imageProcessing.appliedFlatten,
      contrast: state.imageProcessing.autoContrast ? "auto" : "raw",
      v: String(state.imageProcessing.version),
    });
    return `${API_BASE}/review/image?${params.toString()}`;
  }

  function buildImageDataUrl(session, image) {
    if (!session || !image) return "";
    const params = new URLSearchParams({
      base: session.base || session.id || "",
      channel: image.channel || "",
      flatten: state.imageProcessing.appliedFlatten,
      contrast: state.imageProcessing.autoContrast ? "auto" : "raw",
      v: String(state.imageProcessing.version),
    });
    return `/review/image_data?${params.toString()}`;
  }

  function interpolateStops(t, stops) {
    const scaled = clamp(t, 0, 1) * (stops.length - 1);
    const index = Math.min(stops.length - 2, Math.floor(scaled));
    const local = scaled - index;
    const a = stops[index];
    const b = stops[index + 1];
    return [
      Math.round(a[0] + (b[0] - a[0]) * local),
      Math.round(a[1] + (b[1] - a[1]) * local),
      Math.round(a[2] + (b[2] - a[2]) * local),
    ];
  }

  function mviColor(pixel, colormap = "blueorange") {
    const t = clamp(Number(pixel) / 255, 0, 1);
    if (colormap === "gray") {
      const value = Math.round(t * 255);
      return [value, value, value];
    }
    if (colormap === "gray_r") {
      const value = Math.round((1 - t) * 255);
      return [value, value, value];
    }
    const maps = {
      turbo: [[48, 18, 59], [55, 91, 171], [47, 181, 226], [70, 210, 78], [231, 211, 45], [245, 121, 31], [122, 4, 3]],
      afmhot: [[0, 0, 0], [92, 0, 0], [190, 44, 0], [255, 142, 32], [255, 230, 128], [255, 255, 255]],
      magma: [[0, 0, 4], [49, 18, 80], [120, 28, 109], [189, 55, 84], [249, 142, 8], [252, 253, 191]],
      viridis: [[68, 1, 84], [59, 82, 139], [33, 145, 140], [94, 201, 98], [253, 231, 37]],
      plasma: [[13, 8, 135], [84, 3, 160], [139, 10, 165], [204, 71, 120], [249, 149, 64], [240, 249, 33]],
      cividis: [[0, 32, 76], [39, 79, 107], [92, 120, 118], [150, 158, 119], [214, 197, 100], [255, 233, 69]],
      blueorange: [[7, 16, 31], [29, 58, 103], [63, 99, 139], [190, 111, 56], [245, 178, 74], [255, 241, 189]],
    };
    return interpolateStops(t, maps[colormap] || maps.blueorange);
  }

  async function renderMviImageData(session, image) {
    const canvas = el.imageFrame?.querySelector(".mvi-data-canvas");
    if (!canvas || !session || !image) return;
    const requestKey = `${session.id}:${image.channel}:${state.imageProcessing.appliedFlatten}:${state.imageProcessing.autoContrast}:${state.imageProcessing.version}`;
    canvas.dataset.requestKey = requestKey;
    try {
      const payload = await apiRequest(buildImageDataUrl(session, image));
      if (canvas.dataset.requestKey !== requestKey) return;
      const imageData = payload.image_data || {};
      const width = Number(imageData.width || 0);
      const height = Number(imageData.height || 0);
      const pixels = imageData.pixels || [];
      if (!width || !height || pixels.length < width * height) {
        throw new Error("MVI raw image data is empty.");
      }
      canvas.width = width;
      canvas.height = height;
      const ctx = canvas.getContext("2d");
      const frame = ctx.createImageData(width, height);
      for (let index = 0; index < width * height; index += 1) {
        const [red, green, blue] = mviColor(pixels[index], state.imageProcessing.colormap);
        const offset = index * 4;
        frame.data[offset] = red;
        frame.data[offset + 1] = green;
        frame.data[offset + 2] = blue;
        frame.data[offset + 3] = 255;
      }
      ctx.putImageData(frame, 0, 0);
      const badgeValue = el.imageFrame?.querySelector(".image-processing-badge strong");
      if (badgeValue) {
        badgeValue.textContent = imageCorrectionLabel();
      }
      const relativeLabel = imageData.relative?.enabled ? " | zero-relative" : "";
      canvas.title = `${imageData.label || image.label} | ${imageData.source || "int32-scaled"} | ${width} x ${height}${relativeLabel}`;
    } catch (error) {
      const ctx = canvas.getContext("2d");
      canvas.width = 900;
      canvas.height = 560;
      ctx.fillStyle = "#07101f";
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.fillStyle = "#dce8ff";
      ctx.font = "900 24px sans-serif";
      ctx.textAlign = "center";
      ctx.fillText("Raw MVI data not available", canvas.width / 2, canvas.height / 2 - 10);
      ctx.font = "800 15px sans-serif";
      ctx.fillText(error.message, canvas.width / 2, canvas.height / 2 + 22);
    }
  }

  async function apiRequest(path) {
    const response = await fetch(apiUrl(path));
    const payload = await response.json();
    if (!response.ok || payload.ok === false) {
      throw new Error(payload.error || `HTTP ${response.status}`);
    }
    return payload;
  }

  function spectrumLabel(item) {
    const id = String(item?.spectrum_id || "").trim();
    return id ? `Spectrum ${id}` : (item?.spectrum_file || "Spectrum");
  }

  function markerNumberLabel(item) {
    const id = String(item?.spectrum_id || "").trim();
    return id || spectrumIdFromName(item?.spectrum_file || "");
  }

  function markerHasPosition(item) {
    const marker = item?.marker;
    return Boolean(marker?.visible && Number.isFinite(Number(marker.left_pct)) && Number.isFinite(Number(marker.top_pct)));
  }

  function markerPositionLabel(item) {
    const marker = item?.marker || {};
    if (!markerHasPosition(item)) return "position unknown";
    const px = safeNumber(marker.pixel_x);
    const py = safeNumber(marker.pixel_y);
    if (px !== null && py !== null) return `px ${Math.round(px)}, ${Math.round(py)}`;
    const x = safeNumber(marker.scanner_x_um);
    const y = safeNumber(marker.scanner_y_um);
    if (x !== null && y !== null) return `x ${x.toFixed(2)}, y ${y.toFixed(2)} um`;
    return "position stored";
  }

  function formatPointCount(item) {
    const actual = Number(item?.actual_points || item?.row_count || 0);
    const requested = Number(item?.requested_points || actual || 0);
    if (!requested || actual === requested) return `${actual} pts`;
    return `${actual}/${requested} pts`;
  }

  function spectrumIdFromName(filename) {
    const match = String(filename || "").match(/(?:^|[_-])spectrum[_-]?(\d+)/i);
    return match ? match[1] : String(filename || "Spectrum").replace(/\.[^.]+$/, "");
  }

  function safeNumber(value) {
    const number = Number(value);
    return Number.isFinite(number) ? number : null;
  }

  function isSpectrumFileName(name) {
    return /_delaylim_spectrum.*\.txt$/i.test(String(name || ""));
  }

  function isPotentialMviFileName(name) {
    const text = String(name || "").toLowerCase();
    return text.endsWith(".txt") && !isSpectrumFileName(text);
  }

  function setScanStatus(message) {
    if (el.scanStatus) el.scanStatus.textContent = message;
  }

  function parseSpectrumText(text, fileName, pathLabel = fileName) {
    const metadata = {};
    let header = [];
    const dataLines = [];
    String(text || "").split(/\r?\n/).forEach((line) => {
      if (line.startsWith(";")) {
        const body = line.slice(1);
        const colon = body.indexOf(":");
        if (colon >= 0) metadata[body.slice(0, colon).trim()] = body.slice(colon + 1).trim();
        return;
      }
      if (line.startsWith("#")) {
        header = line.slice(1).split("\t").map((part) => part.trim());
        return;
      }
      if (line.trim()) dataLines.push(line);
    });
    if (header.length < 3) throw new Error(`${fileName}: invalid spectrum header`);

    const channelIndices = [];
    for (let index = 2; index < header.length; index += 1) {
      const name = header[index];
      if (name && !name.startsWith("Valid:")) {
        const validName = `Valid:${name}`;
        channelIndices.push({
          name,
          valueIndex: index,
          validIndex: header.includes(validName) ? header.indexOf(validName) : null,
        });
      }
    }

    const rows = dataLines.map((line) => {
      const parts = line.split("\t");
      const delay = safeNumber(parts[0]);
      const position = safeNumber(parts[1]);
      if (delay === null || position === null) return null;
      const values = {};
      const valid = {};
      channelIndices.forEach((channel) => {
        const value = safeNumber(parts[channel.valueIndex]);
        let ok = value !== null;
        if (channel.validIndex !== null && channel.validIndex < parts.length) {
          ok = parts[channel.validIndex].trim() === "1";
        }
        values[channel.name] = value;
        valid[channel.name] = ok ? 1 : 0;
      });
      return {
        delay_ps: delay,
        position_um: position,
        values,
        valid,
      };
    }).filter(Boolean);

    return {
      file: fileName,
      path: pathLabel,
      spectrum_id: spectrumIdFromName(fileName),
      metadata,
      channels: channelIndices.map((channel) => channel.name),
      rows,
    };
  }

  function buildSpectrumItem(data, fileName, pathLabel, localId) {
    const base = fileName.includes("_delaylim_spectrum")
      ? fileName.split("_delaylim_spectrum", 1)[0]
      : fileName.replace(/\.[^.]+$/, "");
    const requested = safeNumber(data.metadata?.["Requested curve points"]);
    const actual = safeNumber(data.metadata?.["Actual data points"]) || data.rows.length;
    return {
      spectrum_id: data.spectrum_id,
      spectrum_file: fileName,
      spectrum_path: localId,
      display_path: pathLabel,
      base,
      mvi_file: data.metadata?.VistaScanFile || "",
      created_at: data.metadata?.CreatedAt || "",
      channels: data.channels,
      row_count: actual,
      requested_points: requested || actual,
      actual_points: actual,
      direction: data.metadata?.Direction || "",
      source: "folder",
    };
  }

  function groupSessions(items) {
    const sessionsByBase = new Map();
    items.forEach((item) => {
      const base = item.base || item.spectrum_file || "Spectrum";
      if (!sessionsByBase.has(base)) {
        sessionsByBase.set(base, {
          id: base,
          base,
          date: String(item.created_at || "").slice(0, 10),
          mvi_file: item.mvi_file || "",
          spectra: [],
        });
      }
      const session = sessionsByBase.get(base);
      session.spectra.push(item);
      if (!session.mvi_file && item.mvi_file) session.mvi_file = item.mvi_file;
    });
    return [...sessionsByBase.values()].sort((a, b) => String(b.date).localeCompare(String(a.date)));
  }

  function mviDisplayName(session) {
    return session?.mvi_file || `${session?.base || "MVI"} .txt`.replace(" .", ".");
  }

  function getControlState() {
    const inputs = [...(el.controls?.querySelectorAll("input") || [])];
    const normalize = Boolean(inputs[0]?.checked);
    const offset = Boolean(inputs[1]?.checked);
    const alpha = clamp(Number(inputs[2]?.value || 100), 25, 100) / 100;
    const lineWidth = clamp(Number(inputs[3]?.value || 2.8), 0.8, 5);
    const sgWindow = clamp(Math.round(Number(inputs[4]?.value || 5)), 3, 31);
    const offsetPercent = clamp(Number(inputs[5]?.value || 18), 0, 100);
    return {
      normalize,
      offset,
      alpha,
      lineWidth,
      sgWindow: sgWindow % 2 === 0 ? sgWindow + 1 : sgWindow,
      offsetPercent,
    };
  }

  function setSpectrumOffsetEnabled(enabled) {
    const inputs = [...(el.controls?.querySelectorAll("input") || [])];
    if (inputs[1]) inputs[1].checked = Boolean(enabled);
  }

  function updateControlLabels() {
    const inputs = [...(el.controls?.querySelectorAll("input") || [])];
    const labels = [...(el.controls?.querySelectorAll(".review-slider b") || [])];
    if (labels[0]) labels[0].textContent = `${inputs[2]?.value || 100}%`;
    if (labels[1]) labels[1].textContent = `${Number(inputs[3]?.value || 2.8).toFixed(1)}`;
    if (labels[2]) labels[2].textContent = `${inputs[4]?.value || 5}`;
    if (labels[3]) labels[3].textContent = `${inputs[5]?.value || 18}%`;
  }

  function resetVisibleSpectrumChannels(channels) {
    state.visibleSpectrumChannels = new Set(channels || []);
  }

  function spectrumItemByPath(path) {
    return state.sessions
      .flatMap((session) => session.spectra || [])
      .find((entry) => entry.spectrum_path === path) || null;
  }

  function selectedSpectrumPathList() {
    const paths = [...state.selectedSpectrumPaths].filter(Boolean);
    if (paths.length === 0 && state.selectedSpectrumPath) return [state.selectedSpectrumPath];
    return paths;
  }

  function selectedSpectrumEntries() {
    return selectedSpectrumPathList()
      .map((path) => ({
        path,
        item: spectrumItemByPath(path),
        data: state.spectrumDataByPath.get(path) || (path === state.selectedSpectrumPath ? state.spectrumData : null),
      }))
      .filter((entry) => entry.data && Array.isArray(entry.data.rows) && entry.data.rows.length > 0);
  }

  function selectedSpectrumChannelUnion(entries = selectedSpectrumEntries()) {
    const channels = [];
    entries.forEach((entry) => {
      (entry.data?.channels || []).forEach((channel) => {
        if (!channels.includes(channel)) channels.push(channel);
      });
    });
    if (channels.length === 0 && state.spectrumData?.channels) return state.spectrumData.channels;
    return channels;
  }

  function selectedSpectrumChannels(channels) {
    const available = channels || [];
    if (state.visibleSpectrumChannels.size === 0) return [];
    return available.filter((channel) => state.visibleSpectrumChannels.has(channel));
  }

  function toggleSpectrumChannel(channel) {
    if (!channel) return;
    if (state.visibleSpectrumChannels.has(channel)) {
      state.visibleSpectrumChannels.delete(channel);
    } else {
      state.visibleSpectrumChannels.add(channel);
    }
    renderSpectrumPlot();
  }

  function renderChannelSelector() {
    if (!el.channelSelector) return;
    const channels = selectedSpectrumChannelUnion();
    if (channels.length === 0) {
      el.channelSelector.innerHTML = `<span class="spectrum-channel-empty">No channels</span>`;
      return;
    }
    el.channelSelector.innerHTML = channels.map((channel, index) => {
      const active = state.visibleSpectrumChannels.has(channel);
      const kind = channelKind(channel);
      return `
        <button class="spectrum-channel-chip ${active ? "active" : ""} ${kind}" type="button" data-spectrum-channel="${escapeHtml(channel)}" style="--channel-color:${COLORS[index % COLORS.length]}">
          <span></span>${escapeHtml(channel)}<em>${kind === "phase" ? "PHASE" : "AMP"}</em>
        </button>
      `;
    }).join("");
    el.channelSelector.querySelectorAll("[data-spectrum-channel]").forEach((button) => {
      button.addEventListener("click", () => toggleSpectrumChannel(button.dataset.spectrumChannel));
    });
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
        if (Math.abs(augmented[row][pivotIndex]) > Math.abs(augmented[bestRow][pivotIndex])) bestRow = row;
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
        for (let col = 0; col < size * 2; col += 1) augmented[row][col] -= factor * augmented[pivotIndex][col];
      }
    }
    return augmented.map((row) => row.slice(size));
  }

  function savgolCoefficients(windowSize, order = 2) {
    const key = `${windowSize}:${order}`;
    if (state.coeffCache.has(key)) return state.coeffCache.get(key);
    const half = Math.floor(windowSize / 2);
    const offsets = Array.from({ length: windowSize }, (_, index) => index - half);
    const terms = Math.min(order, windowSize - 1) + 1;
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
      for (let term = 0; term < terms; term += 1) coeff += inverse[0][term] * (x ** term);
      return coeff;
    });
    state.coeffCache.set(key, coeffs);
    return coeffs;
  }

  function smoothPoints(points, windowSize) {
    if (points.length < windowSize) return points.map((point) => ({ ...point }));
    const coeffs = savgolCoefficients(windowSize, 2);
    if (!coeffs) return points.map((point) => ({ ...point }));
    const half = Math.floor(windowSize / 2);
    return points.map((point, index) => {
      if (index < half || index > points.length - half - 1) return { ...point };
      const y = coeffs.reduce((sum, coeff, offset) => sum + coeff * points[index + offset - half].y, 0);
      return { ...point, y };
    });
  }

  function channelKind(channel) {
    return /theta|phase|phi/i.test(String(channel || "")) ? "phase" : "amplitude";
  }

  function compactChannelLabel(channel) {
    return String(channel || "")
      .replace(/GenLockin\s*/i, "GL ")
      .replace(/Theta/i, "Th")
      .replace(/Amplitude/i, "Amp")
      .replace(/\s+/g, " ")
      .trim();
  }

  function setupPlotCanvas(label = "TR spectrum plot") {
    if (!el.preview) return null;
    el.preview.innerHTML = `<canvas class="spectrum-canvas" role="img" aria-label="${escapeHtml(label)}"></canvas>`;
    const canvas = el.preview.querySelector("canvas");
    const ctx = canvas?.getContext("2d");
    if (!canvas || !ctx) return null;
    const rect = el.preview.getBoundingClientRect();
    const width = Math.max(420, Math.round(rect.width || 760));
    const height = Math.max(420, Math.round(rect.height || 520));
    const dpr = Math.max(1, Math.min(window.devicePixelRatio || 1, 2));
    canvas.width = Math.round(width * dpr);
    canvas.height = Math.round(height * dpr);
    canvas.style.width = "100%";
    canvas.style.height = "100%";
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    return { canvas, ctx, width, height };
  }

  function renderEmptyPlot(message = "No spectrum selected") {
    const plot = setupPlotCanvas("TR spectrum plot");
    if (!plot) return;
    const { ctx, width, height } = plot;
    ctx.fillStyle = "#d8e1ee";
    ctx.fillRect(0, 0, width, height);
    ctx.fillStyle = "#1b2a44";
    ctx.font = "900 16px sans-serif";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(message, width / 2, height / 2);
  }

  function renderSpectrumPlot() {
    updateControlLabels();
    renderChannelSelector();
    const entries = selectedSpectrumEntries();
    if (entries.length === 0) {
      renderEmptyPlot();
      return;
    }
    const controls = getControlState();
    const channels = selectedSpectrumChannelUnion(entries);
    const visibleChannels = selectedSpectrumChannels(channels);
    if (visibleChannels.length === 0) {
      renderEmptyPlot("No channel selected");
      return;
    }
    const curves = entries.flatMap((entry, spectrumIndex) => {
      const entryChannels = entry.data?.channels || [];
      return visibleChannels.map((channel) => {
        if (!entryChannels.includes(channel)) return null;
        const channelIndex = channels.indexOf(channel);
        const points = entry.data.rows
          .filter((row) => row.valid?.[channel] && Number.isFinite(Number(row.values?.[channel])))
          .map((row) => ({
            x: Number(row.delay_ps),
            y: Number(row.values[channel]),
          }));
        if (controls.normalize && points.length > 1) {
          const ys = points.map((point) => point.y);
          const min = Math.min(...ys);
          const max = Math.max(...ys);
          const span = Math.max(max - min, 1e-12);
          points.forEach((point) => {
            point.y = (point.y - min) / span;
          });
        }
        if (controls.offset) {
          points.forEach((point) => {
            point.y += spectrumIndex * (controls.offsetPercent / 100);
          });
        }
        return {
          channel,
          points,
          color: COLORS[channelIndex % COLORS.length],
          kind: channelKind(channel),
          spectrumIndex,
          spectrumLabel: spectrumLabel(entry.item || entry.data),
        };
      }).filter(Boolean);
    }).filter((curve) => curve.points.length > 0);

    if (curves.length === 0) {
      renderEmptyPlot("No valid channel data");
      return;
    }

    const plotCanvas = setupPlotCanvas("TR spectrum plot");
    if (!plotCanvas) return;
    const { ctx, width, height } = plotCanvas;
    const allPoints = curves.flatMap((curve) => curve.points);
    let xMin = Math.min(...allPoints.map((point) => point.x));
    let xMax = Math.max(...allPoints.map((point) => point.x));
    if (Math.abs(xMax - xMin) < 1e-12) {
      xMin -= 1;
      xMax += 1;
    }

    ctx.fillStyle = "#d8e1ee";
    ctx.fillRect(0, 0, width, height);
    const amplitudeCurves = curves.filter((curve) => curve.kind !== "phase");
    const phaseCurves = curves.filter((curve) => curve.kind === "phase");
    const margin = { left: 44, right: phaseCurves.length ? 48 : 18, top: 58, bottom: 38 };
    const plotWidth = width - margin.left - margin.right;
    const plotHeight = height - margin.top - margin.bottom;
    const scaleX = (x) => margin.left + ((x - xMin) / (xMax - xMin)) * plotWidth;

    const rangeFor = (rangeCurves, fallbackCurves) => {
      const targetCurves = rangeCurves.length ? rangeCurves : fallbackCurves;
      const points = targetCurves.flatMap((curve) => curve.points);
      let yMin = Math.min(...points.map((point) => point.y));
      let yMax = Math.max(...points.map((point) => point.y));
      if (Math.abs(yMax - yMin) < 1e-12) {
        yMin -= 0.5;
        yMax += 0.5;
      }
      const yPad = (yMax - yMin) * 0.12;
      return { min: yMin - yPad, max: yMax + yPad };
    };
    const amplitudeRange = rangeFor(amplitudeCurves, curves);
    const phaseRange = rangeFor(phaseCurves, amplitudeCurves.length ? amplitudeCurves : curves);
    const scaleAmplitudeY = (y) => margin.top + plotHeight - ((y - amplitudeRange.min) / (amplitudeRange.max - amplitudeRange.min)) * plotHeight;
    const scalePhaseY = (y) => margin.top + plotHeight - ((y - phaseRange.min) / (phaseRange.max - phaseRange.min)) * plotHeight;
    const scaleYFor = (curve) => curve.kind === "phase" ? scalePhaseY : scaleAmplitudeY;

    ctx.strokeStyle = "rgba(41, 57, 84, 0.15)";
    ctx.lineWidth = 1;
    for (let i = 0; i <= 4; i += 1) {
      const x = margin.left + (plotWidth / 4) * i;
      const y = margin.top + (plotHeight / 4) * i;
      ctx.beginPath();
      ctx.moveTo(x, margin.top);
      ctx.lineTo(x, margin.top + plotHeight);
      ctx.moveTo(margin.left, y);
      ctx.lineTo(margin.left + plotWidth, y);
      ctx.stroke();
    }

    ctx.strokeStyle = "#1b2a44";
    ctx.lineWidth = 1.3;
    ctx.beginPath();
    ctx.moveTo(margin.left, margin.top);
    ctx.lineTo(margin.left, margin.top + plotHeight);
    ctx.lineTo(margin.left + plotWidth, margin.top + plotHeight);
    if (phaseCurves.length) {
      ctx.moveTo(margin.left + plotWidth, margin.top);
      ctx.lineTo(margin.left + plotWidth, margin.top + plotHeight);
    }
    ctx.stroke();

    ctx.fillStyle = "#2563eb";
    ctx.font = "900 12px sans-serif";
    ctx.textAlign = "left";
    ctx.textBaseline = "top";
    ctx.fillText("Amplitude", margin.left + 6, margin.top + 6);
    if (phaseCurves.length) {
      ctx.fillStyle = "#ef4444";
      ctx.textAlign = "right";
      ctx.fillText("Phase / Theta", margin.left + plotWidth - 6, margin.top + 6);
    }

    ctx.font = "850 10px sans-serif";
    ctx.textBaseline = "middle";
    ctx.fillStyle = "#1b2a44";
    ctx.textAlign = "right";
    [0, 0.5, 1].forEach((ratio) => {
      const y = margin.top + plotHeight - plotHeight * ratio;
      const value = amplitudeRange.min + (amplitudeRange.max - amplitudeRange.min) * ratio;
      ctx.fillText(formatNumber(value, Math.abs(value) >= 10 ? 1 : 3), margin.left - 7, y);
    });
    if (phaseCurves.length) {
      ctx.textAlign = "left";
      [0, 0.5, 1].forEach((ratio) => {
        const y = margin.top + plotHeight - plotHeight * ratio;
        const value = phaseRange.min + (phaseRange.max - phaseRange.min) * ratio;
        ctx.fillText(formatNumber(value, Math.abs(value) >= 10 ? 1 : 3), margin.left + plotWidth + 7, y);
      });
    }

    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    curves.forEach((curve) => {
      const windowSize = Math.min(controls.sgWindow, curve.points.length % 2 === 0 ? curve.points.length - 1 : curve.points.length);
      const smooth = smoothPoints(curve.points, windowSize);
      const scaleY = scaleYFor(curve);
      ctx.globalAlpha = controls.alpha;
      ctx.strokeStyle = curve.color;
      ctx.lineWidth = controls.lineWidth;
      ctx.setLineDash(curve.spectrumIndex % 3 === 1 ? [7, 4] : curve.spectrumIndex % 3 === 2 ? [2, 3] : []);
      ctx.beginPath();
      smooth.forEach((point, index) => {
        const x = scaleX(point.x);
        const y = scaleY(point.y);
        if (index === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      });
      ctx.stroke();
      ctx.setLineDash([]);

      const radius = Math.max(2.0, controls.lineWidth * 0.75);
      ctx.globalAlpha = Math.min(controls.alpha, 0.74);
      ctx.fillStyle = curve.color;
      curve.points.forEach((point) => {
        ctx.beginPath();
        ctx.arc(scaleX(point.x), scaleY(point.y), radius, 0, Math.PI * 2);
        ctx.fill();
      });
      ctx.globalAlpha = 1;
    });

    let legendX = margin.left;
    let legendY = 18;
    ctx.font = "850 10px sans-serif";
    ctx.textAlign = "left";
    ctx.textBaseline = "middle";
    curves.forEach((curve) => {
      const spectrumShort = String(curve.spectrumLabel || "").replace(/^Spectrum\s+/i, "");
      const label = curve.kind === "phase" ? `${spectrumShort} ${compactChannelLabel(curve.channel)} R` : `${spectrumShort} ${compactChannelLabel(curve.channel)} L`;
      const labelWidth = ctx.measureText(label).width + 24;
      if (legendX + labelWidth > width - 14) {
        legendX = margin.left;
        legendY += 16;
      }
      ctx.fillStyle = curve.color;
      ctx.beginPath();
      ctx.arc(legendX + 5, legendY, 3.5, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = curve.kind === "phase" ? "#b91c1c" : "#1d4ed8";
      ctx.fillText(label, legendX + 13, legendY);
      legendX += labelWidth;
    });

    const axisY = height - 14;
    ctx.fillStyle = "#1b2a44";
    ctx.font = "900 12px sans-serif";
    ctx.textAlign = "left";
    ctx.fillText(`${formatNumber(xMin, 2)} ps`, margin.left, height - 28);
    ctx.textAlign = "right";
    ctx.fillText(`${formatNumber(xMax, 2)} ps`, margin.left + plotWidth, height - 28);
    ctx.textAlign = "center";
    ctx.fillText("Delay time (ps)", margin.left + plotWidth / 2, axisY);
  }

  function renderSelectedEmpty(title, detail, status = "Idle") {
    state.spectrumData = null;
    state.spectrumDataByPath.clear();
    state.selectedSpectrumPaths.clear();
    if (el.selectedTitle) el.selectedTitle.textContent = title;
    if (el.selectedMeta) el.selectedMeta.textContent = detail;
    if (el.statusPill) el.statusPill.textContent = status;
  }

  function selectedSpectrumSummary(item, data) {
    const channels = data?.channels || item?.channels || [];
    const rows = data?.rows?.length || item?.actual_points || item?.row_count || 0;
    const direction = data?.metadata?.Direction || item?.direction || "--";
    const created = data?.metadata?.CreatedAt || item?.created_at || "--";
    return `${channels.join(" / ") || "channels"} | ${rows} pts | ${direction} | ${created}`;
  }

  function updateSelectedSpectrumHeader(item, data) {
    const paths = selectedSpectrumPathList();
    if (paths.length > 1) {
      const labels = paths.map((path) => spectrumLabel(spectrumItemByPath(path) || { spectrum_path: path }));
      if (el.selectedTitle) el.selectedTitle.textContent = `Compare ${paths.length} spectra`;
      if (el.selectedMeta) el.selectedMeta.textContent = `${labels.slice(0, 5).join(" / ")}${labels.length > 5 ? " / ..." : ""} | primary ${item ? spectrumLabel(item) : spectrumLabel(data)}`;
      if (el.statusPill) el.statusPill.textContent = "Compare";
      return;
    }
    if (el.selectedTitle) el.selectedTitle.textContent = item ? spectrumLabel(item) : spectrumLabel(data);
    if (el.selectedMeta) el.selectedMeta.textContent = selectedSpectrumSummary(item, data);
    if (el.statusPill) el.statusPill.textContent = "Loaded";
  }

  function renderImageMarkers(session) {
    if (!el.imageFrame) return;
    const spectra = session?.spectra || [];
    const images = session?.images || [];
    const selectedImage = images.find((image) => image.channel === state.selectedImageChannel) || images[0] || null;
    if (selectedImage) state.selectedImageChannel = selectedImage.channel;
    const markers = spectra.filter(markerHasPosition).map((item) => {
      const marker = item.marker || {};
      const left = Number(marker.left_pct);
      const top = Number(marker.top_pct);
      const active = state.selectedSpectrumPaths.has(item.spectrum_path);
      const primary = item.spectrum_path === state.selectedSpectrumPath;
      const title = `${spectrumLabel(item)} | ${markerPositionLabel(item)}`;
      return `<div class="map-marker ${active ? "active" : ""} ${primary ? "primary" : ""}" data-spectrum-path="${escapeHtml(item.spectrum_path)}" title="${escapeHtml(title)}" style="left:${left.toFixed(3)}%; top:${top.toFixed(3)}%;"><span class="marker-label">${escapeHtml(markerNumberLabel(item))}</span></div>`;
    }).join("");
    const badge = `
      <div class="image-processing-badge">
        <span>${escapeHtml(selectedImage?.label || "MVI image")}</span>
        <strong>${escapeHtml(imageCorrectionLabel())}</strong>
      </div>
    `;
    const scale = `<div class="image-scale"><div class="scale-bar"></div><span>2.0 um</span></div>`;
    const image = selectedImage
      ? `<canvas class="mvi-data-canvas" role="img" aria-label="${escapeHtml(selectedImage.label)} raw MVI data map"></canvas>`
      : `<div class="mvi-empty-note">No MVI cache image found for this session.<br />Expected files like ${escapeHtml(session?.base || "base")}TopographyFwd.int.cache.bmp</div>`;
    el.imageFrame.innerHTML = `${image}${badge}${markers || ""}${scale}`;
    el.imageFrame.querySelectorAll(".map-marker[data-spectrum-path]").forEach((marker) => {
      marker.addEventListener("click", () => toggleSpectrumComparison(marker.dataset.spectrumPath));
    });
    if (selectedImage) renderMviImageData(session, selectedImage);
  }

  function renderImageControls() {
    if (!el.imageControls) return;
    const colormaps = [
      ["blueorange", "Cmap: blue-orange"],
      ["turbo", "Cmap: turbo"],
      ["gray", "Cmap: gray"],
      ["afmhot", "Cmap: afmhot"],
      ["magma", "Cmap: magma"],
      ["viridis", "Cmap: viridis"],
      ["plasma", "Cmap: plasma"],
      ["cividis", "Cmap: cividis"],
    ];
    el.imageControls.innerHTML = `
      <div class="image-control-title">
        <span>Image controls</span>
        <strong>${escapeHtml(imageCorrectionLabel())}</strong>
      </div>
      <select class="flatten-select cmap-select" aria-label="Image colormap">
        ${colormaps.map(([value, label]) => `<option value="${value}" ${state.imageProcessing.colormap === value ? "selected" : ""}>${label}</option>`).join("")}
      </select>
      <div class="image-control-actions">
        <button class="review-chip ${state.imageProcessing.appliedFlatten === "line1" ? "active" : ""}" data-image-action="toggle-flatten" type="button">Flatten</button>
        <button class="review-chip" data-image-action="reset" type="button">Reset</button>
        <button class="review-chip ${state.imageProcessing.autoContrast ? "active" : ""}" data-image-action="auto-contrast" type="button">Auto contrast</button>
      </div>
    `;
    el.imageControls.querySelector(".cmap-select")?.addEventListener("change", (event) => {
      state.imageProcessing.colormap = event.target.value || "blueorange";
      renderDatasets();
    });
  }

  function renderImageToolbar(session) {
    if (!el.imageToolbar) return;
    const images = session?.images || [];
    const buttons = images.length
      ? images.map((image) => `<button class="review-chip ${image.channel === state.selectedImageChannel ? "active" : ""}" data-image-channel="${escapeHtml(image.channel)}" type="button">${escapeHtml(image.label)}</button>`).join("")
      : `<button class="review-chip" type="button" disabled>No MVI cache</button>`;
    el.imageToolbar.innerHTML = `
      <div class="image-toolbar-row channel-row">
        ${buttons}
      </div>
    `;
    el.imageToolbar.querySelectorAll("[data-image-channel]").forEach((button) => {
      button.addEventListener("click", () => {
        state.selectedImageChannel = button.dataset.imageChannel;
        renderDatasets();
      });
    });
  }

  function runImageAction(action) {
    if (action === "toggle-flatten") {
      state.imageProcessing.appliedFlatten = state.imageProcessing.appliedFlatten === "line1" ? "cache" : "line1";
    } else if (action === "reset") {
      state.imageProcessing.appliedFlatten = "cache";
      state.imageProcessing.autoContrast = false;
      state.imageProcessing.colormap = "blueorange";
    } else if (action === "auto-contrast") {
      state.imageProcessing.autoContrast = !state.imageProcessing.autoContrast;
    } else {
      return;
    }
    state.imageProcessing.version += 1;
    renderDatasets();
  }

  function renderMarkerStrip(session) {
    if (!el.markerStrip) return;
    const spectra = session?.spectra || [];
    if (spectra.length === 0) {
      el.markerStrip.innerHTML = `<div class="marker-token"><strong>No spectra</strong><span>Acquire data first</span></div>`;
      return;
    }
    let visibleSpectra = spectra;
    if (state.markerFilter === "notes") {
      visibleSpectra = spectra.filter((item) => item.note || item.notes);
    }
    if (visibleSpectra.length === 0) {
      const message = state.markerFilter === "notes" ? "No notes saved for this session." : "No spectra in this view.";
      el.markerStrip.innerHTML = `<div class="marker-token"><strong>Empty</strong><span>${escapeHtml(message)}</span></div>`;
      return;
    }
    el.markerStrip.innerHTML = visibleSpectra.map((item) => `
      <div class="marker-token ${state.selectedSpectrumPaths.has(item.spectrum_path) ? "active" : ""} ${item.spectrum_path === state.selectedSpectrumPath ? "primary" : ""}" data-spectrum-path="${escapeHtml(item.spectrum_path)}">
        <strong>${escapeHtml(spectrumLabel(item))}</strong>
        <span>${escapeHtml(markerPositionLabel(item))} | ${formatPointCount(item)}</span>
      </div>
    `).join("");
    el.markerStrip.querySelectorAll(".marker-token[data-spectrum-path]").forEach((token) => {
      token.addEventListener("click", () => toggleSpectrumComparison(token.dataset.spectrumPath));
    });
  }

  function renderMarkerFilters() {
    if (!el.markerFilterRow) return;
    const filters = [
      ["all", "Show all"],
      ["notes", "Notes"],
    ];
    el.markerFilterRow.innerHTML = filters.map(([value, label]) => (
      `<button class="review-chip ${state.markerFilter === value ? "active" : ""}" type="button" data-marker-filter="${value}">${label}</button>`
    )).join("");
  }

  function renderDatasets() {
    if (el.tree) {
      if (state.sessions.length === 0) {
        el.tree.innerHTML = `
          <article class="dataset-session">
            <div class="dataset-session-head">
              <div><strong>No spectra found</strong><span>Acquire and save a spectrum first.</span></div>
            </div>
          </article>
        `;
      } else {
        el.tree.innerHTML = state.sessions.map((session) => `
          <article class="dataset-session ${session.id === state.selectedSessionId ? "active" : ""}" data-session-id="${escapeHtml(session.id)}">
            <div class="dataset-session-head">
              <div>
                <strong>${escapeHtml(mviDisplayName(session))}</strong>
                <span>${escapeHtml(session.date || "--")}</span>
              </div>
              <span class="dataset-count">${session.spectra?.length || 0} spectra</span>
            </div>
          </article>
        `).join("");
      }
    }
    const session = state.sessions.find((entry) => entry.id === state.selectedSessionId) || state.sessions[0] || null;
    if (session?.images?.length && !session.images.some((image) => image.channel === state.selectedImageChannel)) {
      state.selectedImageChannel = session.images[0].channel;
    }
    const selectedImage = session?.images?.find((image) => image.channel === state.selectedImageChannel) || session?.images?.[0] || null;
    if (el.imageSubtitle) el.imageSubtitle.textContent = session ? `${selectedImage?.label || "MVI image pending"} / ${session.base || session.id}` : "No dataset selected";
    if (el.imageFooter) {
      const primary = spectrumItemByPath(state.selectedSpectrumPath) || session?.spectra?.[0] || null;
      const marker = primary?.marker || {};
      const px = markerHasPosition(primary) ? `${Math.round(Number(marker.pixel_x))}, ${Math.round(Number(marker.pixel_y))}` : "--";
      const sx = safeNumber(marker.scanner_x_um);
      const sy = safeNumber(marker.scanner_y_um);
      const scannerLabel = sx !== null && sy !== null ? `${sx.toFixed(2)} / ${sy.toFixed(2)} um` : "-- / -- um";
      const placedCount = (session?.spectra || []).filter(markerHasPosition).length;
      const totalCount = session?.spectra?.length || 0;
      el.imageFooter.innerHTML = `
        <div class="metric-card"><span>Pixel</span><strong>${escapeHtml(px)}</strong></div>
        <div class="metric-card"><span>Scanner X/Y</span><strong>${escapeHtml(scannerLabel)}</strong></div>
        <div class="metric-card"><span>Spectra</span><strong>${placedCount}/${totalCount} placed</strong></div>
      `;
    }
    renderImageToolbar(session);
    renderImageControls();
    renderImageMarkers(session);
    renderMarkerFilters();
    renderMarkerStrip(session);
  }

  async function collectFilesFromDirectoryHandle(directoryHandle, prefix = "") {
    const entries = [];
    for await (const [name, handle] of directoryHandle.entries()) {
      const relativePath = prefix ? `${prefix}/${name}` : name;
      if (handle.kind === "directory") {
        entries.push(...await collectFilesFromDirectoryHandle(handle, relativePath));
      } else {
        entries.push({
          file: await handle.getFile(),
          path: relativePath,
        });
      }
    }
    return entries;
  }

  function chooseDirectoryWithInput() {
    return new Promise((resolve, reject) => {
      const input = el.folderInput;
      if (!input) {
        reject(new Error("Folder picker input is not available in this browser."));
        return;
      }
      input.value = "";
      const cleanup = () => {
        input.removeEventListener("change", onChange);
        input.removeEventListener("cancel", onCancel);
      };
      const onChange = () => {
        cleanup();
        const selectedFiles = input.files ? [...input.files] : [];
        resolve(selectedFiles.map((file) => ({
          file,
          path: file.webkitRelativePath || file.name,
        })));
      };
      const onCancel = () => {
        cleanup();
        reject(new Error("Folder selection canceled."));
      };
      input.addEventListener("change", onChange, { once: true });
      input.addEventListener("cancel", onCancel, { once: true });
      input.click();
    });
  }

  async function chooseSpectrumFolder() {
    if ("showDirectoryPicker" in window) {
      const directoryHandle = await window.showDirectoryPicker({ mode: "read" });
      const allFiles = await collectFilesFromDirectoryHandle(directoryHandle);
      return {
        rootLabel: directoryHandle.name,
        allFiles,
      };
    }
    const allFiles = await chooseDirectoryWithInput();
    const rootLabel = allFiles[0]?.path?.split(/[\\/]/)[0] || "Selected folder";
    return { rootLabel, allFiles };
  }

  async function loadLocalFolder() {
    const originalText = el.openFolder?.textContent || "Open folder";
    try {
      if (el.openFolder) {
        el.openFolder.disabled = true;
        el.openFolder.textContent = "Selecting...";
      }
      state.localFiles.clear();
      const payload = await apiRequest("/review/select_folder");
      const review = payload.review || {};
      if (!payload.selected) {
        setScanStatus("Folder selection canceled. Root folder was not changed.");
        return;
      }
      if (el.openFolder) el.openFolder.textContent = "Reading...";
      state.sessions = review.sessions || [];
      const firstSession = state.sessions[0];
      const firstSpectrum = firstSession?.spectra?.[0];
      state.selectedSessionId = firstSession?.id || "";
      state.selectedSpectrumPath = firstSpectrum?.spectrum_path || "";
      state.selectedSpectrumPaths = new Set(firstSpectrum ? [firstSpectrum.spectrum_path] : []);
      state.spectrumDataByPath.clear();
      if (el.root) el.root.textContent = review.root || "--";
      const imageCount = (review.sessions || []).reduce((sum, session) => sum + (session.images?.length || 0), 0);
      setScanStatus(`Selected root: ${review.root || "--"} | matched ${review.items?.length || 0} delaylim spectrum txt files | found ${imageCount} MVI cache images.`);
      renderDatasets();

      if (firstSpectrum) {
        await loadSpectrum(firstSpectrum.spectrum_path, { replace: true });
      } else {
        const detail = "No *_delaylim_spectrum*.txt files found in the selected root.";
        renderSelectedEmpty("No spectrum selected", detail, "Empty");
        renderEmptyPlot("No spectra found in selected folder");
      }
    } catch (error) {
      if (error.name !== "AbortError") {
        renderSelectedEmpty("Folder not loaded", error.message, "Idle");
      }
    } finally {
      if (el.openFolder) {
        el.openFolder.disabled = false;
        el.openFolder.textContent = originalText;
      }
    }
  }

  async function loadDatasets() {
    if (el.tree) {
      el.tree.innerHTML = `<article class="dataset-session"><strong>Loading...</strong></article>`;
    }
    try {
      const payload = await apiRequest("/review/datasets");
      const review = payload.review || {};
      state.sessions = review.sessions || [];
      if (el.root) el.root.textContent = review.root || "--";
      const imageCount = state.sessions.reduce((sum, session) => sum + (session.images?.length || 0), 0);
      setScanStatus(`Server scan matched ${review.items?.length || 0} delaylim spectrum txt files and ${imageCount} MVI cache images.`);
      const firstSession = state.sessions[0];
      const firstSpectrum = firstSession?.spectra?.[0];
      state.selectedSessionId = firstSession?.id || "";
      state.selectedSpectrumPath = firstSpectrum?.spectrum_path || "";
      state.selectedSpectrumPaths = new Set(firstSpectrum ? [firstSpectrum.spectrum_path] : []);
      state.spectrumDataByPath.clear();
      renderDatasets();
      if (firstSpectrum) {
        await loadSpectrum(firstSpectrum.spectrum_path, { replace: true });
      } else {
        renderSelectedEmpty("No spectrum selected", "No saved delaylim spectra found in the current review root.", "Empty");
        renderEmptyPlot("No saved spectra found");
      }
    } catch (error) {
      state.sessions = [];
      state.selectedSessionId = "";
      state.selectedSpectrumPath = "";
      state.selectedSpectrumPaths.clear();
      state.spectrumDataByPath.clear();
      if (el.tree) {
        el.tree.innerHTML = `<article class="dataset-session"><strong>Load failed</strong><span>${escapeHtml(error.message)}</span></article>`;
      }
      renderImageMarkers(null);
      renderMarkerStrip(null);
      renderSelectedEmpty("Review API unavailable", error.message, "Offline");
      renderEmptyPlot("Review API not available");
    }
  }

  async function loadSpectrum(path, options = {}) {
    if (!path) return;
    const append = Boolean(options.append);
    if (!append) {
      state.selectedSpectrumPaths = new Set([path]);
    } else {
      state.selectedSpectrumPaths.add(path);
    }
    setSpectrumOffsetEnabled(state.selectedSpectrumPaths.size > 1);
    state.selectedSpectrumPath = path;
    const item = state.sessions.flatMap((session) => session.spectra || []).find((entry) => entry.spectrum_path === path);
    if (item) state.selectedSessionId = state.sessions.find((session) => (session.spectra || []).includes(item))?.id || state.selectedSessionId;
    if (el.selectedTitle) el.selectedTitle.textContent = item ? spectrumLabel(item) : "Loading spectrum";
    if (el.selectedMeta) el.selectedMeta.textContent = "Loading spectrum data...";
    if (state.spectrumDataByPath.has(path)) {
      state.spectrumData = state.spectrumDataByPath.get(path);
      if (!append || state.visibleSpectrumChannels.size === 0) resetVisibleSpectrumChannels(selectedSpectrumChannelUnion());
      updateSelectedSpectrumHeader(item, state.spectrumData);
      renderDatasets();
      renderSpectrumPlot();
      return;
    }
    if (state.localFiles.has(path)) {
      const local = state.localFiles.get(path);
      state.spectrumData = local.data;
      state.spectrumDataByPath.set(path, state.spectrumData);
      if (!append || state.visibleSpectrumChannels.size === 0) resetVisibleSpectrumChannels(selectedSpectrumChannelUnion());
      updateSelectedSpectrumHeader(local.item, state.spectrumData);
      renderDatasets();
      renderSpectrumPlot();
      return;
    }
    try {
      const payload = await apiRequest(`/review/spectrum?file=${encodeURIComponent(path)}`);
      state.spectrumData = payload.spectrum_data || null;
      state.spectrumDataByPath.set(path, state.spectrumData);
      if (!append || state.visibleSpectrumChannels.size === 0) resetVisibleSpectrumChannels(selectedSpectrumChannelUnion());
      updateSelectedSpectrumHeader(item, state.spectrumData);
      renderDatasets();
      renderSpectrumPlot();
    } catch (error) {
      if (el.selectedMeta) el.selectedMeta.textContent = error.message;
      if (el.statusPill) el.statusPill.textContent = "Error";
      renderEmptyPlot("Failed to load spectrum");
    }
  }

  async function toggleSpectrumComparison(path) {
    if (!path) return;
    if (state.selectedSpectrumPaths.has(path) && state.selectedSpectrumPaths.size > 1) {
      state.selectedSpectrumPaths.delete(path);
      if (state.selectedSpectrumPath === path) {
        state.selectedSpectrumPath = selectedSpectrumPathList()[0] || "";
        state.spectrumData = state.spectrumDataByPath.get(state.selectedSpectrumPath) || null;
      }
      setSpectrumOffsetEnabled(state.selectedSpectrumPaths.size > 1);
      updateSelectedSpectrumHeader(spectrumItemByPath(state.selectedSpectrumPath), state.spectrumData);
      renderDatasets();
      renderSpectrumPlot();
      return;
    }
    await loadSpectrum(path, { append: state.selectedSpectrumPaths.size > 0 });
  }

  el.tree?.addEventListener("click", (event) => {
    const sessionEl = event.target.closest("[data-session-id]");
    if (sessionEl) {
      const session = state.sessions.find((entry) => entry.id === sessionEl.dataset.sessionId);
      state.selectedSessionId = session?.id || "";
      const firstSpectrum = session?.spectra?.[0];
      state.selectedSpectrumPaths = new Set(firstSpectrum ? [firstSpectrum.spectrum_path] : []);
      state.spectrumDataByPath.clear();
      renderDatasets();
      if (firstSpectrum) loadSpectrum(firstSpectrum.spectrum_path, { replace: true });
    }
  });

  el.markerFilterRow?.addEventListener("click", (event) => {
    const button = event.target.closest("[data-marker-filter]");
    if (!button) return;
    state.markerFilter = button.dataset.markerFilter || "all";
    renderDatasets();
  });

  el.imageToolbar?.addEventListener("click", (event) => {
    const button = event.target.closest("[data-image-channel]");
    if (!button) return;
    state.selectedImageChannel = button.dataset.imageChannel;
    renderDatasets();
  });

  el.imageControls?.addEventListener("click", (event) => {
    const actionButton = event.target.closest("[data-image-action]");
    if (!actionButton) return;
    event.preventDefault();
    runImageAction(actionButton.dataset.imageAction);
  });

  el.openFolder?.addEventListener("click", loadLocalFolder);
  el.refresh?.addEventListener("click", loadDatasets);
  el.controls?.addEventListener("input", renderSpectrumPlot);
  el.controls?.addEventListener("change", renderSpectrumPlot);

  applyTheme(getStoredTheme());
  updateControlLabels();
  loadDatasets();
})();
