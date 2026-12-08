(() => {
  const openFolder = document.getElementById("lineOpenFolder");
  const input = document.getElementById("lineFolderInput");
  const scanSelect = document.getElementById("lineScanFile");
  const channelSelect = document.getElementById("lineImageChannel");
  const status = document.getElementById("lineImageStatus");
  const preview = document.getElementById("lineImagePreview");
  const canvas = document.getElementById("lineImageCanvas");
  const utf8 = new TextDecoder();
  const legacy = new TextDecoder("windows-1252");
  let scans = [];
  let imageRequest = 0;

  function filePath(file) {
    return file.webkitRelativePath || file.name;
  }

  function fileDirectory(file) {
    const path = filePath(file);
    return path.slice(0, path.lastIndexOf("/") + 1);
  }

  function readNumber(raw, fallback) {
    if (!raw) return fallback;
    const value = Number(raw.split(";", 1)[0].trim());
    return Number.isFinite(value) ? value : fallback;
  }

  async function readScan(header, images) {
    const data = await header.arrayBuffer();
    let text = utf8.decode(data);
    if (text.includes("\uFFFD")) text = legacy.decode(data);

    const fields = new Map();
    const descriptions = [];
    let descriptor = null;
    for (const raw of text.split(/\r?\n/)) {
      const line = raw.trim();
      if (line === "FileDescBegin") {
        descriptor = new Map();
      } else if (line === "FileDescEnd" && descriptor) {
        descriptions.push(descriptor);
        descriptor = null;
      } else if (!line.startsWith(";")) {
        const colon = line.indexOf(":");
        if (colon >= 0) {
          (descriptor || fields).set(line.slice(0, colon).trim().toLowerCase(), line.slice(colon + 1).trim());
        }
      }
    }

    const width = readNumber(fields.get("xpixel"), 0);
    const height = readNumber(fields.get("ypixel"), 0);
    if (!Number.isInteger(width) || !Number.isInteger(height) || width <= 0 || height <= 0) return null;
    const channels = [];
    for (const desc of descriptions) {
      const name = (desc.get("filename") || "").split(/[\\/]/).pop();
      const file = images.get((fileDirectory(header) + name).toLowerCase());
      if (!file || file.size !== width * height * 4) continue;
      const caption = desc.get("caption") || file.name;
      channels.push({
        file,
        label: caption.replace(/\s*(Fwd|Bwd)$/i, (_, dir) => ` ${dir.toUpperCase()}`),
        scale: readNumber(desc.get("scale"), 1),
        offset: readNumber(desc.get("offset"), 0),
        unit: desc.get("physunit") || "",
      });
    }
    return channels.length ? { header, width, height, channels } : null;
  }

  function setOptions(select, labels, emptyLabel) {
    const options = labels.map((label, index) => new Option(label, String(index)));
    select.replaceChildren(...(options.length ? options : [new Option(emptyLabel, "")]));
    select.disabled = options.length === 0;
  }

  async function renderChannel() {
    const request = ++imageRequest;
    const scan = scans[scanSelect.value];
    const channel = scan?.channels[channelSelect.value];
    preview.hidden = true;
    if (!channel) return;
    status.textContent = `Reading ${channel.label}...`;
    try {
      const data = new DataView(await channel.file.arrayBuffer());
      if (request !== imageRequest) return;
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
      if (!Number.isFinite(max - min)) throw new Error("Invalid channel scale or offset.");

      canvas.width = scan.width;
      canvas.height = scan.height;
      canvas.style.setProperty("--scan-aspect", scan.width / scan.height);
      canvas.setAttribute("aria-label", `${channel.label} preview, ${scan.width} by ${scan.height} pixels`);
      const ctx = canvas.getContext("2d");
      if (!ctx) throw new Error("Canvas is unavailable.");
      const frame = ctx.createImageData(scan.width, scan.height);
      const colors = [[13, 27, 48], [72, 111, 153], [221, 140, 69], [255, 239, 188]];
      const span = max - min;
      for (let i = 0; i < count; i += 1) {
        const colorIndex = span ? 3 * (valueAt(i) - min) / span : 1.5;
        const segment = Math.min(2, Math.floor(colorIndex));
        for (let rgb = 0; rgb < 3; rgb += 1) {
          const start = colors[segment][rgb];
          const end = colors[segment + 1][rgb];
          frame.data[4 * i + rgb] = start + (end - start) * (colorIndex - segment);
        }
        frame.data[4 * i + 3] = 255;
      }
      ctx.putImageData(frame, 0, 0);
      preview.hidden = false;
      status.textContent = `${scan.width} x ${scan.height} px${channel.unit ? ` | ${channel.unit}` : ""}`;
    } catch (error) {
      if (request === imageRequest) status.textContent = `Unable to read image: ${error.message}`;
    }
  }

  function selectScan() {
    const channels = scans[scanSelect.value]?.channels || [];
    setOptions(channelSelect, channels.map((channel) => channel.label), "No channel loaded");
    const topo = channels.findIndex((channel) => /^topography(?: fwd)?$/i.test(channel.label));
    if (topo >= 0) channelSelect.value = String(topo);
    return renderChannel();
  }

  async function readFolder(files) {
    ++imageRequest;
    preview.hidden = true;
    scans = [];
    setOptions(scanSelect, [], "No scan loaded");
    setOptions(channelSelect, [], "No channel loaded");
    openFolder.disabled = true;
    status.textContent = "Finding saved images...";
    try {
      const images = new Map();
      for (const file of files) {
        if (/\.int$/i.test(file.name)) images.set(filePath(file).toLowerCase(), file);
      }
      const folders = new Set([...images.values()].map((file) => fileDirectory(file)));
      const headers = files.filter((file) => /\.txt$/i.test(file.name) &&
        !/_delaylim_spectrum/i.test(file.name) && folders.has(fileDirectory(file)));
      for (const header of headers) {
        const scan = await readScan(header, images);
        if (scan) scans.push(scan);
      }
      if (!scans.length) {
        status.textContent = "No matching VistaScan .txt headers and .int images found.";
        return;
      }
      scans.sort((a, b) => b.header.lastModified - a.header.lastModified || filePath(a.header).localeCompare(filePath(b.header)));
      setOptions(scanSelect, scans.map((scan) => filePath(scan.header)), "No scan loaded");
      await selectScan();
    } catch (error) {
      status.textContent = `Unable to read folder: ${error.message}`;
    } finally {
      openFolder.disabled = false;
    }
  }

  openFolder.addEventListener("click", () => input.click());
  input.addEventListener("change", () => {
    const files = Array.from(input.files);
    input.value = "";
    if (files.length) void readFolder(files);
  });
  scanSelect.addEventListener("change", selectScan);
  channelSelect.addEventListener("change", renderChannel);
})();
