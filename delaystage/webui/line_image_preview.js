(() => {
  const apiBase = window.DELAYLIM_API_BASE || "http://127.0.0.1:8765";
  const tab = document.getElementById("lineSpectrumTab");
  const refresh = document.getElementById("lineRefreshScan");
  const filename = document.getElementById("lineScanFile");
  const channelSelect = document.getElementById("lineImageChannel");
  const status = document.getElementById("lineImageStatus");
  const preview = document.getElementById("lineImagePreview");
  const canvas = document.getElementById("lineImageCanvas");
  const scannerXY = document.getElementById("lineScannerXY");
  const colors = [[13, 27, 48], [72, 111, 153], [221, 140, 69], [255, 239, 188]];
  let scan = null;
  let imageRequest = 0;

  async function requestScan(query = "") {
    const response = await fetch(`${apiBase}/spectrum/line_scan${query}`, { cache: "no-store" });
    const payload = await response.json();
    if (response.status === 404 && !query) {
      throw new Error("Restart Delay Stage to enable the latest scan API.");
    }
    if (!response.ok || !payload.ok) throw new Error(payload.error || `HTTP ${response.status}`);
    return payload;
  }

  function scannerPosition(geometry, u, v) {
    return window.PlanGeometry.scannerPosition(geometry, u, v);
  }

  function drawChannel(pixels, scan, channel) {
    const bytes = Uint8Array.from(atob(pixels), (char) => char.charCodeAt(0));
    const data = new DataView(bytes.buffer);
    const count = scan.width * scan.height;
    if (data.byteLength !== count * 4) throw new Error("Raster size differs from the scan header.");
    const valueAt = (i) => data.getInt32(i * 4, true) * channel.scale + channel.offset;
    let min = Infinity;
    let max = -Infinity;
    for (let i = 0; i < count; i += 1) {
      const value = valueAt(i);
      min = Math.min(min, value);
      max = Math.max(max, value);
    }
    const span = max - min;
    if (!Number.isFinite(span)) throw new Error("Invalid channel scale or offset.");

    canvas.width = scan.width;
    canvas.height = scan.height;
    canvas.style.setProperty("--scan-aspect", scan.width / scan.height);
    canvas.setAttribute("aria-label", `${channel.label} preview, ${scan.width} by ${scan.height} pixels`);
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("Canvas is unavailable.");
    const frame = ctx.createImageData(scan.width, scan.height);
    for (let i = 0; i < count; i += 1) {
      const colorIndex = span ? 3 * ((valueAt(i) - min) / span) : 1.5;
      const segment = Math.min(2, Math.floor(colorIndex));
      for (let rgb = 0; rgb < 3; rgb += 1) {
        const start = colors[segment][rgb];
        const end = colors[segment + 1][rgb];
        frame.data[4 * i + rgb] = start + (end - start) * (colorIndex - segment);
      }
      frame.data[4 * i + 3] = 255;
    }
    ctx.putImageData(frame, 0, 0);
  }

  async function renderChannel() {
    preview.dispatchEvent(new Event("plan-image-loading"));
    const request = ++imageRequest;
    const channel = scan?.channels[channelSelect.value];
    preview.hidden = true;
    scannerXY.textContent = "";
    if (!channel) return;
    status.textContent = `Reading ${channel.label}...`;
    const params = new URLSearchParams({ id: scan.id, channel: channelSelect.value });
    try {
      const payload = await requestScan(`?${params}`);
      if (request !== imageRequest) return;
      drawChannel(payload.pixels_base64, scan, channel);
      preview.hidden = false;
      preview.dispatchEvent(new CustomEvent("plan-image-ready", { detail: scan }));
      const geometry = scan.geometry ? `${scan.geometry.x_range_um.toFixed(3)} \u00d7 ${scan.geometry.y_range_um.toFixed(3)} \u00b5m | ${scan.geometry.angle_deg}\u00b0` : "Scanner coordinates unavailable";
      status.textContent = `${scan.width} x ${scan.height} px | ${geometry}`;
    } catch (error) {
      if (request === imageRequest) status.textContent = `Unable to read image: ${error.message}`;
    }
  }

  async function refreshScan() {
    if (refresh.disabled) return;
    if (!preview.dispatchEvent(new Event("plan-before-refresh", { cancelable: true }))) return;
    preview.dispatchEvent(new Event("plan-image-loading"));
    const previousLabel = scan?.channels[channelSelect.value]?.label;
    ++imageRequest;
    scan = null;
    refresh.disabled = true;
    filename.textContent = "No scan loaded";
    channelSelect.disabled = true;
    channelSelect.replaceChildren(new Option("No channel loaded", ""));
    preview.hidden = true;
    status.textContent = "Finding VistaScan's latest saved scan...";
    try {
      scan = (await requestScan()).scan;
      filename.textContent = scan.filename;
      channelSelect.replaceChildren(...scan.channels.map((channel, i) => new Option(channel.label, i)));
      const previous = scan.channels.findIndex((channel) => channel.label === previousLabel);
      const topo = scan.channels.findIndex((channel) => /^topography(?: fwd)?$/i.test(channel.label));
      channelSelect.value = String(previous >= 0 ? previous : Math.max(0, topo));
      channelSelect.disabled = false;
      await renderChannel();
    } catch (error) {
      status.textContent = error.message === "MVI add-on is not connected."
        ? "Connect the MVI add-on in Spectrum, then open Map / Plan."
        : `Unable to load latest scan: ${error.message}`;
    } finally {
      refresh.disabled = false;
    }
  }

  function showScannerPosition(event) {
    if (preview.hidden || !scan?.geometry) return;
    const rect = canvas.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    const u = Math.min(1, Math.max(0, (event.clientX - rect.left) / rect.width));
    const v = Math.min(1, Math.max(0, (event.clientY - rect.top) / rect.height));
    const { x, y } = scannerPosition(scan.geometry, u, v);
    scannerXY.textContent = `Scanner X ${x.toFixed(3)} \u00b5m | Y ${y.toFixed(3)} \u00b5m`;
  }

  tab.addEventListener("line-spectrum-opened", () => {
    if (!scan) refreshScan();
  });
  refresh.addEventListener("click", refreshScan);
  channelSelect.addEventListener("change", renderChannel);
  canvas.addEventListener("pointermove", showScannerPosition);
  canvas.addEventListener("pointerleave", () => { scannerXY.textContent = ""; });
})();
