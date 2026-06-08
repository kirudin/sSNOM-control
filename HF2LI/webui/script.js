const CHANNEL_VARS = "ABCDEFGH".split("");
const CHANNEL_LABELS = "abcdefgh".split("");
const RECON_COLORS = ["#27b76a", "#3f72d4", "#ea9a37", "#8a63d2", "#d95f8f", "#16a6b6"];
const RAW_COLORS_LIGHT = ["#e24b4b", "#3f72d4", "#27b76a", "#20242d", "#f29f05", "#8a63d2", "#16a6b6", "#6f7f9d"];
const RAW_COLORS_DARK = ["#ff6b6b", "#7aa5ff", "#49d685", "#e8eef9", "#ffbf5f", "#b58cff", "#4ed0de", "#bcc6d8"];
const COLOR_PRESET_PALETTE = [
  "#e24b4b",
  "#3f72d4",
  "#27b76a",
  "#20242d",
  "#f29f05",
  "#8a63d2",
  "#16a6b6",
  "#d95f8f",
];
const BRIDGE_API_BASE = "http://127.0.0.1:8766";
const DEFAULT_POLL_MS = 80;
const DEFAULT_TRANSFER_MS = 20;
const RAD_TO_DEG = 180 / Math.PI;
const DEFAULT_LINE_WIDTH = 2.5;
const DEFAULT_LINE_ALPHA = 0.95;
const DEFAULT_FRAME_FPS = 45;
const DEFAULT_Y_HEADROOM_RATIO = 0.10;
const APP_SETTINGS_STORAGE_KEY = "hf2li-settings-v1";
const STREAM_SAFETY = Object.freeze({
  pollMs: { min: 30, max: 200, fallback: DEFAULT_POLL_MS },
  transferMs: { min: 5, max: 80, fallback: DEFAULT_TRANSFER_MS },
  historySec: { min: 10, max: 300, fallback: 60 },
  maxPoints: { min: 300, max: 20000 },
});
const RENDER_SAFETY = Object.freeze({
  lineWidth: { min: 1.0, max: 5.0, fallback: DEFAULT_LINE_WIDTH },
  alpha: { min: 0.1, max: 1.0, fallback: DEFAULT_LINE_ALPHA },
  frameFps: { min: 15, max: 60, fallback: DEFAULT_FRAME_FPS },
});
const PHASE_UNWRAP_ENABLED = false;
const ENGINEERING_SCALES = [
  { exp: -12, prefix: "p" },
  { exp: -9, prefix: "n" },
  { exp: -6, prefix: "u" },
  { exp: -3, prefix: "m" },
  { exp: 0, prefix: "" },
  { exp: 3, prefix: "k" },
  { exp: 6, prefix: "M" },
  { exp: 9, prefix: "G" },
  { exp: 12, prefix: "T" },
];
const CHANNEL_FIELD_OPTIONS = [
  { value: "r", label: "R" },
  { value: "x", label: "X" },
  { value: "y", label: "Y" },
  { value: "phase", label: "Phase" },
  { value: "frequency", label: "Freq" },
  { value: "auxin0", label: "Aux0" },
  { value: "auxin1", label: "Aux1" },
];
const CHANNEL_DEFAULT_SOURCES = [
  { kind: "demod", index: 0, field: "r" },
  { kind: "demod", index: 1, field: "r" },
  { kind: "demod", index: 2, field: "r" },
  { kind: "demod", index: 3, field: "r" },
  { kind: "demod", index: 4, field: "r" },
  { kind: "demod", index: 5, field: "r" },
  { kind: "demod", index: 0, field: "x" },
  { kind: "demod", index: 0, field: "y" },
];

const state = {
  dt: 0.05,
  windowSeconds: 1,
  maxPoints: 800,
  sampleIndex: 0,
  timeTrace: [],
  reconstructionCompilers: [],
  formulaTexts: Array.from({ length: 6 }, (_, index) => (index === 0 ? "sqrt(a*a + b*b)" : "")),
  formulaEnabled: Array.from({ length: 6 }, () => false),
  formulaOutputAxis: Array.from({ length: 6 }, () => "amp"),
  formulaColors: Array.from({ length: 6 }, () => null),
  primaryTrace: [],
  reconstructionTraces: Array.from({ length: 6 }, () => []),
  rawTraces: Array.from({ length: 8 }, () => []),
  phaseTrackersBySource: {},
  channelVisible: Array.from({ length: 8 }, () => false),
  channelColors: Array.from({ length: 8 }, () => null),
  channelMapLocked: Array.from({ length: 8 }, () => false),
  channelSources: CHANNEL_DEFAULT_SOURCES.map((source) => ({ ...source })),
  activeFormulaIndex: 0,
  ftMode: {
    reconstruction: false,
    raw: false,
  },
  reconAxisActive: "amp",
  rawAxisActive: "amp",
  paused: false,
  sourceNames: [],
  lastError: null,
  settingsSaveTimer: null,
  stream: {
    pollMs: DEFAULT_POLL_MS,
    transferMs: DEFAULT_TRANSFER_MS,
    historySec: 60,
    autoSync: true,
    laboneRateSps: null,
    timerId: null,
  },
  render: {
    lineWidth: DEFAULT_LINE_WIDTH,
    alpha: DEFAULT_LINE_ALPHA,
    frameFps: DEFAULT_FRAME_FPS,
  },
  formulaModalIndex: null,
  colorPickerTarget: null,
  bridge: {
    healthy: false,
    connected: false,
    availableDemods: 6,
    deviceId: "",
    inFlight: false,
    apiRttMs: null,
    pollLatencyMs: null,
    lastError: null,
    importError: null,
    lastSampleTs: null,
    lastSampleSeq: null,
    sourceUpdating: false,
    deviceTimeOrigin: null,
    wallTimeOrigin: null,
  },
  yView: {
    reconAmp: {
      zoom: 1,
      offset: 0,
      autoScale: true,
      lockedBaseMin: null,
      lockedBaseMax: null,
      lockedScaleFactor: null,
      lockedUnit: null,
      lastBaseMin: null,
      lastBaseMax: null,
      lastScaleFactor: null,
      lastUnit: null,
    },
    reconPhase: {
      zoom: 1,
      offset: 0,
      autoScale: true,
      lockedBaseMin: null,
      lockedBaseMax: null,
      lockedScaleFactor: null,
      lockedUnit: null,
      lastBaseMin: null,
      lastBaseMax: null,
      lastScaleFactor: null,
      lastUnit: null,
    },
    rawAmp: {
      zoom: 1,
      offset: 0,
      autoScale: true,
      lockedBaseMin: null,
      lockedBaseMax: null,
      lockedScaleFactor: null,
      lockedUnit: null,
      lastBaseMin: null,
      lastBaseMax: null,
      lastScaleFactor: null,
      lastUnit: null,
    },
    rawPhase: {
      zoom: 1,
      offset: 0,
      autoScale: true,
      lockedBaseMin: null,
      lockedBaseMax: null,
      lockedScaleFactor: null,
      lockedUnit: null,
      lastBaseMin: null,
      lastBaseMax: null,
      lastScaleFactor: null,
      lastUnit: null,
    },
    pan: { active: false, target: null, lastY: 0 },
  },
  lastRenderSignature: "",
};

const elements = {
  reconstructionCanvas: document.getElementById("reconstructionCanvas"),
  rawCanvas: document.getElementById("rawCanvas"),
  axisCanvas: document.getElementById("axisCanvas"),
  windowSeconds: document.getElementById("windowSeconds"),
  valueA: document.getElementById("valueA"),
  valueB: document.getElementById("valueB"),
  valueResult: document.getElementById("valueResult"),
  exprPreview: document.getElementById("exprPreview"),
  logBox: document.getElementById("logBox"),
  resultBadge: document.getElementById("resultBadge"),
  themeToggle: document.getElementById("themeToggle"),
  togglePause: document.getElementById("togglePause"),
  resetTrace: document.getElementById("resetTrace"),
  toggleFtRecon: document.getElementById("toggleFtRecon"),
  toggleFtRaw: document.getElementById("toggleFtRaw"),
  reconAxisAmp: document.getElementById("reconAxisAmp"),
  reconAxisPhase: document.getElementById("reconAxisPhase"),
  rawAxisAmp: document.getElementById("rawAxisAmp"),
  rawAxisPhase: document.getElementById("rawAxisPhase"),
  exportCsv: document.getElementById("exportCsv"),
  reconLegend: document.getElementById("reconLegend"),
  rawLegend: document.getElementById("rawLegend"),
  channelMapGrid: document.getElementById("channelMapGrid"),
  formulaGrid: document.getElementById("formulaGrid"),
  bridgeDot: document.getElementById("bridgeDot"),
  bridgeStatus: document.getElementById("bridgeStatus"),
  bridgeSub: document.getElementById("bridgeSub"),
  bridgeModeValue: document.getElementById("bridgeModeValue"),
  bridgeConnect: document.getElementById("bridgeConnect"),
  bridgeDisconnect: document.getElementById("bridgeDisconnect"),
  bridgeLatency: document.getElementById("bridgeLatency"),
  laboneDevice: document.getElementById("laboneDevice"),
  streamPollMs: document.getElementById("streamPollMs"),
  streamTransferMs: document.getElementById("streamTransferMs"),
  streamHistorySec: document.getElementById("streamHistorySec"),
  streamAutoSync: document.getElementById("streamAutoSync"),
  streamAutoRate: document.getElementById("streamAutoRate"),
  globalLineWidth: document.getElementById("globalLineWidth"),
  globalAlpha: document.getElementById("globalAlpha"),
  frameRate: document.getElementById("frameRate"),
  globalLineWidthValue: document.getElementById("globalLineWidthValue"),
  globalAlphaValue: document.getElementById("globalAlphaValue"),
  frameRateValue: document.getElementById("frameRateValue"),
  renderReset: document.getElementById("renderReset"),
  formulaModal: document.getElementById("formulaModal"),
  formulaModalTitle: document.getElementById("formulaModalTitle"),
  formulaModalSub: document.getElementById("formulaModalSub"),
  formulaModalInput: document.getElementById("formulaModalInput"),
  formulaModalClose: document.getElementById("formulaModalClose"),
  formulaModalCancel: document.getElementById("formulaModalCancel"),
  formulaModalApply: document.getElementById("formulaModalApply"),
  colorPickerModal: document.getElementById("colorPickerModal"),
  colorPickerTitle: document.getElementById("colorPickerTitle"),
  colorPickerSub: document.getElementById("colorPickerSub"),
  colorPresetGrid: document.getElementById("colorPresetGrid"),
  colorPickerInput: document.getElementById("colorPickerInput"),
  colorPickerClose: document.getElementById("colorPickerClose"),
  colorPickerCancel: document.getElementById("colorPickerCancel"),
  colorPickerApply: document.getElementById("colorPickerApply"),
};

const THEME_STORAGE_KEY = "hf2li-theme";

const allowedFunctions = {
  sqrt: Math.sqrt,
  abs: Math.abs,
  sin: Math.sin,
  cos: Math.cos,
  tan: Math.tan,
  atan2: (a, b) => Math.atan2(a, b) * RAD_TO_DEG,
  atan2r: Math.atan2,
  asin: Math.asin,
  acos: Math.acos,
  atan: Math.atan,
  log: Math.log,
  exp: Math.exp,
  pow: Math.pow,
  min: Math.min,
  max: Math.max,
  clamp: (x, lo, hi) => Math.min(Math.max(x, lo), hi),
};

function normalizeFieldName(field) {
  const token = String(field || "").trim().toLowerCase();
  const aliases = {
    x: "x",
    y: "y",
    r: "r",
    abs: "r",
    amplitude: "r",
    phase: "phase",
    phi: "phase",
    theta: "phase",
    frequency: "frequency",
    freq: "frequency",
    auxin0: "auxin0",
    aux0: "auxin0",
    auxin1: "auxin1",
    aux1: "auxin1",
  };
  return aliases[token] || "r";
}

function sourceFieldLabel(field) {
  const normalized = normalizeFieldName(field);
  const found = CHANNEL_FIELD_OPTIONS.find((option) => option.value === normalized);
  return found ? found.label : normalized.toUpperCase();
}

function toSourceLabel(source, fallbackIndex) {
  const index = Number.isFinite(Number(source?.index)) ? Number(source.index) : fallbackIndex;
  return `Demod ${index + 1} ${sourceFieldLabel(source?.field)}`;
}

function normalizeSource(source, index = 0) {
  const demodCount = Math.max(1, Number(state.bridge.availableDemods) || 6);
  const normalizedIndex = Math.max(0, Math.min(demodCount - 1, Number(source?.index) || 0));
  const normalizedField = normalizeFieldName(source?.field);
  return {
    kind: "demod",
    index: normalizedIndex,
    field: normalizedField,
    label: source?.label || toSourceLabel({ index: normalizedIndex, field: normalizedField }, index),
  };
}

function normalizeSourcesArray(sources) {
  const result = [];
  for (let index = 0; index < 8; index += 1) {
    const source = Array.isArray(sources) ? sources[index] : null;
    const fallback = CHANNEL_DEFAULT_SOURCES[index] || CHANNEL_DEFAULT_SOURCES[0];
    result.push(normalizeSource(source || fallback, index));
  }
  return result;
}

function formulaUsesChannel(index) {
  const label = CHANNEL_LABELS[index];
  const upperLabel = CHANNEL_VARS[index];
  return state.formulaTexts.some((expr, formulaIndex) => {
    if (!state.formulaEnabled[formulaIndex]) return false;
    const text = String(expr || "");
    const pattern = new RegExp(`(^|[^A-Za-z0-9_])(${label}|${upperLabel})(?=[^A-Za-z0-9_]|$)`);
    return pattern.test(text);
  });
}

function buildBridgeSourcePayload(sources = state.channelSources) {
  return normalizeSourcesArray(sources).map((source, index) => ({
    ...source,
    enabled: Boolean(state.channelVisible[index] || formulaUsesChannel(index)),
  }));
}

function syncSourceNamesFromMap() {
  state.sourceNames = state.channelSources.map((source, index) => {
    const normalized = normalizeSource(source, index);
    return normalized.label || toSourceLabel(normalized, index);
  });
}

function resetPhaseTracker(index) {
  if (index < 0 || index >= state.channelSources.length) return;
  const source = normalizeSource(state.channelSources[index], index);
  const field = normalizeFieldName(source.field);
  const key = `${source.kind}:${source.index}:${field}`;
  if (state.phaseTrackersBySource && state.phaseTrackersBySource[key]) {
    delete state.phaseTrackersBySource[key];
  }
}

function resetAllPhaseTrackers() {
  state.phaseTrackersBySource = {};
}

function unwrapPhaseIfNeeded(channelIndex, value) {
  const source = normalizeSource(state.channelSources[channelIndex], channelIndex);
  const field = normalizeFieldName(source.field);
  const key = `${source.kind}:${source.index}:${field}`;
  if (field !== "phase" || !PHASE_UNWRAP_ENABLED) {
    return value;
  }

  if (!state.phaseTrackersBySource[key]) {
    state.phaseTrackersBySource[key] = {
      initialized: false,
      lastWrapped: null,
      offset: 0,
      unit: null,
    };
  }
  const tracker = state.phaseTrackersBySource[key];

  if (!tracker.initialized || !Number.isFinite(tracker.lastWrapped)) {
    tracker.initialized = true;
    tracker.lastWrapped = value;
    tracker.offset = 0;
    tracker.unit = Math.abs(value) > 8 ? "deg" : "rad";
    return value;
  }

  const threshold = tracker.unit === "deg" ? 180 : Math.PI;
  const wrapStep = tracker.unit === "deg" ? 360 : 2 * Math.PI;
  const delta = value - tracker.lastWrapped;
  if (delta > threshold) {
    tracker.offset -= wrapStep;
  } else if (delta < -threshold) {
    tracker.offset += wrapStep;
  }
  tracker.lastWrapped = value;
  return value + tracker.offset;
}

function processIncomingRaw(raw) {
  const values = new Array(8);
  for (let index = 0; index < 8; index += 1) {
    const numeric = Number(raw[index]);
    if (!Number.isFinite(numeric)) {
      values[index] = NaN;
      continue;
    }
    values[index] = unwrapPhaseIfNeeded(index, numeric);
  }
  return values;
}

function tokenize(expr) {
  const tokens = [];
  let i = 0;

  while (i < expr.length) {
    const ch = expr[i];
    if (/\s/.test(ch)) {
      i += 1;
      continue;
    }
    if (/[0-9.]/.test(ch)) {
      let j = i + 1;
      while (j < expr.length && /[0-9.eE+-]/.test(expr[j])) {
        if ((expr[j] === "+" || expr[j] === "-") && !/[eE]/.test(expr[j - 1])) break;
        j += 1;
      }
      const raw = expr.slice(i, j);
      const value = Number(raw);
      if (Number.isNaN(value)) throw new Error(`Invalid number: ${raw}`);
      tokens.push({ type: "number", value });
      i = j;
      continue;
    }
    if (/[A-Za-z_]/.test(ch)) {
      let j = i + 1;
      while (j < expr.length && /[A-Za-z0-9_]/.test(expr[j])) j += 1;
      tokens.push({ type: "id", value: expr.slice(i, j) });
      i = j;
      continue;
    }
    if ("+-*/^".includes(ch)) {
      tokens.push({ type: "op", value: ch });
      i += 1;
      continue;
    }
    if (ch === "(") {
      tokens.push({ type: "lparen" });
      i += 1;
      continue;
    }
    if (ch === ")") {
      tokens.push({ type: "rparen" });
      i += 1;
      continue;
    }
    if (ch === ",") {
      tokens.push({ type: "comma" });
      i += 1;
      continue;
    }
    throw new Error(`Unexpected character: ${ch}`);
  }

  tokens.push({ type: "eof" });
  return tokens;
}

function parseExpression(expr) {
  const tokens = tokenize(expr);
  let pos = 0;

  const peek = () => tokens[pos];
  const next = () => tokens[pos++];
  const match = (type, value) => {
    const token = peek();
    if (!token || token.type !== type) return false;
    if (value !== undefined && token.value !== value) return false;
    pos += 1;
    return true;
  };
  const expect = (type, value) => {
    const token = next();
    if (!token || token.type !== type || (value !== undefined && token.value !== value)) {
      throw new Error(`Expected ${value || type}`);
    }
    return token;
  };

  function parsePrimary() {
    const token = peek();
    if (token.type === "number") {
      next();
      return { type: "number", value: token.value };
    }
    if (token.type === "id") {
      next();
      const name = token.value;
      if (match("lparen")) {
        const args = [];
        if (!match("rparen")) {
          do {
            args.push(parseAdditive());
          } while (match("comma"));
          expect("rparen");
        }
        return { type: "call", name, args };
      }
      return { type: "variable", name };
    }
    if (match("lparen")) {
      const node = parseAdditive();
      expect("rparen");
      return node;
    }
    throw new Error("Unexpected token in expression");
  }

  function parseUnary() {
    if (match("op", "+")) return parseUnary();
    if (match("op", "-")) return { type: "unary", op: "-", value: parseUnary() };
    return parsePrimary();
  }

  function parsePower() {
    let node = parseUnary();
    if (match("op", "^")) {
      node = { type: "binary", op: "^", left: node, right: parsePower() };
    }
    return node;
  }

  function parseMultiplicative() {
    let node = parsePower();
    while (true) {
      if (match("op", "*")) {
        node = { type: "binary", op: "*", left: node, right: parsePower() };
        continue;
      }
      if (match("op", "/")) {
        node = { type: "binary", op: "/", left: node, right: parsePower() };
        continue;
      }
      break;
    }
    return node;
  }

  function parseAdditive() {
    let node = parseMultiplicative();
    while (true) {
      if (match("op", "+")) {
        node = { type: "binary", op: "+", left: node, right: parseMultiplicative() };
        continue;
      }
      if (match("op", "-")) {
        node = { type: "binary", op: "-", left: node, right: parseMultiplicative() };
        continue;
      }
      break;
    }
    return node;
  }

  const ast = parseAdditive();
  if (peek().type !== "eof") throw new Error("Unexpected trailing tokens");
  return ast;
}

function evaluateAst(node, vars) {
  switch (node.type) {
    case "number":
      return node.value;
    case "variable": {
      if (Object.prototype.hasOwnProperty.call(vars, node.name)) return vars[node.name];
      throw new Error(`Unknown variable: ${node.name}`);
    }
    case "unary":
      return -evaluateAst(node.value, vars);
    case "binary": {
      const left = evaluateAst(node.left, vars);
      const right = evaluateAst(node.right, vars);
      switch (node.op) {
        case "+": return left + right;
        case "-": return left - right;
        case "*": return left * right;
        case "/": return left / right;
        case "^": return left ** right;
        default: throw new Error(`Unsupported operator: ${node.op}`);
      }
    }
    case "call": {
      const fn = allowedFunctions[node.name];
      if (!fn) throw new Error(`Unknown function: ${node.name}`);
      const args = node.args.map((arg) => evaluateAst(arg, vars));
      return fn(...args);
    }
    default:
      throw new Error(`Unknown AST node: ${node.type}`);
  }
}

function compileExpression(expr) {
  const ast = parseExpression(expr);
  return (vars) => evaluateAst(ast, vars);
}

function getFormulaInputs() {
  return Array.from(elements.formulaGrid.querySelectorAll("input[data-formula]"));
}

function getActiveFormulaIndex() {
  const active = document.activeElement;
  if (active && active.matches && active.matches("input[data-formula]")) {
    return Number(active.dataset.formula) || 0;
  }
  return state.activeFormulaIndex;
}

function setActiveFormulaIndex(index) {
  const inputs = getFormulaInputs();
  const nextIndex = Math.max(0, Math.min(inputs.length - 1, Number(index) || 0));
  state.activeFormulaIndex = nextIndex;
  inputs.forEach((input, inputIndex) => {
    const row = input.closest(".formula-row");
    if (row) {
      row.classList.toggle("active", inputIndex === nextIndex);
      row.classList.toggle("locked", state.formulaEnabled[inputIndex]);
    }
  });
}

function summarizeFormulas() {
  const inputs = getFormulaInputs();
  const parts = inputs
    .map((input, index) => {
      const expr = input.value.trim();
      if (!expr) return null;
      return `R${index + 1}: ${expr}`;
    })
    .filter(Boolean);
  return parts.length ? parts.join(" | ") : "Enter up to 6 formulas";
}

function refreshFormulaPreview() {
  if (elements.exprPreview) {
    elements.exprPreview.textContent = summarizeFormulas();
  }
}

function pushLog(message, kind = "ok") {
  const line = document.createElement("div");
  line.className = `log-line ${kind}`;
  line.textContent = message;
  elements.logBox.prepend(line);
  while (elements.logBox.children.length > 8) {
    elements.logBox.removeChild(elements.logBox.lastChild);
  }
}

function csvCell(value) {
  const text = value == null ? "" : String(value);
  if (text.includes('"') || text.includes(",") || text.includes("\n")) {
    return `"${text.replace(/"/g, '""')}"`;
  }
  return text;
}

function exportVisibleCsv() {
  if (!state.paused) {
    pushLog("Pause first, then export the currently visible window.", "warn");
    return;
  }

  const windowView = getVisibleWindow();
  const rowCount = state.timeTrace.length - windowView.startIndex;
  if (rowCount <= 0 || !windowView.timeValues.length) {
    pushLog("No visible samples to export.", "warn");
    return;
  }

  const onChannelIndices = state.channelVisible
    .map((on, index) => (on ? index : -1))
    .filter((index) => index >= 0);
  const onFormulaIndices = state.formulaEnabled
    .map((on, index) => (on ? index : -1))
    .filter((index) => index >= 0);

  if (!onChannelIndices.length && !onFormulaIndices.length) {
    pushLog("Nothing to export: no ON channels/formulas.", "warn");
    return;
  }

  const headers = ["time_s"];
  onChannelIndices.forEach((channelIndex) => {
    headers.push(CHANNEL_LABELS[channelIndex]);
  });
  onFormulaIndices.forEach((formulaIndex) => {
    headers.push(`R${formulaIndex + 1}`);
  });

  const lines = [headers.map(csvCell).join(",")];
  let exportedRows = 0;
  for (let offset = 0; offset < rowCount; offset += 1) {
    const traceIndex = windowView.startIndex + offset;
    const visibleTime = Number(windowView.timeValues[offset]);
    if (!Number.isFinite(visibleTime) || visibleTime < 0) continue;
    const values = [visibleTime];
    onChannelIndices.forEach((channelIndex) => {
      const value = state.rawTraces[channelIndex][traceIndex];
      values.push(Number.isFinite(value) ? value : "");
    });
    onFormulaIndices.forEach((formulaIndex) => {
      const value = state.reconstructionTraces[formulaIndex][traceIndex];
      values.push(Number.isFinite(value) ? value : "");
    });
    lines.push(values.map(csvCell).join(","));
    exportedRows += 1;
  }

  if (exportedRows <= 0) {
    pushLog("No valid visible samples to export.", "warn");
    return;
  }

  const now = new Date();
  const stamp = [
    now.getFullYear(),
    String(now.getMonth() + 1).padStart(2, "0"),
    String(now.getDate()).padStart(2, "0"),
    "_",
    String(now.getHours()).padStart(2, "0"),
    String(now.getMinutes()).padStart(2, "0"),
    String(now.getSeconds()).padStart(2, "0"),
  ].join("");
  const filename = `hf2li_export_${stamp}.csv`;

  const blob = new Blob([lines.join("\n")], { type: "text/csv;charset=utf-8;" });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  document.body.appendChild(anchor);
  anchor.click();
  document.body.removeChild(anchor);
  URL.revokeObjectURL(url);

  pushLog(
    `Exported visible CSV (${exportedRows} rows, ${onChannelIndices.length} channels, ${onFormulaIndices.length} formulas).`,
    "ok"
  );
}

function renderLegend(container, traces) {
  if (!container) return;
  container.innerHTML = "";
  const ampGroup = document.createElement("div");
  ampGroup.className = "legend-group amp";
  const phaseGroup = document.createElement("div");
  phaseGroup.className = "legend-group phase";
  const appendTrace = (group, trace) => {
    const item = document.createElement("span");
    item.style.color = trace.color;
    item.innerHTML = `<i class="swatch" style="background:${trace.color}"></i>${trace.label}`;
    group.appendChild(item);
  };
  traces.forEach((trace) => {
    const axis = (trace.axis || (normalizeFieldName(trace.field) === "phase" ? "phase" : "amp"));
    appendTrace(axis === "phase" ? phaseGroup : ampGroup, trace);
  });
  if (!traces.length) {
    const item = document.createElement("span");
    item.textContent = "No active traces";
    ampGroup.appendChild(item);
  }
  container.appendChild(ampGroup);
  container.appendChild(phaseGroup);
}

function setTheme(theme) {
  const dark = theme === "dark";
  document.body.classList.toggle("dark-theme", dark);
  if (elements.themeToggle) {
    elements.themeToggle.setAttribute("aria-pressed", String(dark));
    const label = elements.themeToggle.querySelector(".theme-toggle-label");
    if (label) label.textContent = dark ? "Light" : "Dark";
  }
  try {
    localStorage.setItem(THEME_STORAGE_KEY, dark ? "dark" : "light");
  } catch (error) {
    // ignore storage failures
  }
}

function initTheme() {
  let theme = "light";
  try {
    const stored = localStorage.getItem(THEME_STORAGE_KEY);
    if (stored === "dark" || stored === "light") theme = stored;
  } catch (error) {
    theme = "light";
  }
  setTheme(theme);
}

function currentRawColors() {
  const base = document.body.classList.contains("dark-theme") ? RAW_COLORS_DARK : RAW_COLORS_LIGHT;
  return base.map((color, index) => normalizeColorToken(state.channelColors[index]) || color);
}

function currentFormulaColors() {
  return RECON_COLORS.map((color, index) => normalizeColorToken(state.formulaColors[index]) || color);
}

function setChannelColor(index, color, options = {}) {
  const normalized = normalizeColorToken(color);
  if (index < 0 || index >= state.channelColors.length || !normalized) return;
  state.channelColors[index] = normalized;
  state.lastRenderSignature = "";
  if (options.persist !== false) {
    saveAppSettings();
  }
  if (options.rebuild !== false) {
    buildChannelMap();
  }
}

function setFormulaColor(index, color, options = {}) {
  const normalized = normalizeColorToken(color);
  if (index < 0 || index >= state.formulaColors.length || !normalized) return;
  state.formulaColors[index] = normalized;
  state.lastRenderSignature = "";
  if (options.persist !== false) {
    saveAppSettings();
  }
  if (options.rebuild !== false) {
    buildFormulaSlots();
  }
}

function applyColorTarget(kind, index, color, options = {}) {
  if (kind === "formula") {
    setFormulaColor(index, color, options);
  } else {
    setChannelColor(index, color, options);
  }
}

function openColorPicker(kind, index, color) {
  const normalized = normalizeColorToken(color) || "#3f72d4";
  state.colorPickerTarget = { kind, index, originalColor: normalized };
  if (elements.colorPickerTitle) {
    elements.colorPickerTitle.textContent = kind === "formula" ? `Formula R${index + 1} Color` : `Channel ${CHANNEL_LABELS[index]} Color`;
  }
  if (elements.colorPickerSub) {
    elements.colorPickerSub.textContent = "Preset palette + custom color";
  }
  if (elements.colorPickerInput) {
    elements.colorPickerInput.value = normalized;
  }
  if (elements.colorPresetGrid) {
    elements.colorPresetGrid.innerHTML = COLOR_PRESET_PALETTE.map((preset) => (
      `<button type="button" class="color-preset-dot ${preset === normalized ? "active" : ""}" data-color-preset="${preset}" style="background:${preset}" title="${preset}"></button>`
    )).join("");
    elements.colorPresetGrid.querySelectorAll("button[data-color-preset]").forEach((button) => {
      button.addEventListener("click", () => {
        const preset = normalizeColorToken(button.dataset.colorPreset);
        if (!preset) return;
        if (elements.colorPickerInput) elements.colorPickerInput.value = preset;
        elements.colorPresetGrid.querySelectorAll("button[data-color-preset]").forEach((item) => {
          item.classList.toggle("active", item === button);
        });
        applyColorTarget(kind, index, preset, { rebuild: false, persist: false });
        updateColorButtonPreview(kind, index, preset);
      });
    });
  }
  elements.colorPickerModal?.classList.add("open");
  elements.colorPickerModal?.setAttribute("aria-hidden", "false");
}

function closeColorPicker(options = {}) {
  const restore = options.restore !== false;
  const target = state.colorPickerTarget;
  if (restore && target?.originalColor) {
    applyColorTarget(target.kind, target.index, target.originalColor, { rebuild: false, persist: false });
    updateColorButtonPreview(target.kind, target.index, target.originalColor);
  }
  state.colorPickerTarget = null;
  elements.colorPickerModal?.classList.remove("open");
  elements.colorPickerModal?.setAttribute("aria-hidden", "true");
}

function applyColorPicker() {
  const target = state.colorPickerTarget;
  const color = normalizeColorToken(elements.colorPickerInput?.value);
  if (target && color) {
    applyColorTarget(target.kind, target.index, color);
  }
  closeColorPicker({ restore: false });
}

function updateColorButtonPreview(kind, index, color) {
  if (kind === "formula") {
    const button = elements.formulaGrid?.querySelector(`button[data-formula-color="${index}"]`);
    if (button) button.style.setProperty("--formula-color", color);
  } else {
    const button = elements.channelMapGrid?.querySelector(`button[data-channel-color="${index}"]`);
    if (button) button.style.background = color;
  }
}

function clampInt(value, min, max, fallback) {
  const numeric = Math.round(Number(value));
  if (!Number.isFinite(numeric)) return fallback;
  return Math.max(min, Math.min(max, numeric));
}

function addRangeHeadroom(minValue, maxValue, ratio = DEFAULT_Y_HEADROOM_RATIO) {
  let min = Number(minValue);
  let max = Number(maxValue);
  if (!Number.isFinite(min) || !Number.isFinite(max)) {
    return { min: -1, max: 1 };
  }
  if (max < min) {
    const tmp = min;
    min = max;
    max = tmp;
  }
  const span = max - min;
  const safeRatio = Math.max(0, Number(ratio) || 0);
  if (span <= 1e-12) {
    const pad = Math.max(1e-6, Math.abs(max || 1) * Math.max(0.05, safeRatio));
    return { min: min - pad, max: max + pad };
  }
  const pad = span * safeRatio;
  return { min: min - pad, max: max + pad };
}

function normalizeAxisToken(value) {
  return value === "phase" ? "phase" : "amp";
}

function normalizedBoolArray(values, length, fallback = false) {
  const result = Array.from({ length }, () => fallback);
  if (!Array.isArray(values)) return result;
  for (let index = 0; index < length; index += 1) {
    result[index] = Boolean(values[index]);
  }
  return result;
}

function normalizedTextArray(values, length, defaults = []) {
  const result = Array.from({ length }, (_, index) => String(defaults[index] ?? ""));
  if (!Array.isArray(values)) return result;
  for (let index = 0; index < length; index += 1) {
    const value = values[index];
    if (typeof value === "string") result[index] = value;
  }
  return result;
}

function normalizedAxisArray(values, length, fallback = "amp") {
  const result = Array.from({ length }, () => normalizeAxisToken(fallback));
  if (!Array.isArray(values)) return result;
  for (let index = 0; index < length; index += 1) {
    result[index] = normalizeAxisToken(values[index]);
  }
  return result;
}

function normalizeColorToken(value) {
  const token = String(value || "").trim();
  return /^#[0-9a-fA-F]{6}$/.test(token) ? token : null;
}

function normalizedColorArray(values, length) {
  const result = Array.from({ length }, () => null);
  if (!Array.isArray(values)) return result;
  for (let index = 0; index < length; index += 1) {
    result[index] = normalizeColorToken(values[index]);
  }
  return result;
}

function escapeHtmlAttr(value) {
  return String(value)
    .replace(/&/g, "&amp;")
    .replace(/"/g, "&quot;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

function setSelectValueClosest(selectEl, value) {
  if (!selectEl) return;
  const options = Array.from(selectEl.options || []);
  if (!options.length) return;
  const numericTarget = Number(value);
  if (!Number.isFinite(numericTarget)) {
    selectEl.value = options[0].value;
    return;
  }
  const exact = options.find((option) => Number(option.value) === numericTarget);
  if (exact) {
    selectEl.value = exact.value;
    return;
  }
  let closest = options[0];
  let bestDiff = Math.abs(Number(options[0].value) - numericTarget);
  for (let index = 1; index < options.length; index += 1) {
    const diff = Math.abs(Number(options[index].value) - numericTarget);
    if (diff < bestDiff) {
      bestDiff = diff;
      closest = options[index];
    }
  }
  selectEl.value = closest.value;
}

function formatSampleRate(rateSps) {
  const rate = Number(rateSps);
  if (!Number.isFinite(rate) || rate <= 0) return "-- Sa/s";
  if (rate >= 1_000_000) return `${(rate / 1_000_000).toFixed(2)} MSa/s`;
  if (rate >= 1_000) return `${(rate / 1_000).toFixed(2)} kSa/s`;
  if (rate >= 100) return `${rate.toFixed(1)} Sa/s`;
  return `${rate.toFixed(2)} Sa/s`;
}

function getLabOneMappedRateSps(payload) {
  const mapped = Number(payload?.mapped_max_rate_sps);
  if (Number.isFinite(mapped) && mapped > 0) return mapped;
  if (!Array.isArray(payload?.demod_rates_sps)) return null;
  let maxRate = null;
  payload.demod_rates_sps.forEach((candidate) => {
    const rate = Number(candidate);
    if (!Number.isFinite(rate) || rate <= 0) return;
    if (maxRate === null || rate > maxRate) maxRate = rate;
  });
  return maxRate;
}

function computeAutoStreamMs(rateSps) {
  const rate = Number(rateSps);
  if (!Number.isFinite(rate) || rate <= 0) return null;
  const msPerSample = 1000 / rate;
  const transferTarget = msPerSample * 2.2;
  const pollTarget = Math.max(msPerSample * 3.4, transferTarget * 1.35);
  let transferMs = clampInt(
    transferTarget,
    STREAM_SAFETY.transferMs.min,
    STREAM_SAFETY.transferMs.max,
    STREAM_SAFETY.transferMs.fallback
  );
  let pollMs = clampInt(
    pollTarget,
    STREAM_SAFETY.pollMs.min,
    STREAM_SAFETY.pollMs.max,
    STREAM_SAFETY.pollMs.fallback
  );
  if (pollMs < transferMs) {
    pollMs = transferMs;
  }
  if (elements.streamTransferMs) {
    setSelectValueClosest(elements.streamTransferMs, transferMs);
    transferMs = Number(elements.streamTransferMs.value) || transferMs;
  }
  if (elements.streamPollMs) {
    setSelectValueClosest(elements.streamPollMs, pollMs);
    pollMs = Number(elements.streamPollMs.value) || pollMs;
  }
  if (pollMs < transferMs) {
    pollMs = transferMs;
    if (elements.streamPollMs) {
      setSelectValueClosest(elements.streamPollMs, pollMs);
      pollMs = Number(elements.streamPollMs.value) || pollMs;
    }
  }
  return { pollMs, transferMs };
}

function updateAutoSyncUiState() {
  const autoSync = state.stream.autoSync !== false;
  if (elements.streamAutoSync) {
    elements.streamAutoSync.checked = autoSync;
  }
  if (elements.streamPollMs) {
    elements.streamPollMs.disabled = autoSync;
  }
  if (elements.streamTransferMs) {
    elements.streamTransferMs.disabled = autoSync;
  }
  if (elements.streamAutoRate) {
    elements.streamAutoRate.textContent = `LabOne rate ${formatSampleRate(state.stream.laboneRateSps)}`;
  }
}

async function applyAutoSyncFromLabOneRate(rateSps, options = {}) {
  const rate = Number(rateSps);
  state.stream.laboneRateSps = Number.isFinite(rate) && rate > 0 ? rate : null;
  updateAutoSyncUiState();
  if (state.stream.autoSync === false) return false;

  const next = computeAutoStreamMs(state.stream.laboneRateSps);
  if (!next) return false;

  const changed = (next.pollMs !== state.stream.pollMs) || (next.transferMs !== state.stream.transferMs);
  if (changed) {
    state.stream.pollMs = next.pollMs;
    state.stream.transferMs = next.transferMs;
    if (elements.streamPollMs) elements.streamPollMs.value = String(state.stream.pollMs);
    if (elements.streamTransferMs) elements.streamTransferMs.value = String(state.stream.transferMs);
    recomputeStreamBufferCap();
    scheduleBridgePolling();
    updateBridgeLatencyText();
    saveAppSettings();

    if (state.bridge.connected && options.skipBridgeConfig !== true) {
      await bridgeSetStreamConfig();
    }
  }
  return changed;
}

function currentFormulaTexts() {
  const inputs = getFormulaInputs();
  if (!inputs.length) return state.formulaTexts.slice();
  return inputs.map((input) => String(input.value ?? ""));
}

function clampNumber(value, min, max, fallback) {
  const numeric = Number(value);
  if (!Number.isFinite(numeric)) return fallback;
  return Math.max(min, Math.min(max, numeric));
}

function compactViewState(viewKey) {
  const view = state.yView[viewKey];
  if (!view) return null;
  return {
    zoom: clampNumber(view.zoom, 0.2, 50, 1),
    offset: Number.isFinite(view.offset) ? Number(view.offset) : 0,
    autoScale: view.autoScale !== false,
  };
}

function applyViewState(viewKey, data) {
  const view = state.yView[viewKey];
  if (!view || !data || typeof data !== "object") return;
  view.zoom = clampNumber(data.zoom, 0.2, 50, 1);
  view.offset = Number.isFinite(Number(data.offset)) ? Number(data.offset) : 0;
  view.autoScale = data.autoScale !== false;
  if (view.autoScale) {
    view.lockedBaseMin = null;
    view.lockedBaseMax = null;
    view.lockedScaleFactor = null;
    view.lockedUnit = null;
  }
}

function scheduleSettingsSave(delayMs = 220) {
  if (state.settingsSaveTimer) {
    clearTimeout(state.settingsSaveTimer);
    state.settingsSaveTimer = null;
  }
  state.settingsSaveTimer = setTimeout(() => {
    state.settingsSaveTimer = null;
    saveAppSettings();
  }, delayMs);
}

function saveAppSettings() {
  const payload = {
    version: 1,
    laboneDevice: String(elements.laboneDevice?.value || "DEV388"),
    windowSeconds: Number(state.windowSeconds) || 1,
    stream: {
      pollMs: clampInt(
        state.stream.pollMs,
        STREAM_SAFETY.pollMs.min,
        STREAM_SAFETY.pollMs.max,
        STREAM_SAFETY.pollMs.fallback
      ),
      transferMs: clampInt(
        state.stream.transferMs,
        STREAM_SAFETY.transferMs.min,
        STREAM_SAFETY.transferMs.max,
        STREAM_SAFETY.transferMs.fallback
      ),
      historySec: clampInt(
        state.stream.historySec,
        STREAM_SAFETY.historySec.min,
        STREAM_SAFETY.historySec.max,
        STREAM_SAFETY.historySec.fallback
      ),
      autoSync: state.stream.autoSync !== false,
    },
    render: {
      lineWidth: clampNumber(
        state.render.lineWidth,
        RENDER_SAFETY.lineWidth.min,
        RENDER_SAFETY.lineWidth.max,
        RENDER_SAFETY.lineWidth.fallback
      ),
      alpha: clampNumber(
        state.render.alpha,
        RENDER_SAFETY.alpha.min,
        RENDER_SAFETY.alpha.max,
        RENDER_SAFETY.alpha.fallback
      ),
      frameFps: clampInt(
        state.render.frameFps,
        RENDER_SAFETY.frameFps.min,
        RENDER_SAFETY.frameFps.max,
        RENDER_SAFETY.frameFps.fallback
      ),
    },
    channelSources: normalizeSourcesArray(state.channelSources),
    channelVisible: normalizedBoolArray(state.channelVisible, 8, false),
    channelColors: normalizedColorArray(state.channelColors, 8),
    formulaTexts: currentFormulaTexts(),
    formulaEnabled: normalizedBoolArray(state.formulaEnabled, 6, false),
    formulaOutputAxis: normalizedAxisArray(state.formulaOutputAxis, 6, "amp"),
    formulaColors: normalizedColorArray(state.formulaColors, 6),
    reconAxisActive: normalizeAxisToken(state.reconAxisActive),
    rawAxisActive: normalizeAxisToken(state.rawAxisActive),
    ftEnabled: Boolean(state.ftMode.reconstruction || state.ftMode.raw),
    yViews: {
      reconAmp: compactViewState("reconAmp"),
      reconPhase: compactViewState("reconPhase"),
      rawAmp: compactViewState("rawAmp"),
      rawPhase: compactViewState("rawPhase"),
    },
  };
  try {
    localStorage.setItem(APP_SETTINGS_STORAGE_KEY, JSON.stringify(payload));
  } catch (error) {
    // ignore storage failures
  }
}

function loadAppSettings() {
  try {
    const raw = localStorage.getItem(APP_SETTINGS_STORAGE_KEY);
    if (!raw) return;
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object") return;

    if (typeof parsed.laboneDevice === "string" && elements.laboneDevice) {
      const token = parsed.laboneDevice.trim();
      if (token) elements.laboneDevice.value = token;
    }

    const restoredWindowSec = Number(parsed.windowSeconds);
    if (Number.isFinite(restoredWindowSec) && restoredWindowSec > 0) {
      state.windowSeconds = restoredWindowSec;
      setSelectValueClosest(elements.windowSeconds, restoredWindowSec);
      if (elements.windowSeconds) {
        state.windowSeconds = Number(elements.windowSeconds.value) || state.windowSeconds;
      }
    } else {
      setSelectValueClosest(elements.windowSeconds, state.windowSeconds);
    }

    const stream = parsed.stream && typeof parsed.stream === "object" ? parsed.stream : {};
    state.stream.pollMs = clampInt(
      stream.pollMs,
      STREAM_SAFETY.pollMs.min,
      STREAM_SAFETY.pollMs.max,
      STREAM_SAFETY.pollMs.fallback
    );
    state.stream.transferMs = clampInt(
      stream.transferMs,
      STREAM_SAFETY.transferMs.min,
      STREAM_SAFETY.transferMs.max,
      STREAM_SAFETY.transferMs.fallback
    );
    state.stream.historySec = clampInt(
      stream.historySec,
      STREAM_SAFETY.historySec.min,
      STREAM_SAFETY.historySec.max,
      STREAM_SAFETY.historySec.fallback
    );
    state.stream.autoSync = stream.autoSync !== false;
    const render = parsed.render && typeof parsed.render === "object" ? parsed.render : {};
    state.render.lineWidth = clampNumber(
      render.lineWidth,
      RENDER_SAFETY.lineWidth.min,
      RENDER_SAFETY.lineWidth.max,
      RENDER_SAFETY.lineWidth.fallback
    );
    state.render.alpha = clampNumber(
      render.alpha,
      RENDER_SAFETY.alpha.min,
      RENDER_SAFETY.alpha.max,
      RENDER_SAFETY.alpha.fallback
    );
    state.render.frameFps = clampInt(
      render.frameFps,
      RENDER_SAFETY.frameFps.min,
      RENDER_SAFETY.frameFps.max,
      RENDER_SAFETY.frameFps.fallback
    );

    state.channelSources = normalizeSourcesArray(parsed.channelSources);
    state.channelVisible = normalizedBoolArray(parsed.channelVisible, 8, false);
    state.channelColors = normalizedColorArray(parsed.channelColors, 8);
    state.formulaTexts = normalizedTextArray(
      parsed.formulaTexts,
      6,
      Array.from({ length: 6 }, (_, index) => (index === 0 ? "sqrt(a*a + b*b)" : ""))
    );
    state.formulaEnabled = normalizedBoolArray(parsed.formulaEnabled, 6, false);
    state.formulaOutputAxis = normalizedAxisArray(parsed.formulaOutputAxis, 6, "amp");
    state.formulaColors = normalizedColorArray(parsed.formulaColors, 6);
    state.reconAxisActive = normalizeAxisToken(parsed.reconAxisActive);
    state.rawAxisActive = normalizeAxisToken(parsed.rawAxisActive);
    const ftEnabled = parsed.ftEnabled === true;
    state.ftMode.reconstruction = ftEnabled;
    state.ftMode.raw = ftEnabled;

    const yViews = parsed.yViews && typeof parsed.yViews === "object" ? parsed.yViews : {};
    applyViewState("reconAmp", yViews.reconAmp);
    applyViewState("reconPhase", yViews.reconPhase);
    applyViewState("rawAmp", yViews.rawAmp);
    applyViewState("rawPhase", yViews.rawPhase);
  } catch (error) {
    // ignore parse failures and continue with defaults
  }
}

function recomputeStreamBufferCap() {
  const pollMs = clampInt(
    state.stream.pollMs,
    STREAM_SAFETY.pollMs.min,
    STREAM_SAFETY.pollMs.max,
    STREAM_SAFETY.pollMs.fallback
  );
  const historySec = clampInt(
    state.stream.historySec,
    STREAM_SAFETY.historySec.min,
    STREAM_SAFETY.historySec.max,
    STREAM_SAFETY.historySec.fallback
  );
  const effectiveStepMs = Math.max(10, pollMs);
  const targetPoints = Math.ceil((historySec * 1000) / effectiveStepMs * 1.5);
  state.maxPoints = Math.max(STREAM_SAFETY.maxPoints.min, Math.min(STREAM_SAFETY.maxPoints.max, targetPoints));
}

function applyStreamSettingsFromUI() {
  const requestedPoll = Number(elements.streamPollMs?.value);
  const requestedTransfer = Number(elements.streamTransferMs?.value);
  const requestedHistory = Number(elements.streamHistorySec?.value);

  state.stream.pollMs = clampInt(
    requestedPoll,
    STREAM_SAFETY.pollMs.min,
    STREAM_SAFETY.pollMs.max,
    STREAM_SAFETY.pollMs.fallback
  );
  state.stream.transferMs = clampInt(
    requestedTransfer,
    STREAM_SAFETY.transferMs.min,
    STREAM_SAFETY.transferMs.max,
    STREAM_SAFETY.transferMs.fallback
  );
  state.stream.historySec = clampInt(
    requestedHistory,
    STREAM_SAFETY.historySec.min,
    STREAM_SAFETY.historySec.max,
    STREAM_SAFETY.historySec.fallback
  );

  if (elements.streamPollMs) elements.streamPollMs.value = String(state.stream.pollMs);
  if (elements.streamTransferMs) elements.streamTransferMs.value = String(state.stream.transferMs);
  if (elements.streamHistorySec) elements.streamHistorySec.value = String(state.stream.historySec);

  const outOfRange = (
    requestedPoll !== state.stream.pollMs
    || requestedTransfer !== state.stream.transferMs
    || requestedHistory !== state.stream.historySec
  );
  if (outOfRange) {
    pushLog(
      `Safety clamp applied: poll ${STREAM_SAFETY.pollMs.min}-${STREAM_SAFETY.pollMs.max} ms, transfer ${STREAM_SAFETY.transferMs.min}-${STREAM_SAFETY.transferMs.max} ms, history ${STREAM_SAFETY.historySec.min}-${STREAM_SAFETY.historySec.max} s.`,
      "warn"
    );
  }

  recomputeStreamBufferCap();
  updateBridgeLatencyText();
  saveAppSettings();
}

function syncRenderControlLabels() {
  const lineWidth = clampNumber(
    state.render.lineWidth,
    RENDER_SAFETY.lineWidth.min,
    RENDER_SAFETY.lineWidth.max,
    RENDER_SAFETY.lineWidth.fallback
  );
  const alpha = clampNumber(
    state.render.alpha,
    RENDER_SAFETY.alpha.min,
    RENDER_SAFETY.alpha.max,
    RENDER_SAFETY.alpha.fallback
  );
  const frameFps = clampInt(
    state.render.frameFps,
    RENDER_SAFETY.frameFps.min,
    RENDER_SAFETY.frameFps.max,
    RENDER_SAFETY.frameFps.fallback
  );

  if (elements.globalLineWidth) {
    elements.globalLineWidth.value = lineWidth.toFixed(1);
  }
  if (elements.globalAlpha) {
    elements.globalAlpha.value = alpha.toFixed(2);
  }
  if (elements.frameRate) {
    elements.frameRate.value = String(frameFps);
  }
  if (elements.globalLineWidthValue) {
    elements.globalLineWidthValue.textContent = `${lineWidth.toFixed(1)} px`;
  }
  if (elements.globalAlphaValue) {
    elements.globalAlphaValue.textContent = `${Math.round(alpha * 100)}%`;
  }
  if (elements.frameRateValue) {
    elements.frameRateValue.textContent = `${frameFps} fps`;
  }
}

function applyRenderSettingsFromUI() {
  state.render.lineWidth = clampNumber(
    Number(elements.globalLineWidth?.value),
    RENDER_SAFETY.lineWidth.min,
    RENDER_SAFETY.lineWidth.max,
    RENDER_SAFETY.lineWidth.fallback
  );
  state.render.alpha = clampNumber(
    Number(elements.globalAlpha?.value),
    RENDER_SAFETY.alpha.min,
    RENDER_SAFETY.alpha.max,
    RENDER_SAFETY.alpha.fallback
  );
  state.render.frameFps = clampInt(
    Number(elements.frameRate?.value),
    RENDER_SAFETY.frameFps.min,
    RENDER_SAFETY.frameFps.max,
    RENDER_SAFETY.frameFps.fallback
  );
  syncRenderControlLabels();
}

function scheduleBridgePolling() {
  if (state.stream.timerId) {
    clearTimeout(state.stream.timerId);
    state.stream.timerId = null;
  }
  const delayMs = clampInt(
    state.stream.pollMs,
    STREAM_SAFETY.pollMs.min,
    STREAM_SAFETY.pollMs.max,
    STREAM_SAFETY.pollMs.fallback
  );
  const loop = async () => {
    await pollBridgeState();
    state.stream.timerId = setTimeout(loop, delayMs);
  };
  state.stream.timerId = setTimeout(loop, delayMs);
}

function updateBridgeBadge(mode, status, sub) {
  if (!elements.bridgeDot || !elements.bridgeStatus || !elements.bridgeSub) return;
  elements.bridgeDot.classList.remove("live", "warn", "off");
  elements.bridgeDot.classList.add(mode);
  elements.bridgeStatus.textContent = status;
  elements.bridgeSub.textContent = sub;
}

function updateBridgeLatencyText() {
  if (!elements.bridgeLatency) return;
  const pollText = Number.isFinite(state.bridge.pollLatencyMs) ? `${state.bridge.pollLatencyMs.toFixed(1)} ms` : "--";
  const apiText = Number.isFinite(state.bridge.apiRttMs) ? `${state.bridge.apiRttMs.toFixed(1)} ms` : "--";
  const reqText = `${clampInt(
    state.stream.pollMs,
    STREAM_SAFETY.pollMs.min,
    STREAM_SAFETY.pollMs.max,
    STREAM_SAFETY.pollMs.fallback
  )} ms`;
  const transferText = `${clampInt(
    state.stream.transferMs,
    STREAM_SAFETY.transferMs.min,
    STREAM_SAFETY.transferMs.max,
    STREAM_SAFETY.transferMs.fallback
  )}`;
  const rateText = formatSampleRate(state.stream.laboneRateSps);
  elements.bridgeLatency.textContent = `Bridge RTT ${apiText} | Device poll ${pollText} | UI req ${reqText} | Transfer ${transferText} ms | Rate ${rateText}`;
}

async function apiRequest(path, options = {}) {
  const started = performance.now();
  const response = await fetch(`${BRIDGE_API_BASE}${path}`, options);
  const apiRtt = performance.now() - started;
  state.bridge.apiRttMs = apiRtt;
  updateBridgeLatencyText();
  let payload = {};
  try {
    payload = await response.json();
  } catch (error) {
    payload = {};
  }
  if (!response.ok) {
    const reason = payload.error || `${response.status} ${response.statusText}`;
    throw new Error(reason);
  }
  return payload;
}

async function bridgeSetSources(sources) {
  if (!state.bridge.connected) return;
  state.bridge.sourceUpdating = true;
  try {
    const payloadSources = buildBridgeSourcePayload(sources);
    const payload = await apiRequest("/sources", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ sources: payloadSources }),
    });
    if (Array.isArray(payload.sources) && payload.sources.length) {
      state.channelSources = normalizeSourcesArray(payload.sources);
      syncSourceNamesFromMap();
    }
    state.bridge.lastSampleSeq = null;
    state.lastRenderSignature = "";
    const laboneRateSps = getLabOneMappedRateSps(payload);
    await applyAutoSyncFromLabOneRate(laboneRateSps, { skipBridgeConfig: false });
    saveAppSettings();
    pushLog("Bridge source mapping updated.", "ok");
    return payload;
  } catch (error) {
    pushLog(`Source map update failed: ${error.message}`, "warn");
    return null;
  } finally {
    state.bridge.sourceUpdating = false;
  }
}

async function bridgeSetStreamConfig() {
  if (!state.bridge.connected) return null;
  try {
    const payload = await apiRequest("/stream_config", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        recording_time_ms: clampInt(
          state.stream.transferMs,
          STREAM_SAFETY.transferMs.min,
          STREAM_SAFETY.transferMs.max,
          STREAM_SAFETY.transferMs.fallback
        ),
      }),
    });
    const streamConfig = payload?.stream_config;
    if (streamConfig && typeof streamConfig === "object") {
      state.stream.transferMs = clampInt(
        streamConfig.recording_time_ms,
        STREAM_SAFETY.transferMs.min,
        STREAM_SAFETY.transferMs.max,
        STREAM_SAFETY.transferMs.fallback
      );
      if (elements.streamTransferMs) {
        setSelectValueClosest(elements.streamTransferMs, state.stream.transferMs);
      }
      updateBridgeLatencyText();
      saveAppSettings();
    }
    return payload;
  } catch (error) {
    pushLog(`Transfer update failed: ${error.message}`, "warn");
    return null;
  }
}

function ingestRawSample(raw, sampleTimeSec = null, options = {}) {
  if (!Array.isArray(raw) || raw.length < 8) return;
  const processedRaw = processIncomingRaw(raw);
  state.sampleIndex += 1;
  const lastTime = state.timeTrace.at(-1);
  let time = Number(sampleTimeSec);
  if (!Number.isFinite(time)) {
    time = Number.isFinite(lastTime) ? lastTime + state.stream.pollMs / 1000 : 0;
  } else if (Number.isFinite(lastTime) && time <= lastTime) {
    // Keep time monotonic even if host/device timestamps jitter slightly.
    time = lastTime + 1e-6;
  }
  state.timeTrace.push(time);
  const vars = {
    a: Number(processedRaw[0]),
    b: Number(processedRaw[1]),
    c: Number(processedRaw[2]),
    d: Number(processedRaw[3]),
    e: Number(processedRaw[4]),
    f: Number(processedRaw[5]),
    g: Number(processedRaw[6]),
    h: Number(processedRaw[7]),
    A: Number(processedRaw[0]),
    B: Number(processedRaw[1]),
    C: Number(processedRaw[2]),
    D: Number(processedRaw[3]),
    E: Number(processedRaw[4]),
    F: Number(processedRaw[5]),
    G: Number(processedRaw[6]),
    H: Number(processedRaw[7]),
    t: time,
    pi: Math.PI,
    EULER: Math.E,
  };
  const results = state.reconstructionCompilers.map((entry) => {
    if (!entry.fn || !entry.enabled) return NaN;
    try {
      return entry.fn(vars);
    } catch (error) {
      state.lastError = error.message;
      return NaN;
    }
  });
  const primaryResult = results.length ? results[0] : NaN;
  state.primaryTrace.push(primaryResult);
  results.forEach((value, index) => {
    if (index < state.reconstructionTraces.length) {
      state.reconstructionTraces[index].push(value);
    }
  });
  for (let index = results.length; index < state.reconstructionTraces.length; index += 1) {
    state.reconstructionTraces[index].push(NaN);
  }
  state.rawTraces.forEach((trace, index) => trace.push(Number(processedRaw[index])));
  if (options.trim !== false) {
    trimArrays();
  }
}

function ingestRawBatch(rawBatch, sampleTimes = null) {
  if (!Array.isArray(rawBatch) || rawBatch.length <= 0) return;
  const times = Array.isArray(sampleTimes) ? sampleTimes : [];
  for (let index = 0; index < rawBatch.length; index += 1) {
    const row = rawBatch[index];
    const timeValue = index < times.length ? Number(times[index]) : null;
    ingestRawSample(row, timeValue, { trim: false });
  }
  trimArrays();
}

function resolveSampleTime(payload) {
  const streamTime = Number(payload?.stream_time_s);
  if (Number.isFinite(streamTime)) return streamTime;

  const deviceTime = Number(payload?.device_time_s);
  if (Number.isFinite(deviceTime)) {
    if (!Number.isFinite(state.bridge.deviceTimeOrigin)) {
      state.bridge.deviceTimeOrigin = deviceTime;
    }
    return deviceTime - state.bridge.deviceTimeOrigin;
  }

  const wallTime = Number(payload?.timestamp);
  if (Number.isFinite(wallTime)) {
    if (!Number.isFinite(state.bridge.wallTimeOrigin)) {
      state.bridge.wallTimeOrigin = wallTime;
    }
    return wallTime - state.bridge.wallTimeOrigin;
  }

  const lastTime = state.timeTrace.at(-1);
  return Number.isFinite(lastTime) ? lastTime + state.stream.pollMs / 1000 : 0;
}

function getVisibleWindow() {
  const total = state.timeTrace.length;
  if (!total) {
    return { startIndex: 0, timeValues: [] };
  }

  const latest = state.timeTrace[total - 1];
  const minTime = Math.max(0, latest - state.windowSeconds);
  let startIndex = 0;
  while (startIndex < total && state.timeTrace[startIndex] < minTime) {
    startIndex += 1;
  }
  // Keep one point before the left boundary so the trace crosses the edge smoothly.
  if (startIndex > 0) {
    startIndex -= 1;
  }

  const timeValues = state.timeTrace.slice(startIndex).map((value) => value - minTime);
  return { startIndex, timeValues };
}

function clearStreamingBuffers() {
  state.sampleIndex = 0;
  state.timeTrace = [];
  state.primaryTrace = [];
  state.reconstructionTraces = Array.from({ length: 6 }, () => []);
  state.rawTraces = Array.from({ length: 8 }, () => []);
  resetAllPhaseTrackers();
  state.bridge.deviceTimeOrigin = null;
  state.bridge.wallTimeOrigin = null;
  state.bridge.lastSampleSeq = null;
  state.lastRenderSignature = "";
}

function resetRawChannelTrace(index) {
  if (index < 0 || index >= state.rawTraces.length) return;
  state.rawTraces[index] = Array.from({ length: state.timeTrace.length }, () => NaN);
  resetPhaseTracker(index);
  state.lastRenderSignature = "";
}

async function bridgeHealthCheck() {
  try {
    const health = await apiRequest("/health");
    state.bridge.healthy = true;
    state.bridge.connected = Boolean(health.connected);
    state.bridge.deviceId = health.device_id || "";
    state.bridge.availableDemods = Number(health.available_demods) || state.bridge.availableDemods || 6;
    state.bridge.lastError = health.last_error || null;
    state.bridge.importError = health.import_error || null;
    const healthStream = health.stream_config;
    if (healthStream && typeof healthStream === "object") {
      const nextTransfer = clampInt(
        healthStream.recording_time_ms,
        STREAM_SAFETY.transferMs.min,
        STREAM_SAFETY.transferMs.max,
        STREAM_SAFETY.transferMs.fallback
      );
      if (nextTransfer !== state.stream.transferMs) {
        state.stream.transferMs = nextTransfer;
        if (elements.streamTransferMs) {
          setSelectValueClosest(elements.streamTransferMs, nextTransfer);
        }
        saveAppSettings();
      }
    }
    const laboneRateSps = getLabOneMappedRateSps(health);
    await applyAutoSyncFromLabOneRate(laboneRateSps, { skipBridgeConfig: false });
    const hasEditableRow = state.channelMapLocked.some((locked) => !locked);
    if (!hasEditableRow && Array.isArray(health.sources) && health.sources.length) {
      state.channelSources = normalizeSourcesArray(health.sources);
      syncSourceNamesFromMap();
      buildChannelMap();
    }
    const runtimeReady = Boolean(health.ok);
    if (state.bridge.connected) {
      updateBridgeBadge("live", "LabOne linked", "Read-only companion mode");
      if (elements.bridgeModeValue) elements.bridgeModeValue.textContent = "Live";
    } else if (!runtimeReady) {
      updateBridgeBadge("warn", "Bridge online", state.bridge.importError || "Python runtime not ready");
      if (elements.bridgeModeValue) elements.bridgeModeValue.textContent = "Bridge";
    } else if (state.bridge.healthy) {
      updateBridgeBadge("warn", "Bridge online", "Connect to start readout");
      if (elements.bridgeModeValue) elements.bridgeModeValue.textContent = "Monitor";
    } else {
      updateBridgeBadge("off", "Bridge offline", "Start Python bridge first");
      if (elements.bridgeModeValue) elements.bridgeModeValue.textContent = "Offline";
    }
  } catch (error) {
    state.bridge.healthy = false;
    state.bridge.connected = false;
    state.bridge.lastError = error.message;
    state.stream.laboneRateSps = null;
    updateAutoSyncUiState();
    updateBridgeLatencyText();
    updateBridgeBadge("off", "Bridge offline", error.message);
    if (elements.bridgeModeValue) elements.bridgeModeValue.textContent = "Offline";
  }
}

async function bridgeConnect() {
  const deviceId = (elements.laboneDevice?.value || "").trim();
  if (!deviceId) {
    pushLog("Device ID is required.", "warn");
    return;
  }
  saveAppSettings();
  try {
    updateBridgeBadge("warn", "Connecting...", "Opening HF2 data server session");
    const payload = await apiRequest("/connect", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ device_id: deviceId }),
    });
    state.bridge.connected = Boolean(payload.connected);
    state.bridge.deviceId = payload.device_id || deviceId;
    state.bridge.availableDemods = Number(payload.available_demods) || state.bridge.availableDemods || 6;
    const connectStream = payload.stream_config;
    if (connectStream && typeof connectStream === "object") {
      state.stream.transferMs = clampInt(
        connectStream.recording_time_ms,
        STREAM_SAFETY.transferMs.min,
        STREAM_SAFETY.transferMs.max,
        STREAM_SAFETY.transferMs.fallback
      );
      if (elements.streamTransferMs) {
        setSelectValueClosest(elements.streamTransferMs, state.stream.transferMs);
      }
    }
    const laboneRateSps = getLabOneMappedRateSps(payload);
    await applyAutoSyncFromLabOneRate(laboneRateSps, { skipBridgeConfig: true });
    if (state.bridge.connected) {
      clearStreamingBuffers();
      if (Array.isArray(payload.sources) && payload.sources.length) {
        state.channelSources = normalizeSourcesArray(payload.sources);
        syncSourceNamesFromMap();
        buildChannelMap();
      }
      updateBridgeBadge("live", "LabOne linked", `Device ${state.bridge.deviceId}`);
      if (elements.bridgeModeValue) elements.bridgeModeValue.textContent = "Live";
      pushLog(`Bridge connected: ${state.bridge.deviceId}`, "ok");
      await bridgeSetSources(state.channelSources);
      await bridgeSetStreamConfig();
    } else {
      updateBridgeBadge("warn", "Bridge online", "Connect to start readout");
      if (elements.bridgeModeValue) elements.bridgeModeValue.textContent = "Monitor";
    }
  } catch (error) {
    state.bridge.connected = false;
    state.bridge.lastError = error.message;
    updateBridgeBadge("off", "Connect failed", error.message);
    if (elements.bridgeModeValue) elements.bridgeModeValue.textContent = "Offline";
    pushLog(`Connect failed: ${error.message}`, "warn");
  }
}

async function bridgeDisconnect() {
  try {
    await apiRequest("/disconnect", { method: "POST" });
  } catch (error) {
    pushLog(`Disconnect warning: ${error.message}`, "warn");
  }
  state.bridge.connected = false;
  state.stream.laboneRateSps = null;
  updateAutoSyncUiState();
  updateBridgeLatencyText();
  clearStreamingBuffers();
  updateBridgeBadge("warn", "Bridge online", "Disconnected from device");
  if (elements.bridgeModeValue) elements.bridgeModeValue.textContent = "Monitor";
}

async function pollBridgeState() {
  if (!state.bridge.connected || state.paused || state.bridge.inFlight || state.bridge.sourceUpdating) return;
  state.bridge.inFlight = true;
  try {
    const sinceQuery = Number.isFinite(state.bridge.lastSampleSeq)
      ? `?since=${encodeURIComponent(String(state.bridge.lastSampleSeq))}`
      : "";
    const payload = await apiRequest(`/state${sinceQuery}`);
    state.bridge.lastSampleTs = payload.timestamp || null;
    state.bridge.pollLatencyMs = Number(payload.latency_ms) || null;
    updateBridgeLatencyText();

    if (Array.isArray(payload.raw_batch) && payload.raw_batch.length > 0) {
      ingestRawBatch(payload.raw_batch, payload.stream_time_s_batch);
    } else if (!sinceQuery && Array.isArray(payload.raw) && payload.raw.length >= 8) {
      ingestRawSample(payload.raw, resolveSampleTime(payload));
    }
    const sampleSequence = Number(payload.sample_sequence);
    if (Number.isFinite(sampleSequence)) {
      state.bridge.lastSampleSeq = sampleSequence;
    }
    updateBridgeBadge("live", "LabOne linked", `Device ${payload.device_id || state.bridge.deviceId || ""}`.trim());
  } catch (error) {
    state.bridge.lastError = error.message;
    updateBridgeBadge("warn", "Read warning", error.message);
  } finally {
    state.bridge.inFlight = false;
  }
}

function compileAllExpressions(options = {}) {
  const silent = Boolean(options.silent);
  const inputs = getFormulaInputs();
  state.reconstructionCompilers = [];
  state.lastError = null;

  const errors = [];
  inputs.forEach((input, index) => {
    const expr = input.value.trim();
    const enabled = Boolean(state.formulaEnabled[index]);
    const axis = state.formulaOutputAxis[index] === "phase" ? "phase" : "amp";
    if (!enabled) {
      state.reconstructionCompilers.push({
        label: `R${index + 1}`,
        expr,
        axis,
        fn: null,
        enabled: false,
        empty: !expr,
      });
      return;
    }
    if (!expr) {
      state.reconstructionCompilers.push({
        label: `R${index + 1}`,
        expr: "",
        axis,
        fn: null,
        enabled: true,
        empty: true,
      });
      return;
    }
    try {
      state.reconstructionCompilers.push({
        label: `R${index + 1}`,
        expr,
        axis,
        fn: compileExpression(expr),
        enabled: true,
        empty: false,
      });
    } catch (error) {
      errors.push(`R${index + 1}: ${error.message}`);
      state.reconstructionCompilers.push({
        label: `R${index + 1}`,
        expr,
        axis,
        fn: null,
        enabled: true,
        error: error.message,
      });
    }
  });

  refreshFormulaPreview();

  const enabledCount = state.reconstructionCompilers.filter((entry) => entry.fn && entry.enabled).length;
  if (!enabledCount) {
    elements.resultBadge.textContent = "idle";
    elements.resultBadge.className = "badge";
    if (!silent) pushLog("No reconstruction formulas enabled.", "warn");
    return;
  }

  if (errors.length) {
    state.lastError = errors[0];
    elements.resultBadge.textContent = "partial";
    elements.resultBadge.className = "badge warn";
    if (!silent) pushLog(`Compiled with errors: ${errors.join("; ")}`, "warn");
    return;
  }

  elements.resultBadge.textContent = `${enabledCount} traces`;
  elements.resultBadge.className = "badge ok";
  if (!silent) pushLog(`Compiled ${enabledCount} reconstruction traces.`, "ok");
}

function setFormulaSlot(index, value) {
  const inputs = getFormulaInputs();
  const input = inputs[index];
  if (!input) return;
  input.value = value;
  state.formulaTexts[index] = value;
  setActiveFormulaIndex(index);
  saveAppSettings();
  refreshFormulaPreview();
  compileAllExpressions({ silent: true });
}

function fillPreset(expressionTemplate) {
  const activeIndex = getActiveFormulaIndex();
  if (state.formulaEnabled[activeIndex]) {
    pushLog(`R${activeIndex + 1} is locked. Turn it off to edit.`, "warn");
    return;
  }
  const expr = expressionTemplate.trim();
  setFormulaSlot(activeIndex, expr);
  pushLog(`Preset inserted into R${activeIndex + 1}: ${expr}`, "ok");
}

function openFormulaModal(index) {
  const safeIndex = Math.max(0, Math.min(5, Number(index) || 0));
  if (state.formulaEnabled[safeIndex]) {
    pushLog(`R${safeIndex + 1} is locked. Turn it off to edit.`, "warn");
    return;
  }
  state.formulaModalIndex = safeIndex;
  setActiveFormulaIndex(safeIndex);
  if (elements.formulaModalTitle) elements.formulaModalTitle.textContent = "Formula Editor";
  if (elements.formulaModalSub) elements.formulaModalSub.textContent = `R${safeIndex + 1}`;
  if (elements.formulaModalInput) {
    elements.formulaModalInput.value = String(state.formulaTexts[safeIndex] ?? "");
  }
  if (elements.formulaModal) {
    elements.formulaModal.classList.add("open");
    elements.formulaModal.setAttribute("aria-hidden", "false");
  }
  setTimeout(() => elements.formulaModalInput?.focus(), 0);
}

function closeFormulaModal() {
  state.formulaModalIndex = null;
  if (elements.formulaModal) {
    elements.formulaModal.classList.remove("open");
    elements.formulaModal.setAttribute("aria-hidden", "true");
  }
}

function applyFormulaModal() {
  const index = state.formulaModalIndex;
  if (!Number.isInteger(index)) return;
  const value = String(elements.formulaModalInput?.value ?? "");
  setFormulaSlot(index, value);
  closeFormulaModal();
}

function insertModalPreset(expressionTemplate) {
  if (!elements.formulaModalInput) return;
  elements.formulaModalInput.value = String(expressionTemplate || "").trim();
  elements.formulaModalInput.focus();
}

function updateDimensions(canvas) {
  const rect = canvas.getBoundingClientRect();
  const dpr = window.devicePixelRatio || 1;
  const width = Math.max(1, Math.round(rect.width * dpr));
  const height = Math.max(1, Math.round(rect.height * dpr));
  if (canvas.width !== width || canvas.height !== height) {
    canvas.width = width;
    canvas.height = height;
  }
  return { width, height, dpr };
}

function chooseEngineeringScale(values, baseUnit = "") {
  const finite = values.filter((value) => Number.isFinite(value));
  const absMax = finite.length ? Math.max(...finite.map((value) => Math.abs(value))) : 0;
  if (!absMax) return { factor: 1, unit: baseUnit };

  const roughExp = Math.floor(Math.log10(absMax) / 3) * 3;
  const clampedExp = Math.max(-12, Math.min(12, roughExp));
  const scale = ENGINEERING_SCALES.find((entry) => entry.exp === clampedExp) || ENGINEERING_SCALES[4];
  return {
    factor: 10 ** scale.exp,
    unit: `${scale.prefix}${baseUnit}`.trim(),
  };
}

function formatAxisTick(value, span) {
  if (!Number.isFinite(value)) return "--";
  const absValue = Math.abs(value);
  if (absValue > 0 && absValue < 1e-3) return value.toExponential(2);
  if (absValue >= 1e5) return value.toExponential(2);
  if (span < 0.01) return value.toFixed(6);
  if (span < 0.1) return value.toFixed(5);
  if (span < 1) return value.toFixed(4);
  if (span < 10) return value.toFixed(3);
  if (span < 100) return value.toFixed(2);
  if (span < 1000) return value.toFixed(1);
  return value.toFixed(0);
}

function formatMonitorValue(value) {
  if (!Number.isFinite(value)) return "--";
  const absValue = Math.abs(value);
  if (absValue > 0 && absValue < 1e-3) return value.toExponential(3);
  if (absValue >= 1e5) return value.toExponential(3);
  return Number(value).toPrecision(6);
}

function enableManualYScale(viewKey) {
  const view = state.yView[viewKey];
  if (!view) return;
  if (view.autoScale) {
    if (Number.isFinite(view.lastBaseMin) && Number.isFinite(view.lastBaseMax)) {
      view.lockedBaseMin = view.lastBaseMin;
      view.lockedBaseMax = view.lastBaseMax;
    }
    if (Number.isFinite(view.lastScaleFactor)) {
      view.lockedScaleFactor = view.lastScaleFactor;
      view.lockedUnit = view.lastUnit ?? null;
    }
  }
  view.autoScale = false;
}

function resetYScaleToAuto(viewKey) {
  const view = state.yView[viewKey];
  if (!view) return;
  view.zoom = 1;
  view.offset = 0;
  view.autoScale = true;
  view.lockedBaseMin = null;
  view.lockedBaseMax = null;
  view.lockedScaleFactor = null;
  view.lockedUnit = null;
}

function getReconActiveViewKey() {
  return state.reconAxisActive === "phase" ? "reconPhase" : "reconAmp";
}

function setReconActiveAxis(axis) {
  state.reconAxisActive = axis === "phase" ? "phase" : "amp";
  updateReconAxisButtons();
  saveAppSettings();
}

function updateReconAxisButtons() {
  if (elements.reconAxisAmp) {
    elements.reconAxisAmp.classList.toggle("active", state.reconAxisActive === "amp");
  }
  if (elements.reconAxisPhase) {
    elements.reconAxisPhase.classList.toggle("active", state.reconAxisActive === "phase");
  }
}

function getRawActiveViewKey() {
  return state.rawAxisActive === "phase" ? "rawPhase" : "rawAmp";
}

function setRawActiveAxis(axis) {
  state.rawAxisActive = axis === "phase" ? "phase" : "amp";
  updateRawAxisButtons();
  saveAppSettings();
}

function updateRawAxisButtons() {
  if (elements.rawAxisAmp) {
    elements.rawAxisAmp.classList.toggle("active", state.rawAxisActive === "amp");
  }
  if (elements.rawAxisPhase) {
    elements.rawAxisPhase.classList.toggle("active", state.rawAxisActive === "phase");
  }
}

function togglePlotAxis(panel) {
  if (panel === "recon") {
    const next = state.reconAxisActive === "amp" ? "phase" : "amp";
    const target = next === "phase" ? elements.reconAxisPhase : elements.reconAxisAmp;
    if (target && !target.disabled) setReconActiveAxis(next);
    return;
  }
  const next = state.rawAxisActive === "amp" ? "phase" : "amp";
  const target = next === "phase" ? elements.rawAxisPhase : elements.rawAxisAmp;
  if (target && !target.disabled) setRawActiveAxis(next);
}

function updateFtButtons() {
  const active = Boolean(state.ftMode.reconstruction || state.ftMode.raw);
  if (elements.toggleFtRecon) {
    elements.toggleFtRecon.textContent = active ? "FT On" : "FT Off";
    elements.toggleFtRecon.classList.toggle("ft-active", active);
  }
  if (elements.toggleFtRaw) {
    elements.toggleFtRaw.textContent = active ? "FT On" : "FT Off";
    elements.toggleFtRaw.classList.toggle("ft-active", active);
  }
}

function setFtMode(enabled) {
  const on = Boolean(enabled);
  state.ftMode.reconstruction = on;
  state.ftMode.raw = on;
  updateFtButtons();
  saveAppSettings();
}

function maxPowerOfTwoAtMost(value) {
  let n = 1;
  const limit = Math.max(1, Math.floor(value));
  while ((n << 1) <= limit) n <<= 1;
  return n;
}

function resampleUniform(timeValues, valueSeries, sampleCount, startT, endT) {
  if (!Array.isArray(timeValues) || !Array.isArray(valueSeries)) return null;
  const times = [];
  const values = [];
  const length = Math.min(timeValues.length, valueSeries.length);
  for (let index = 0; index < length; index += 1) {
    const t = Number(timeValues[index]);
    const v = Number(valueSeries[index]);
    if (Number.isFinite(t) && Number.isFinite(v)) {
      times.push(t);
      values.push(v);
    }
  }
  if (times.length < 2) return null;

  const output = new Float64Array(sampleCount);
  const t0Global = times[0];
  const t1Global = times[times.length - 1];
  let j = 0;
  for (let i = 0; i < sampleCount; i += 1) {
    const t = startT + ((endT - startT) * i) / Math.max(1, sampleCount - 1);
    if (t <= t0Global) {
      output[i] = values[0];
      continue;
    }
    if (t >= t1Global) {
      output[i] = values[values.length - 1];
      continue;
    }
    while (j < times.length - 2 && times[j + 1] < t) {
      j += 1;
    }
    const leftT = times[j];
    const rightT = times[j + 1];
    const leftV = values[j];
    const rightV = values[j + 1];
    const denom = rightT - leftT;
    if (Math.abs(denom) < 1e-12) {
      output[i] = leftV;
    } else {
      const ratio = (t - leftT) / denom;
      output[i] = leftV + ratio * (rightV - leftV);
    }
  }
  return output;
}

function applyHannDemean(samples) {
  const n = samples.length;
  if (!n) return samples;
  let mean = 0;
  for (let i = 0; i < n; i += 1) mean += samples[i];
  mean /= n;
  for (let i = 0; i < n; i += 1) {
    const w = 0.5 * (1 - Math.cos((2 * Math.PI * i) / Math.max(1, n - 1)));
    samples[i] = (samples[i] - mean) * w;
  }
  return samples;
}

function fftInPlace(re, im) {
  const n = re.length;
  let j = 0;
  for (let i = 1; i < n; i += 1) {
    let bit = n >> 1;
    while (j & bit) {
      j ^= bit;
      bit >>= 1;
    }
    j ^= bit;
    if (i < j) {
      const tr = re[i];
      re[i] = re[j];
      re[j] = tr;
      const ti = im[i];
      im[i] = im[j];
      im[j] = ti;
    }
  }

  for (let len = 2; len <= n; len <<= 1) {
    const ang = (-2 * Math.PI) / len;
    const wlenRe = Math.cos(ang);
    const wlenIm = Math.sin(ang);
    for (let i = 0; i < n; i += len) {
      let wRe = 1;
      let wIm = 0;
      const half = len >> 1;
      for (let k = 0; k < half; k += 1) {
        const evenIndex = i + k;
        const oddIndex = evenIndex + half;
        const oddRe = re[oddIndex];
        const oddIm = im[oddIndex];
        const tRe = wRe * oddRe - wIm * oddIm;
        const tIm = wRe * oddIm + wIm * oddRe;
        re[oddIndex] = re[evenIndex] - tRe;
        im[oddIndex] = im[evenIndex] - tIm;
        re[evenIndex] += tRe;
        im[evenIndex] += tIm;
        const nextWRe = wRe * wlenRe - wIm * wlenIm;
        const nextWIm = wRe * wlenIm + wIm * wlenRe;
        wRe = nextWRe;
        wIm = nextWIm;
      }
    }
  }
}

function computeFtTrace(trace, timeValues, durationSec) {
  if (!Number.isFinite(durationSec) || durationSec <= 0) return null;

  let validCount = 0;
  const limit = Math.min(trace.values.length, timeValues.length);
  for (let index = 0; index < limit; index += 1) {
    const t = Number(timeValues[index]);
    const v = Number(trace.values[index]);
    if (Number.isFinite(t) && Number.isFinite(v) && t >= 0 && t <= durationSec) {
      validCount += 1;
    }
  }
  const sampleCount = Math.min(512, maxPowerOfTwoAtMost(validCount));
  if (sampleCount < 16) return null;

  const startT = 0;
  const endT = durationSec;
  const resampled = resampleUniform(timeValues, trace.values, sampleCount, startT, endT);
  if (!resampled) return null;

  const processed = applyHannDemean(resampled);
  const re = new Float64Array(sampleCount);
  const im = new Float64Array(sampleCount);
  for (let i = 0; i < sampleCount; i += 1) re[i] = processed[i];
  fftInPlace(re, im);

  const half = Math.floor(sampleCount / 2);
  const mags = new Array(half + 1);
  for (let k = 0; k <= half; k += 1) {
    const amplitude = Math.hypot(re[k], im[k]) / sampleCount;
    mags[k] = amplitude;
  }
  const effectiveDt = durationSec / Math.max(1, sampleCount - 1);
  const freqs = new Array(half + 1);
  for (let k = 0; k <= half; k += 1) {
    freqs[k] = k / (sampleCount * effectiveDt);
  }
  return { freqs, mags };
}

function buildFtTraces(traces, timeValues, durationSec) {
  if (!Array.isArray(traces) || !traces.length) {
    return { traces: [], xValues: [], xMax: 1 };
  }
  const ftTraces = [];
  let freqAxis = null;
  traces.forEach((trace) => {
    const result = computeFtTrace(trace, timeValues, durationSec);
    if (!result) return;
    if (!freqAxis || result.freqs.length < freqAxis.length) {
      freqAxis = result.freqs;
    }
    ftTraces.push({
      label: `${trace.label} | FT`,
      values: result.mags,
      color: trace.color,
      enabled: true,
      axis: trace.axis || (normalizeFieldName(trace.field) === "phase" ? "phase" : "amp"),
      field: trace.field,
    });
  });
  if (!freqAxis || !ftTraces.length) {
    return { traces: [], xValues: [], xMax: 1 };
  }

  // Make sure all traces use the same x-axis length.
  const length = freqAxis.length;
  ftTraces.forEach((trace) => {
    if (trace.values.length !== length) {
      trace.values = trace.values.slice(0, length);
    }
  });
  return {
    traces: ftTraces,
    xValues: freqAxis,
    xMax: freqAxis[freqAxis.length - 1] || 1,
  };
}

function drawTrace(canvas, traces, options = {}) {
  const { width, height, dpr } = updateDimensions(canvas);
  const ctx = canvas.getContext("2d");
  ctx.clearRect(0, 0, width, height);

  const pad = {
    top: 18 * dpr,
    right: 18 * dpr,
    bottom: options.bottomPad ?? 18 * dpr,
    left: 54 * dpr,
  };
  const plot = {
    x: pad.left,
    y: pad.top,
    w: width - pad.left - pad.right,
    h: height - pad.top - pad.bottom,
  };

  const allValues = [];
  traces.forEach((trace) => {
    trace.values.forEach((value) => {
      if (Number.isFinite(value)) allValues.push(value);
    });
  });

  const view = options.viewName ? state.yView[options.viewName] : null;
  let engineeringScale;
  if (options.autoUnit) {
    if (view && !view.autoScale && Number.isFinite(view.lockedScaleFactor)) {
      engineeringScale = {
        factor: view.lockedScaleFactor,
        unit: view.lockedUnit ?? (options.unit || ""),
      };
    } else {
      engineeringScale = chooseEngineeringScale(allValues, options.unit || "");
    }
  } else {
    engineeringScale = { factor: 1, unit: options.unit || "" };
  }
  const scaleFactor = engineeringScale.factor || 1;

  const minRaw = options.fixedMin ?? (allValues.length ? Math.min(...allValues) : -1);
  const maxRaw = options.fixedMax ?? (allValues.length ? Math.max(...allValues) : 1);
  let baseMin = minRaw / scaleFactor;
  let baseMax = maxRaw / scaleFactor;
  let resolvedBaseMin = baseMin;
  let resolvedBaseMax = baseMax;

  if (view) {
    if (!view.autoScale && Number.isFinite(view.lockedBaseMin) && Number.isFinite(view.lockedBaseMax)) {
      resolvedBaseMin = view.lockedBaseMin;
      resolvedBaseMax = view.lockedBaseMax;
    }
  }
  if ((allValues.length > 0) && !(view && !view.autoScale)) {
    const padded = addRangeHeadroom(
      resolvedBaseMin,
      resolvedBaseMax,
      options.headroomRatio
    );
    resolvedBaseMin = padded.min;
    resolvedBaseMax = padded.max;
  }

  if (view) {
    view.lastBaseMin = resolvedBaseMin;
    view.lastBaseMax = resolvedBaseMax;
    view.lastScaleFactor = scaleFactor;
    view.lastUnit = engineeringScale.unit || (options.unit || "");
  }

  const baseSpan = Math.max(1e-9, resolvedBaseMax - resolvedBaseMin);
  const yZoom = Math.max(0.2, Math.min(50, Number(options.yZoom) || 1));
  const yOffset = Number(options.yOffset) || 0;
  const baseCenter = (resolvedBaseMin + resolvedBaseMax) * 0.5;
  const viewHalfSpan = (baseSpan * 0.5) / yZoom;
  const min = baseCenter + yOffset - viewHalfSpan;
  const max = baseCenter + yOffset + viewHalfSpan;
  const span = Math.max(1e-9, max - min);
  const tickCount = 4;
  const timeValues = Array.isArray(options.timeValues) ? options.timeValues : null;
  const xMin = Number.isFinite(options.xMin) ? Number(options.xMin) : 0;
  const xMax = Number.isFinite(options.xMax)
    ? Number(options.xMax)
    : (timeValues && timeValues.length ? Number(timeValues[timeValues.length - 1]) : 1);
  const xSpan = Math.max(1e-9, xMax - xMin);

  if (options.viewName && state.yView[options.viewName]) {
    state.yView[options.viewName].baseSpan = baseSpan;
  }

  const css = getComputedStyle(document.body);
  const gridColor = css.getPropertyValue("--grid").trim() || "rgba(94, 120, 168, 0.14)";
  const axisColor = css.getPropertyValue("--axis-text").trim() || "#6e7d9a";
  const axisLineColor = css.getPropertyValue("--axis-line").trim() || "rgba(90, 115, 161, 0.18)";
  const globalLineWidth = clampNumber(
    state.render.lineWidth,
    RENDER_SAFETY.lineWidth.min,
    RENDER_SAFETY.lineWidth.max,
    RENDER_SAFETY.lineWidth.fallback
  );
  const globalAlpha = clampNumber(
    state.render.alpha,
    RENDER_SAFETY.alpha.min,
    RENDER_SAFETY.alpha.max,
    RENDER_SAFETY.alpha.fallback
  );

  ctx.save();
  ctx.strokeStyle = gridColor;
  ctx.lineWidth = 1;
  for (let i = 0; i <= tickCount; i += 1) {
    const y = plot.y + (plot.h * i) / tickCount;
    ctx.beginPath();
    ctx.moveTo(plot.x, y);
    ctx.lineTo(plot.x + plot.w, y);
    ctx.stroke();
  }
  const verticalTicks = 6;
  for (let i = 0; i <= verticalTicks; i += 1) {
    const x = plot.x + (plot.w * i) / verticalTicks;
    ctx.beginPath();
    ctx.moveTo(x, plot.y);
    ctx.lineTo(x, plot.y + plot.h);
    ctx.stroke();
  }
  ctx.restore();

  ctx.save();
  ctx.fillStyle = axisColor;
  ctx.font = `${12 * dpr}px -apple-system, BlinkMacSystemFont, Segoe UI, sans-serif`;
  ctx.textAlign = "right";
  ctx.textBaseline = "middle";
  for (let i = 0; i <= tickCount; i += 1) {
    const value = max - (span * i) / tickCount;
    const y = plot.y + (plot.h * i) / tickCount;
    ctx.fillText(formatAxisTick(value, span), plot.x - 8 * dpr, y);
  }
  ctx.restore();

  if (engineeringScale.unit) {
    ctx.save();
    ctx.fillStyle = axisColor;
    ctx.font = `${11 * dpr}px -apple-system, BlinkMacSystemFont, Segoe UI, sans-serif`;
    ctx.textAlign = "left";
    ctx.textBaseline = "alphabetic";
    ctx.fillText(engineeringScale.unit, plot.x + 4 * dpr, plot.y + 14 * dpr);
    ctx.restore();
  }

  traces.forEach((trace, index) => {
    if (!trace.values.length) return;
    const color = trace.color;
    const useTimeAxis = Array.isArray(timeValues) && timeValues.length === trace.values.length;
    const stride = computeRenderStride(trace.values.length, plot.w / dpr);
    const lastIndex = trace.values.length - 1;
    ctx.save();
    ctx.beginPath();
    ctx.rect(plot.x, plot.y, plot.w, plot.h);
    ctx.clip();
    ctx.strokeStyle = color;
    ctx.globalAlpha = globalAlpha * (trace.dashed ? 0.72 : 1);
    ctx.setLineDash([]);
    ctx.lineWidth = globalLineWidth * dpr;
    ctx.shadowColor = color;
    ctx.shadowBlur = (6 + globalLineWidth * 1.5) * dpr;
    ctx.beginPath();
    let isFirst = true;
    for (let i = 0; i < trace.values.length; i += stride) {
      const value = trace.values[i];
      const scaledValue = Number.isFinite(value) ? value / scaleFactor : value;
      const xFrac = traceXFrac(i, trace.values.length, useTimeAxis, timeValues, xMin, xSpan);
      if (!Number.isFinite(scaledValue) || !Number.isFinite(xFrac)) {
        isFirst = true;
        continue;
      }
      const x = plot.x + xFrac * plot.w;
      const y = plot.y + plot.h - ((scaledValue - min) / span) * plot.h;
      if (isFirst) {
        ctx.moveTo(x, y);
        isFirst = false;
      }
      else ctx.lineTo(x, y);
    }
    if (lastIndex > 0 && (lastIndex % stride) !== 0) {
      const value = trace.values[lastIndex];
      const scaledValue = Number.isFinite(value) ? value / scaleFactor : value;
      const xFrac = traceXFrac(lastIndex, trace.values.length, useTimeAxis, timeValues, xMin, xSpan);
      if (Number.isFinite(scaledValue) && Number.isFinite(xFrac)) {
        const x = plot.x + xFrac * plot.w;
        const y = plot.y + plot.h - ((scaledValue - min) / span) * plot.h;
        if (isFirst) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
    }
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.globalAlpha = 1;
    ctx.restore();
  });
}

function axisConfigForView(values, options = {}) {
  const viewName = options.viewName;
  const view = viewName ? state.yView[viewName] : null;
  const finite = values.filter((value) => Number.isFinite(value));
  const minRaw = Number.isFinite(options.fixedMin)
    ? Number(options.fixedMin)
    : (finite.length ? Math.min(...finite) : -1);
  const maxRaw = Number.isFinite(options.fixedMax)
    ? Number(options.fixedMax)
    : (finite.length ? Math.max(...finite) : 1);

  let engineeringScale;
  if (options.autoUnit) {
    if (view && !view.autoScale && Number.isFinite(view.lockedScaleFactor)) {
      engineeringScale = {
        factor: view.lockedScaleFactor,
        unit: view.lockedUnit ?? (options.unit || ""),
      };
    } else {
      engineeringScale = chooseEngineeringScale(finite, options.unit || "");
    }
  } else {
    engineeringScale = { factor: 1, unit: options.unit || "" };
  }
  const scaleFactor = engineeringScale.factor || 1;
  let baseMin = minRaw / scaleFactor;
  let baseMax = maxRaw / scaleFactor;
  let resolvedBaseMin = baseMin;
  let resolvedBaseMax = baseMax;

  if (view) {
    if (!view.autoScale && Number.isFinite(view.lockedBaseMin) && Number.isFinite(view.lockedBaseMax)) {
      resolvedBaseMin = view.lockedBaseMin;
      resolvedBaseMax = view.lockedBaseMax;
    }
  }
  if ((finite.length > 0) && !(view && !view.autoScale)) {
    const padded = addRangeHeadroom(
      resolvedBaseMin,
      resolvedBaseMax,
      options.headroomRatio
    );
    resolvedBaseMin = padded.min;
    resolvedBaseMax = padded.max;
  }

  if (view) {
    view.lastBaseMin = resolvedBaseMin;
    view.lastBaseMax = resolvedBaseMax;
    view.lastScaleFactor = scaleFactor;
    view.lastUnit = engineeringScale.unit || (options.unit || "");
  }

  const baseSpan = Math.max(1e-9, resolvedBaseMax - resolvedBaseMin);
  const zoom = Math.max(0.2, Math.min(50, Number(view?.zoom) || 1));
  const offset = Number(view?.offset) || 0;
  const baseCenter = (resolvedBaseMin + resolvedBaseMax) * 0.5;
  const viewHalfSpan = (baseSpan * 0.5) / zoom;
  const min = baseCenter + offset - viewHalfSpan;
  const max = baseCenter + offset + viewHalfSpan;
  const span = Math.max(1e-9, max - min);

  if (view) {
    view.baseSpan = baseSpan;
  }

  return {
    min,
    max,
    span,
    scaleFactor,
    unit: engineeringScale.unit || (options.unit || ""),
    baseSpan,
  };
}

function drawRawDualAxis(canvas, traces, options = {}) {
  const { width, height, dpr } = updateDimensions(canvas);
  const ctx = canvas.getContext("2d");
  ctx.clearRect(0, 0, width, height);

  const pad = {
    top: 18 * dpr,
    right: 56 * dpr,
    bottom: options.bottomPad ?? 18 * dpr,
    left: 56 * dpr,
  };
  const plot = {
    x: pad.left,
    y: pad.top,
    w: width - pad.left - pad.right,
    h: height - pad.top - pad.bottom,
  };

  const phaseCapable = !options.forceSingleAxis;
  const resolveAxisKey = typeof options.axisResolver === "function"
    ? options.axisResolver
    : (trace) => (normalizeFieldName(trace.field) === "phase" ? "phase" : "amp");
  const ampTraces = [];
  const phaseTraces = [];
  traces.forEach((trace) => {
    const axisToken = resolveAxisKey(trace) === "phase" ? "phase" : "amp";
    if (phaseCapable && axisToken === "phase") {
      phaseTraces.push(trace);
    } else {
      ampTraces.push(trace);
    }
  });

  const allAmpValues = [];
  ampTraces.forEach((trace) => {
    trace.values.forEach((value) => {
      if (Number.isFinite(value)) allAmpValues.push(value);
    });
  });
  const allPhaseValues = [];
  phaseTraces.forEach((trace) => {
    trace.values.forEach((value) => {
      if (Number.isFinite(value)) allPhaseValues.push(value);
    });
  });

  const ampAxis = axisConfigForView(allAmpValues, {
    viewName: options.ampViewName || "rawAmp",
    unit: options.ampUnit || "V",
    autoUnit: options.ampAutoUnit !== false,
  });
  const phaseAxis = axisConfigForView(allPhaseValues, {
    viewName: options.phaseViewName || "rawPhase",
    unit: options.phaseUnit || "deg",
    autoUnit: options.phaseAutoUnit !== false,
    fixedMin: phaseTraces.length ? undefined : -180,
    fixedMax: phaseTraces.length ? undefined : 180,
  });

  const tickCount = 4;
  const timeValues = Array.isArray(options.timeValues) ? options.timeValues : null;
  const xMin = Number.isFinite(options.xMin) ? Number(options.xMin) : 0;
  const xMax = Number.isFinite(options.xMax)
    ? Number(options.xMax)
    : (timeValues && timeValues.length ? Number(timeValues[timeValues.length - 1]) : 1);
  const xSpan = Math.max(1e-9, xMax - xMin);

  const css = getComputedStyle(document.body);
  const gridColor = css.getPropertyValue("--grid").trim() || "rgba(94, 120, 168, 0.14)";
  const axisColor = css.getPropertyValue("--axis-text").trim() || "#6e7d9a";
  const ampAxisColor = css.getPropertyValue("--accent").trim() || "#3f72d4";
  const phaseAxisColor = css.getPropertyValue("--orange").trim() || "#ea9a37";
  const globalLineWidth = clampNumber(
    state.render.lineWidth,
    RENDER_SAFETY.lineWidth.min,
    RENDER_SAFETY.lineWidth.max,
    RENDER_SAFETY.lineWidth.fallback
  );
  const globalAlpha = clampNumber(
    state.render.alpha,
    RENDER_SAFETY.alpha.min,
    RENDER_SAFETY.alpha.max,
    RENDER_SAFETY.alpha.fallback
  );

  ctx.save();
  ctx.strokeStyle = gridColor;
  ctx.lineWidth = 1;
  for (let i = 0; i <= tickCount; i += 1) {
    const y = plot.y + (plot.h * i) / tickCount;
    ctx.beginPath();
    ctx.moveTo(plot.x, y);
    ctx.lineTo(plot.x + plot.w, y);
    ctx.stroke();
  }
  const verticalTicks = 6;
  for (let i = 0; i <= verticalTicks; i += 1) {
    const x = plot.x + (plot.w * i) / verticalTicks;
    ctx.beginPath();
    ctx.moveTo(x, plot.y);
    ctx.lineTo(x, plot.y + plot.h);
    ctx.stroke();
  }
  ctx.restore();

  const showPhaseAxis = phaseCapable && phaseTraces.length > 0 && ampTraces.length > 0;
  const leftAxis = ampTraces.length > 0 ? ampAxis : phaseAxis;

  ctx.save();
  ctx.fillStyle = axisColor;
  ctx.font = `${12 * dpr}px -apple-system, BlinkMacSystemFont, Segoe UI, sans-serif`;
  ctx.textAlign = "right";
  ctx.textBaseline = "middle";
  for (let i = 0; i <= tickCount; i += 1) {
    const value = leftAxis.max - (leftAxis.span * i) / tickCount;
    const y = plot.y + (plot.h * i) / tickCount;
    ctx.fillText(formatAxisTick(value, leftAxis.span), plot.x - 8 * dpr, y);
  }
  ctx.restore();

  if (showPhaseAxis) {
    ctx.save();
    ctx.fillStyle = axisColor;
    ctx.font = `${12 * dpr}px -apple-system, BlinkMacSystemFont, Segoe UI, sans-serif`;
    ctx.textAlign = "left";
    ctx.textBaseline = "middle";
    for (let i = 0; i <= tickCount; i += 1) {
      const value = phaseAxis.max - (phaseAxis.span * i) / tickCount;
      const y = plot.y + (plot.h * i) / tickCount;
      ctx.fillText(formatAxisTick(value, phaseAxis.span), plot.x + plot.w + 8 * dpr, y);
    }
    ctx.restore();
  }

  if (leftAxis.unit) {
    ctx.save();
    ctx.fillStyle = leftAxis === phaseAxis ? phaseAxisColor : ampAxisColor;
    ctx.font = `${11 * dpr}px -apple-system, BlinkMacSystemFont, Segoe UI, sans-serif`;
    ctx.textAlign = "left";
    ctx.textBaseline = "alphabetic";
    ctx.fillText(leftAxis.unit, plot.x + 4 * dpr, plot.y + 14 * dpr);
    ctx.restore();
  }

  if (showPhaseAxis && phaseAxis.unit) {
    ctx.save();
    ctx.fillStyle = phaseAxisColor;
    ctx.font = `${11 * dpr}px -apple-system, BlinkMacSystemFont, Segoe UI, sans-serif`;
    ctx.textAlign = "right";
    ctx.textBaseline = "alphabetic";
    ctx.fillText(phaseAxis.unit, plot.x + plot.w - 4 * dpr, plot.y + 14 * dpr);
    ctx.restore();
  }

  traces.forEach((trace) => {
    if (!trace.values.length) return;
    const axisToken = resolveAxisKey(trace) === "phase" ? "phase" : "amp";
    const usePhaseAxis = phaseCapable && axisToken === "phase";
    const axis = usePhaseAxis ? phaseAxis : ampAxis;
    const color = trace.color;
    const useTimeAxis = Array.isArray(timeValues) && timeValues.length === trace.values.length;
    const stride = computeRenderStride(trace.values.length, plot.w / dpr);
    const lastIndex = trace.values.length - 1;

    ctx.save();
    ctx.beginPath();
    ctx.rect(plot.x, plot.y, plot.w, plot.h);
    ctx.clip();
    ctx.strokeStyle = color;
    ctx.globalAlpha = globalAlpha * (trace.dashed ? 0.72 : 1);
    ctx.setLineDash([]);
    ctx.lineWidth = globalLineWidth * dpr;
    ctx.shadowColor = color;
    ctx.shadowBlur = (6 + globalLineWidth * 1.5) * dpr;
    ctx.beginPath();
    let isFirst = true;
    for (let i = 0; i < trace.values.length; i += stride) {
      const value = trace.values[i];
      const scaledValue = Number.isFinite(value) ? value / axis.scaleFactor : value;
      const xFrac = traceXFrac(i, trace.values.length, useTimeAxis, timeValues, xMin, xSpan);
      if (!Number.isFinite(scaledValue) || !Number.isFinite(xFrac)) {
        isFirst = true;
        continue;
      }
      const x = plot.x + xFrac * plot.w;
      const y = plot.y + plot.h - ((scaledValue - axis.min) / axis.span) * plot.h;
      if (isFirst) {
        ctx.moveTo(x, y);
        isFirst = false;
      }
      else ctx.lineTo(x, y);
    }
    if (lastIndex > 0 && (lastIndex % stride) !== 0) {
      const value = trace.values[lastIndex];
      const scaledValue = Number.isFinite(value) ? value / axis.scaleFactor : value;
      const xFrac = traceXFrac(lastIndex, trace.values.length, useTimeAxis, timeValues, xMin, xSpan);
      if (Number.isFinite(scaledValue) && Number.isFinite(xFrac)) {
        const x = plot.x + xFrac * plot.w;
        const y = plot.y + plot.h - ((scaledValue - axis.min) / axis.span) * plot.h;
        if (isFirst) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
    }
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.globalAlpha = 1;
    ctx.restore();
  });
}

function drawAxis(canvas, options = {}) {
  const { width, height, dpr } = updateDimensions(canvas);
  const ctx = canvas.getContext("2d");
  ctx.clearRect(0, 0, width, height);

  const css = getComputedStyle(document.body);
  const axisColor = css.getPropertyValue("--axis-text").trim() || "#6e7d9a";
  const axisLineColor = css.getPropertyValue("--axis-line").trim() || "rgba(90, 115, 161, 0.18)";
  const pad = { left: 54 * dpr, right: 18 * dpr };
  const plot = { x: pad.left, w: width - pad.left - pad.right };
  const mode = options.mode || "time";
  const minValue = 0;
  const maxValue = Number.isFinite(options.maxX) ? Number(options.maxX) : state.windowSeconds;
  const tickCount = 6;

  ctx.save();
  ctx.strokeStyle = axisLineColor;
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(plot.x, 10 * dpr);
  ctx.lineTo(plot.x + plot.w, 10 * dpr);
  ctx.stroke();
  ctx.restore();

  ctx.save();
  ctx.fillStyle = axisColor;
  ctx.font = `${12 * dpr}px -apple-system, BlinkMacSystemFont, Segoe UI, sans-serif`;
  ctx.textAlign = "center";
  ctx.textBaseline = "top";
  if (mode === "mixed") {
    ctx.fillText("Mixed mode (time + FT)", plot.x + plot.w * 0.5, 28 * dpr);
  } else {
    const unit = mode === "freq" ? "Hz" : "s";
    for (let i = 0; i <= tickCount; i += 1) {
      const frac = i / tickCount;
      const x = plot.x + plot.w * frac;
      const value = minValue + (maxValue - minValue) * frac;
      ctx.beginPath();
      ctx.strokeStyle = axisLineColor;
      ctx.moveTo(x, 10 * dpr);
      ctx.lineTo(x, 26 * dpr);
      ctx.stroke();
      const label = mode === "freq"
        ? `${formatAxisTick(value, Math.max(1e-9, maxValue - minValue))} ${unit}`
        : `${value.toFixed(1)} ${unit}`;
      ctx.fillText(label, x, 28 * dpr);
    }
  }
  ctx.restore();
}

function buildRenderSignature(windowView) {
  const len = state.timeTrace.length;
  const lastTime = len > 0 ? Number(state.timeTrace[len - 1]) : 0;
  const streamSig = `${len}|${Number.isFinite(lastTime) ? lastTime.toFixed(6) : "nan"}|${windowView?.startIndex ?? 0}`;
  const axisSig = `${state.reconAxisActive}|${state.rawAxisActive}|${state.ftMode.reconstruction ? 1 : 0}|${state.ftMode.raw ? 1 : 0}`;
  const channelSig = state.channelVisible.map((v) => (v ? "1" : "0")).join("");
  const formulaSig = state.formulaEnabled.map((v, i) => `${v ? "1" : "0"}${state.formulaOutputAxis[i] === "phase" ? "p" : "a"}`).join("");
  const colorSig = state.channelColors.map((color) => color || "-").join(",");
  const formulaColorSig = state.formulaColors.map((color) => color || "-").join(",");
  const renderSig = `${state.render.lineWidth.toFixed(2)}|${state.render.alpha.toFixed(2)}|${state.render.frameFps}|${Number(state.windowSeconds).toFixed(3)}|${colorSig}|${formulaColorSig}`;
  const view = state.yView;
  const ySig = [
    view.reconAmp.zoom, view.reconAmp.offset, view.reconAmp.autoScale ? 1 : 0,
    view.reconPhase.zoom, view.reconPhase.offset, view.reconPhase.autoScale ? 1 : 0,
    view.rawAmp.zoom, view.rawAmp.offset, view.rawAmp.autoScale ? 1 : 0,
    view.rawPhase.zoom, view.rawPhase.offset, view.rawPhase.autoScale ? 1 : 0,
  ]
    .map((n) => (Number.isFinite(Number(n)) ? Number(n).toFixed(4) : "nan"))
    .join("|");
  const errorSig = state.lastError ? `err:${state.lastError}` : "err:ok";
  return `${streamSig}#${axisSig}#${channelSig}#${formulaSig}#${renderSig}#${ySig}#${errorSig}`;
}

function attachYInteractions(canvas, viewSelector) {
  if (!canvas) return;
  const resolveViewKey = typeof viewSelector === "function"
    ? viewSelector
    : () => viewSelector;

  canvas.addEventListener("wheel", (event) => {
    event.preventDefault();
    const viewKey = resolveViewKey();
    if (!viewKey || !state.yView[viewKey]) return;
    enableManualYScale(viewKey);
    const view = state.yView[viewKey];
    const factor = Math.exp(-event.deltaY * 0.0015);
    view.zoom = Math.max(0.2, Math.min(50, view.zoom * factor));
    scheduleSettingsSave();
  }, { passive: false });

  canvas.addEventListener("mousedown", (event) => {
    if (event.button !== 1) return;
    const viewKey = resolveViewKey();
    if (!viewKey || !state.yView[viewKey]) return;
    event.preventDefault();
    enableManualYScale(viewKey);
    state.yView.pan.active = true;
    state.yView.pan.target = viewKey;
    state.yView.pan.lastY = event.clientY;
    document.body.style.cursor = "ns-resize";
  });

  canvas.addEventListener("auxclick", (event) => {
    if (event.button === 1) {
      event.preventDefault();
    }
  });

  canvas.addEventListener("dblclick", (event) => {
    event.preventDefault();
    const viewKey = resolveViewKey();
    if (!viewKey || !state.yView[viewKey]) return;
    resetYScaleToAuto(viewKey);
    saveAppSettings();
  });
}

function bindGlobalPanHandlers() {
  window.addEventListener("mousemove", (event) => {
    if (!state.yView.pan.active) return;
    const targetKey = state.yView.pan.target;
    if (!targetKey || !state.yView[targetKey]) return;
    const view = state.yView[targetKey];
    const deltaY = event.clientY - state.yView.pan.lastY;
    state.yView.pan.lastY = event.clientY;
    const span = Number(view.baseSpan) || 1;
    view.offset += (deltaY / 150) * (span / Math.max(1, view.zoom));
  });

  window.addEventListener("mouseup", (event) => {
    if (event.button !== 1) return;
    const changed = state.yView.pan.active;
    state.yView.pan.active = false;
    state.yView.pan.target = null;
    document.body.style.cursor = "";
    if (changed) saveAppSettings();
  });
}

function trimArrays() {
  const overflow = state.primaryTrace.length - state.maxPoints;
  if (overflow <= 0) return;
  state.timeTrace.splice(0, overflow);
  state.primaryTrace.splice(0, overflow);
  state.reconstructionTraces.forEach((trace) => trace.splice(0, overflow));
  state.rawTraces.forEach((trace) => trace.splice(0, overflow));
}

function computeRenderStride(length, plotWidthPx) {
  if (!Number.isFinite(length) || length <= 0) return 1;
  const safeWidth = Math.max(120, Math.floor(plotWidthPx || 120));
  const targetSamples = safeWidth * 1.6;
  const stride = Math.ceil(length / targetSamples);
  return Math.max(1, stride);
}

function traceXFrac(i, valuesLen, useTimeAxis, timeValues, xMin, xSpan) {
  if (useTimeAxis) {
    const t = Number(timeValues[i]);
    return Number.isFinite(t) ? (t - xMin) / xSpan : i / Math.max(1, valuesLen - 1);
  }
  return i / Math.max(1, valuesLen - 1);
}

function resetTraces() {
  state.sampleIndex = 0;
  state.timeTrace = [];
  state.primaryTrace = [];
  state.reconstructionTraces = Array.from({ length: 6 }, () => []);
  state.rawTraces = Array.from({ length: 8 }, () => []);
  resetAllPhaseTrackers();
  state.bridge.deviceTimeOrigin = null;
  state.bridge.wallTimeOrigin = null;
  state.lastError = null;
  state.lastRenderSignature = "";
  elements.resultBadge.textContent = `${state.reconstructionCompilers.filter((entry) => entry.fn).length} traces`;
  elements.resultBadge.className = "badge ok";
  pushLog("Trace buffers cleared.", "ok");
}

function advanceSample() {
  state.sampleIndex += 1;
  const time = state.sampleIndex * state.dt;
  const raw = sampleChannels(time);
  state.lastError = state.reconstructionCompilers.find((entry) => !entry.fn && entry.error)?.error ?? null;

  const vars = {
    a: raw[0],
    b: raw[1],
    c: raw[2],
    d: raw[3],
    e: raw[4],
    f: raw[5],
    g: raw[6],
    h: raw[7],
    A: raw[0],
    B: raw[1],
    C: raw[2],
    D: raw[3],
    E: raw[4],
    F: raw[5],
    G: raw[6],
    H: raw[7],
    t: time,
    pi: Math.PI,
    EULER: Math.E,
  };

  const results = state.reconstructionCompilers.map((entry) => {
    if (!entry.fn || !entry.enabled) return NaN;
    try {
      return entry.fn(vars);
    } catch (error) {
      state.lastError = error.message;
      return NaN;
    }
  });

  const primaryResult = results.length ? results[0] : NaN;
  state.primaryTrace.push(primaryResult);

  results.forEach((value, index) => {
    if (index < state.reconstructionTraces.length) {
      state.reconstructionTraces[index].push(value);
    }
  });
  for (let index = results.length; index < state.reconstructionTraces.length; index += 1) {
    state.reconstructionTraces[index].push(NaN);
  }

  state.rawTraces.forEach((trace, index) => trace.push(raw[index]));
  trimArrays();

  return { raw, primaryResult };
}

function sampleChannels(t) {
  return [
    0.9 * Math.sin(t * 1.7) + 0.25 * Math.sin(t * 6.4) + 0.04 * Math.sin(t * 15.0),
    0.7 * Math.cos(t * 1.1 + 0.5) + 0.18 * Math.sin(t * 4.1 + 1.2) + 0.03 * Math.cos(t * 10.0),
    0.65 * Math.sin(t * 0.9 + 0.3) + 0.21 * Math.cos(t * 5.4),
    0.5 * Math.cos(t * 1.4 + 1.0) + 0.22 * Math.sin(t * 7.0 + 0.2),
    0.8 * Math.sin(t * 2.2 + 0.6) * Math.cos(t * 0.4),
    0.55 * Math.sin(t * 1.8 + 1.1) + 0.1 * Math.cos(t * 8.5),
    0.42 * Math.cos(t * 0.8 + 0.4) + 0.2 * Math.sin(t * 3.2),
    0.3 * Math.sin(t * 1.1 + 2.1) + 0.28 * Math.cos(t * 6.6 + 0.5),
  ];
}

function buildChannelMap() {
  elements.channelMapGrid.innerHTML = "";
  if (!Array.isArray(state.channelSources) || state.channelSources.length < 8) {
    state.channelSources = normalizeSourcesArray(state.channelSources);
  }
  syncSourceNamesFromMap();
  const demodCount = Math.max(1, Number(state.bridge.availableDemods) || 6);
  const colors = currentRawColors();

  CHANNEL_LABELS.forEach((label, index) => {
    const source = normalizeSource(state.channelSources[index], index);
    state.channelSources[index] = source;
    const active = Boolean(state.channelVisible[index]);
    const locked = active;
    state.channelMapLocked[index] = locked;
    const isPhaseSource = normalizeFieldName(source.field) === "phase";
    const phaseClass = isPhaseSource ? "phase-source" : "";
    const demodOptions = Array.from({ length: demodCount }, (_, optionIndex) => (
      `<option value="${optionIndex}" ${optionIndex === source.index ? "selected" : ""}>D${optionIndex + 1}</option>`
    )).join("");
    const fieldOptions = CHANNEL_FIELD_OPTIONS.map((option) => (
      `<option value="${option.value}" ${option.value === source.field ? "selected" : ""}>${option.label}</option>`
    )).join("");
    const item = document.createElement("div");
    item.className = `channel-map-item ${locked ? "locked" : "muted"} ${phaseClass}`.trim();
    item.innerHTML = `
      <div class="channel-map-row">
        <button class="channel-letter" type="button" data-channel-color="${index}" style="background:${colors[index]}" title="Set ${label} color">${label}</button>
        <select data-channel-demod="${index}" ${locked ? "disabled" : ""}>
          ${demodOptions}
        </select>
        <select data-channel-field="${index}" ${locked ? "disabled" : ""}>
          ${fieldOptions}
        </select>
        <label class="switch">
          <input type="checkbox" data-channel-lock="${index}" ${active ? "checked" : ""} />
          <span class="switch-track"></span>
        </label>
      </div>
    `;
    elements.channelMapGrid.appendChild(item);
  });

  elements.channelMapGrid.querySelectorAll("button[data-channel-color]").forEach((button) => {
    button.addEventListener("click", () => {
      const index = Number(button.dataset.channelColor);
      openColorPicker("channel", index, currentRawColors()[index]);
    });
  });

  elements.channelMapGrid.querySelectorAll("input[data-channel-lock]").forEach((input) => {
    input.addEventListener("change", async () => {
      const index = Number(input.dataset.channelLock);
      const active = Boolean(input.checked);
      state.channelVisible[index] = active;
      state.channelMapLocked[index] = active;
      if (active) {
        resetRawChannelTrace(index);
      }
      syncSourceNamesFromMap();
      await bridgeSetSources(state.channelSources);
      saveAppSettings();
      buildChannelMap();
    });
  });

  elements.channelMapGrid.querySelectorAll("label.switch").forEach((label) => {
    label.addEventListener("click", (event) => {
      const input = label.querySelector('input[data-channel-lock]');
      if (!input) return;
      if (event.target === input) return;
      event.preventDefault();
      input.checked = !input.checked;
      input.dispatchEvent(new Event("change", { bubbles: true }));
    });
  });

  elements.channelMapGrid.querySelectorAll("select[data-channel-demod]").forEach((select) => {
    select.addEventListener("change", async () => {
      const index = Number(select.dataset.channelDemod);
      const source = normalizeSource(state.channelSources[index], index);
      source.index = Math.max(0, Number(select.value) || 0);
      source.label = toSourceLabel(source, index);
      state.channelSources[index] = source;
      resetPhaseTracker(index);
      resetRawChannelTrace(index);
      syncSourceNamesFromMap();
      if (state.bridge.connected && (state.channelVisible[index] || formulaUsesChannel(index))) {
        await bridgeSetSources(state.channelSources);
      }
      saveAppSettings();
      buildChannelMap();
    });
  });

  elements.channelMapGrid.querySelectorAll("select[data-channel-field]").forEach((select) => {
    select.addEventListener("change", async () => {
      const index = Number(select.dataset.channelField);
      const source = normalizeSource(state.channelSources[index], index);
      source.field = normalizeFieldName(select.value);
      source.label = toSourceLabel(source, index);
      state.channelSources[index] = source;
      resetPhaseTracker(index);
      resetRawChannelTrace(index);
      syncSourceNamesFromMap();
      if (state.bridge.connected && (state.channelVisible[index] || formulaUsesChannel(index))) {
        await bridgeSetSources(state.channelSources);
      }
      saveAppSettings();
      buildChannelMap();
    });
  });

}

function buildFormulaSlots() {
  elements.formulaGrid.innerHTML = "";
  const formulaColors = currentFormulaColors();
  for (let index = 0; index < 6; index += 1) {
    const row = document.createElement("div");
    row.className = "formula-row";
    const axis = state.formulaOutputAxis[index] === "phase" ? "phase" : "amp";
    const exprValue = String(state.formulaTexts[index] ?? "");
    const exprEscaped = escapeHtmlAttr(exprValue);
    const isEnabled = Boolean(state.formulaEnabled[index]);
    const color = formulaColors[index] || RECON_COLORS[index];
    row.innerHTML = `
      <button type="button" class="formula-color-dot" data-formula-color="${index}" style="--formula-color:${color}" title="Set R${index + 1} color">R${index + 1}</button>
      <label class="formula-switch">
        <input type="checkbox" data-formula-enabled="${index}" ${isEnabled ? "checked" : ""} />
        <span class="switch-track"></span>
      </label>
      <div class="formula-axis-group" data-formula-axis-group="${index}">
        <button type="button" class="formula-axis-btn ${axis === "amp" ? "active" : ""}" data-formula-axis="${index}" data-axis="amp" title="Amplitude">A</button>
        <button type="button" class="formula-axis-btn ${axis === "phase" ? "active" : ""}" data-formula-axis="${index}" data-axis="phase" title="Phase">P</button>
      </div>
      <input type="text" data-formula="${index}" value="${exprEscaped}" spellcheck="false" readonly ${isEnabled ? "disabled" : ""} title="Open formula editor" />
    `;
    const input = row.querySelector('input[data-formula]');
    const toggle = row.querySelector('input[data-formula-enabled]');
    if (row) row.classList.toggle("locked", isEnabled);
    if (input) input.disabled = isEnabled;
    if (toggle) toggle.checked = isEnabled;
    elements.formulaGrid.appendChild(row);
  }

  elements.formulaGrid.querySelectorAll("button[data-formula-color]").forEach((button) => {
    button.addEventListener("click", () => {
      const index = Number(button.dataset.formulaColor);
      openColorPicker("formula", index, currentFormulaColors()[index]);
    });
  });

  const inputs = getFormulaInputs();
  inputs.forEach((input) => {
    input.addEventListener("focus", () => {
      setActiveFormulaIndex(Number(input.dataset.formula) || 0);
    });
    input.addEventListener("click", () => {
      openFormulaModal(Number(input.dataset.formula) || 0);
    });
    input.addEventListener("input", () => {
      const index = Number(input.dataset.formula) || 0;
      state.formulaTexts[index] = input.value;
      saveAppSettings();
      refreshFormulaPreview();
      compileAllExpressions({ silent: true });
    });
    input.addEventListener("blur", () => {
      const index = Number(input.dataset.formula) || 0;
      state.formulaTexts[index] = input.value;
      saveAppSettings();
      refreshFormulaPreview();
      compileAllExpressions({ silent: true });
    });
  });

  elements.formulaGrid.querySelectorAll("input[data-formula-enabled]").forEach((toggle) => {
    toggle.addEventListener("change", () => {
      const index = Number(toggle.dataset.formulaEnabled) || 0;
      state.formulaEnabled[index] = toggle.checked;
      const row = toggle.closest(".formula-row");
      if (row) row.classList.toggle("locked", toggle.checked);
      const input = row?.querySelector('input[data-formula]');
      if (input) input.disabled = toggle.checked;
      saveAppSettings();
      compileAllExpressions({ silent: true });
      bridgeSetSources(state.channelSources);
    });
  });

  elements.formulaGrid.querySelectorAll("button[data-formula-axis]").forEach((button) => {
    button.addEventListener("click", () => {
      const index = Number(button.dataset.formulaAxis) || 0;
      const axis = button.dataset.axis === "phase" ? "phase" : "amp";
      state.formulaOutputAxis[index] = axis;
      updateFormulaAxisButtons(index);
      saveAppSettings();
      compileAllExpressions({ silent: true });
    });
  });

  if (inputs[0]) {
    setActiveFormulaIndex(0);
  }
  refreshFormulaPreview();
  compileAllExpressions({ silent: true });
}

function updateFormulaAxisButtons(index) {
  const axis = state.formulaOutputAxis[index] === "phase" ? "phase" : "amp";
  const group = elements.formulaGrid.querySelector(`[data-formula-axis-group="${index}"]`);
  if (!group) return;
  group.querySelectorAll("button[data-axis]").forEach((button) => {
    button.classList.toggle("active", button.dataset.axis === axis);
  });
}

function activeReconstructionTraces(startIndex) {
  const colors = currentFormulaColors();
  return state.reconstructionCompilers
    .map((entry, index) => ({
      label: `${entry.label}${entry.axis === "phase" ? " (φ)" : ""}`,
      values: state.reconstructionTraces[index].slice(startIndex),
      color: colors[index],
      enabled: Boolean(entry.fn && entry.enabled),
      axis: entry.axis || "amp",
    }))
    .filter((trace) => trace.enabled);
}

function activeRawTraces(startIndex) {
  const colors = currentRawColors();
  return state.rawTraces
    .map((trace, index) => ({
      label: `${CHANNEL_LABELS[index]} - ${state.sourceNames[index]}`,
      values: trace.slice(startIndex),
      color: colors[index],
      visible: state.channelVisible[index],
      field: normalizeFieldName(state.channelSources[index]?.field),
      axis: normalizeFieldName(state.channelSources[index]?.field) === "phase" ? "phase" : "amp",
    }))
    .filter((trace) => trace.visible);
}

function rawPanelUnitConfig(rawTraces) {
  if (!Array.isArray(rawTraces) || !rawTraces.length) {
    return { unit: "a.u.", autoUnit: false };
  }
  const fields = rawTraces.map((trace) => normalizeFieldName(trace.field));
  const onlyPhase = fields.every((field) => field === "phase");
  if (onlyPhase) {
    return { unit: "deg", autoUnit: true };
  }
  const onlyFreq = fields.every((field) => field === "frequency");
  if (onlyFreq) {
    return { unit: "Hz", autoUnit: true };
  }
  const onlyAmplitudeLike = fields.every((field) => (
    field === "r" || field === "x" || field === "y" || field === "auxin0" || field === "auxin1"
  ));
  if (onlyAmplitudeLike) {
    return { unit: "V", autoUnit: true };
  }
  return { unit: "a.u.", autoUnit: false };
}

function rawAmpUnitConfig(rawTraces, ftEnabled) {
  if (ftEnabled) {
    return rawPanelUnitConfig(rawTraces);
  }
  const ampTraces = rawTraces.filter((trace) => normalizeFieldName(trace.field) !== "phase");
  if (!ampTraces.length) {
    return { unit: "V", autoUnit: true };
  }
  return rawPanelUnitConfig(ampTraces);
}

function renderPlots(primaryResult, startIndex, timeValues) {
  const resultSlice = state.primaryTrace.slice(startIndex);
  const reconTraces = activeReconstructionTraces(startIndex);
  const rawTraces = activeRawTraces(startIndex);
  const durationSec = Number(state.windowSeconds) || 1;
  const ftEnabled = Boolean(state.ftMode.reconstruction || state.ftMode.raw);

  let reconRenderTraces = reconTraces;
  let reconXValues = timeValues;
  let reconXMax = durationSec;
  if (ftEnabled) {
    const ft = buildFtTraces(reconTraces, timeValues, durationSec);
    reconRenderTraces = ft.traces;
    reconXValues = ft.xValues;
    reconXMax = ft.xMax;
  }

  let rawRenderTraces = rawTraces;
  let rawXValues = timeValues;
  let rawXMax = durationSec;
  if (ftEnabled) {
    const ft = buildFtTraces(rawTraces, timeValues, durationSec);
    rawRenderTraces = ft.traces;
    rawXValues = ft.xValues;
    rawXMax = ft.xMax;
  }

  renderLegend(elements.reconLegend, reconRenderTraces);
  renderLegend(elements.rawLegend, rawRenderTraces);
  const reconDisplayTraces = reconRenderTraces.length ? reconRenderTraces : [
    { label: "R1", values: resultSlice, color: currentFormulaColors()[0], axis: "amp" },
  ];
  const hasReconAmpTrace = !ftEnabled && reconDisplayTraces.some((trace) => (
    (trace.axis || "amp") !== "phase"
  ));
  const hasReconPhaseTrace = !ftEnabled && reconDisplayTraces.some((trace) => (
    (trace.axis || "amp") === "phase"
  ));
  if (elements.reconAxisAmp) {
    elements.reconAxisAmp.disabled = !hasReconAmpTrace;
  }
  if (elements.reconAxisPhase) {
    elements.reconAxisPhase.disabled = !hasReconPhaseTrace;
  }
  if (!hasReconAmpTrace && hasReconPhaseTrace && state.reconAxisActive === "amp") {
    setReconActiveAxis("phase");
  }
  if (!hasReconPhaseTrace && state.reconAxisActive === "phase") {
    setReconActiveAxis("amp");
  }

  drawRawDualAxis(elements.reconstructionCanvas, reconDisplayTraces, {
    bottomPad: 20 * (window.devicePixelRatio || 1),
    ampUnit: "a.u.",
    ampAutoUnit: true,
    phaseUnit: "deg",
    phaseAutoUnit: true,
    forceSingleAxis: ftEnabled,
    axisResolver: (trace) => (trace.axis === "phase" ? "phase" : "amp"),
    ampViewName: "reconAmp",
    phaseViewName: "reconPhase",
    timeValues: reconXValues,
    xMin: 0,
    xMax: reconXMax,
  });

  const rawDisplayTraces = rawRenderTraces.length ? rawRenderTraces : [
    { label: "No channels enabled", values: [0], color: "#9aa7c0" },
  ];
  const hasAmpTrace = !ftEnabled && rawDisplayTraces.some(
    (trace) => normalizeFieldName(trace.field) !== "phase"
  );
  const hasPhaseTrace = !ftEnabled && rawDisplayTraces.some(
    (trace) => normalizeFieldName(trace.field) === "phase"
  );
  if (elements.rawAxisAmp) {
    elements.rawAxisAmp.disabled = !hasAmpTrace;
  }
  if (elements.rawAxisPhase) {
    elements.rawAxisPhase.disabled = !hasPhaseTrace;
  }
  if (!hasAmpTrace && hasPhaseTrace && state.rawAxisActive === "amp") {
    setRawActiveAxis("phase");
  }
  if (!hasPhaseTrace && state.rawAxisActive === "phase") {
    setRawActiveAxis("amp");
  }

  const rawUnit = rawAmpUnitConfig(rawDisplayTraces, ftEnabled);
  drawRawDualAxis(elements.rawCanvas, rawDisplayTraces, {
    bottomPad: 20 * (window.devicePixelRatio || 1),
    ampUnit: rawUnit.unit,
    ampAutoUnit: rawUnit.autoUnit,
    forceSingleAxis: ftEnabled,
    timeValues: rawXValues,
    xMin: 0,
    xMax: rawXMax,
  });

  const axisMode = ftEnabled ? "freq" : "time";
  const axisMax = ftEnabled ? Math.max(reconXMax || 0, rawXMax || 0, 1) : durationSec;
  drawAxis(elements.axisCanvas, { mode: axisMode, maxX: axisMax });
}

function animate() {
  if (!Number.isFinite(animate.lastFrameMs)) {
    animate.lastFrameMs = 0;
  }
  const nowMs = performance.now();
  const frameFps = clampInt(
    state.render.frameFps,
    RENDER_SAFETY.frameFps.min,
    RENDER_SAFETY.frameFps.max,
    RENDER_SAFETY.frameFps.fallback
  );
  const minFrameDelta = 1000 / frameFps;
  if ((nowMs - animate.lastFrameMs) < minFrameDelta) {
    requestAnimationFrame(animate);
    return;
  }
  animate.lastFrameMs = nowMs;

  state.windowSeconds = Number(elements.windowSeconds.value) || 1;
  let raw = state.rawTraces.map((trace) => trace.at(-1) ?? NaN);
  let primaryResult = state.primaryTrace.at(-1) ?? NaN;
  const windowView = getVisibleWindow();
  const renderSignature = buildRenderSignature(windowView);
  if (renderSignature === state.lastRenderSignature) {
    requestAnimationFrame(animate);
    return;
  }
  state.lastRenderSignature = renderSignature;

  if (elements.valueA) elements.valueA.textContent = formatMonitorValue(raw[0]);
  if (elements.valueB) elements.valueB.textContent = formatMonitorValue(raw[1]);
  if (elements.valueResult) elements.valueResult.textContent = formatMonitorValue(primaryResult);
  if (state.lastError) {
    elements.resultBadge.textContent = "partial";
    elements.resultBadge.className = "badge warn";
  } else {
    const count = state.reconstructionCompilers.filter((entry) => entry.fn && entry.enabled).length;
    elements.resultBadge.textContent = `${count} traces`;
    elements.resultBadge.className = "badge ok";
  }

  renderPlots(primaryResult, windowView.startIndex, windowView.timeValues);
  requestAnimationFrame(animate);
}

function setup() {
  initTheme();
  loadAppSettings();
  buildFormulaSlots();
  state.channelSources = normalizeSourcesArray(state.channelSources);
  syncSourceNamesFromMap();
  buildChannelMap();
  compileAllExpressions();
  setSelectValueClosest(elements.streamPollMs, state.stream.pollMs);
  setSelectValueClosest(elements.streamTransferMs, state.stream.transferMs);
  setSelectValueClosest(elements.streamHistorySec, state.stream.historySec);
  if (elements.streamPollMs) state.stream.pollMs = Number(elements.streamPollMs.value) || state.stream.pollMs;
  if (elements.streamTransferMs) state.stream.transferMs = Number(elements.streamTransferMs.value) || state.stream.transferMs;
  if (elements.streamHistorySec) state.stream.historySec = Number(elements.streamHistorySec.value) || state.stream.historySec;
  applyStreamSettingsFromUI();
  updateAutoSyncUiState();
  syncRenderControlLabels();
  attachYInteractions(elements.reconstructionCanvas, getReconActiveViewKey);
  attachYInteractions(elements.rawCanvas, getRawActiveViewKey);
  bindGlobalPanHandlers();
  updateReconAxisButtons();
  updateRawAxisButtons();
  pushLog("HF2LI companion ready.", "ok");
  pushLog("Connect to LabOne bridge to start real readout.", "ok");
  updateBridgeBadge("warn", "Bridge check...", "Looking for local bridge");
  updateBridgeLatencyText();
  updateFtButtons();

  elements.togglePause.addEventListener("click", () => {
    state.paused = !state.paused;
    elements.togglePause.textContent = state.paused ? "Resume" : "Pause";
    pushLog(state.paused ? "Trace paused." : "Trace resumed.", "ok");
  });

  elements.resetTrace.addEventListener("click", () => {
    resetTraces();
  });

  if (elements.toggleFtRecon) {
    elements.toggleFtRecon.addEventListener("click", () => {
      const next = !(state.ftMode.reconstruction || state.ftMode.raw);
      setFtMode(next);
    });
  }

  if (elements.toggleFtRaw) {
    elements.toggleFtRaw.addEventListener("click", () => {
      const next = !(state.ftMode.reconstruction || state.ftMode.raw);
      setFtMode(next);
    });
  }

  if (elements.reconAxisAmp) {
    elements.reconAxisAmp.addEventListener("click", () => {
      setReconActiveAxis("amp");
    });
  }

  if (elements.reconAxisPhase) {
    elements.reconAxisPhase.addEventListener("click", () => {
      setReconActiveAxis("phase");
    });
  }
  elements.reconAxisAmp?.closest(".axis-mode-group")?.addEventListener("click", (event) => {
    if (event.target?.closest?.("button")) return;
    togglePlotAxis("recon");
  });

  if (elements.rawAxisAmp) {
    elements.rawAxisAmp.addEventListener("click", () => {
      setRawActiveAxis("amp");
    });
  }

  if (elements.rawAxisPhase) {
    elements.rawAxisPhase.addEventListener("click", () => {
      setRawActiveAxis("phase");
    });
  }
  elements.rawAxisAmp?.closest(".axis-mode-group")?.addEventListener("click", (event) => {
    if (event.target?.closest?.("button")) return;
    togglePlotAxis("raw");
  });

  if (elements.exportCsv) {
    elements.exportCsv.addEventListener("click", () => {
      exportVisibleCsv();
    });
  }

  if (elements.themeToggle) {
    elements.themeToggle.addEventListener("click", () => {
      const nextTheme = document.body.classList.contains("dark-theme") ? "light" : "dark";
      setTheme(nextTheme);
      const windowView = getVisibleWindow();
      renderPlots(state.primaryTrace.at(-1) ?? NaN, windowView.startIndex, windowView.timeValues);
    });
  }

  elements.formulaGrid.addEventListener("keydown", (event) => {
    if (event.key === "Enter" && event.ctrlKey) {
      compileAllExpressions();
      pushLog("Reconstruction formulas applied.", "ok");
    }
  });

  elements.windowSeconds.addEventListener("change", () => {
    state.windowSeconds = Number(elements.windowSeconds.value) || 1;
    saveAppSettings();
    const windowView = getVisibleWindow();
    renderPlots(state.primaryTrace.at(-1) ?? NaN, windowView.startIndex, windowView.timeValues);
  });

  if (elements.laboneDevice) {
    elements.laboneDevice.addEventListener("change", () => {
      saveAppSettings();
    });
    elements.laboneDevice.addEventListener("blur", () => {
      saveAppSettings();
    });
  }

  const onStreamControlChanged = async () => {
    applyStreamSettingsFromUI();
    scheduleBridgePolling();
    if (state.bridge.connected) {
      await bridgeSetStreamConfig();
    }
  };
  if (elements.streamPollMs) {
    elements.streamPollMs.addEventListener("change", onStreamControlChanged);
  }
  if (elements.streamTransferMs) {
    elements.streamTransferMs.addEventListener("change", onStreamControlChanged);
  }
  if (elements.streamHistorySec) {
    elements.streamHistorySec.addEventListener("change", onStreamControlChanged);
  }
  if (elements.streamAutoSync) {
    elements.streamAutoSync.addEventListener("change", async () => {
      state.stream.autoSync = Boolean(elements.streamAutoSync.checked);
      updateAutoSyncUiState();
      saveAppSettings();
      if (state.stream.autoSync) {
        const changed = await applyAutoSyncFromLabOneRate(state.stream.laboneRateSps, { skipBridgeConfig: false });
        if (!changed && state.bridge.connected) {
          await bridgeSetStreamConfig();
        }
      }
    });
  }

  const onRenderControlChanged = () => {
    applyRenderSettingsFromUI();
    scheduleSettingsSave();
  };
  if (elements.globalLineWidth) {
    elements.globalLineWidth.addEventListener("input", onRenderControlChanged);
    elements.globalLineWidth.addEventListener("change", onRenderControlChanged);
  }
  if (elements.globalAlpha) {
    elements.globalAlpha.addEventListener("input", onRenderControlChanged);
    elements.globalAlpha.addEventListener("change", onRenderControlChanged);
  }
  if (elements.frameRate) {
    elements.frameRate.addEventListener("input", onRenderControlChanged);
    elements.frameRate.addEventListener("change", onRenderControlChanged);
  }
  if (elements.renderReset) {
    elements.renderReset.addEventListener("click", () => {
      state.render.lineWidth = RENDER_SAFETY.lineWidth.fallback;
      state.render.alpha = RENDER_SAFETY.alpha.fallback;
      state.render.frameFps = RENDER_SAFETY.frameFps.fallback;
      state.channelColors = Array.from({ length: 8 }, () => null);
      state.formulaColors = Array.from({ length: 6 }, () => null);
      syncRenderControlLabels();
      buildChannelMap();
      buildFormulaSlots();
      saveAppSettings();
      pushLog("Render style reset.", "ok");
    });
  }

  if (elements.formulaModalClose) {
    elements.formulaModalClose.addEventListener("click", closeFormulaModal);
  }
  if (elements.formulaModalCancel) {
    elements.formulaModalCancel.addEventListener("click", closeFormulaModal);
  }
  if (elements.formulaModalApply) {
    elements.formulaModalApply.addEventListener("click", applyFormulaModal);
  }
  if (elements.formulaModal) {
    elements.formulaModal.addEventListener("click", (event) => {
      if (event.target === elements.formulaModal) closeFormulaModal();
    });
  }
  if (elements.colorPickerClose) {
    elements.colorPickerClose.addEventListener("click", closeColorPicker);
  }
  if (elements.colorPickerCancel) {
    elements.colorPickerCancel.addEventListener("click", closeColorPicker);
  }
  if (elements.colorPickerApply) {
    elements.colorPickerApply.addEventListener("click", applyColorPicker);
  }
  if (elements.colorPickerInput) {
    elements.colorPickerInput.addEventListener("input", () => {
      const target = state.colorPickerTarget;
      const color = normalizeColorToken(elements.colorPickerInput.value);
      if (!target || !color) return;
      applyColorTarget(target.kind, target.index, color, { rebuild: false, persist: false });
      updateColorButtonPreview(target.kind, target.index, color);
      elements.colorPresetGrid?.querySelectorAll("button[data-color-preset]").forEach((button) => {
        button.classList.toggle("active", button.dataset.colorPreset === color);
      });
    });
  }
  if (elements.colorPickerModal) {
    elements.colorPickerModal.addEventListener("click", (event) => {
      if (event.target === elements.colorPickerModal) closeColorPicker();
    });
  }
  if (elements.formulaModalInput) {
    elements.formulaModalInput.addEventListener("keydown", (event) => {
      if (event.key === "Escape") closeFormulaModal();
      if (event.key === "Enter" && event.ctrlKey) applyFormulaModal();
    });
  }
  document.querySelectorAll("[data-modal-expression]").forEach((button) => {
    button.addEventListener("click", () => {
      insertModalPreset(button.dataset.modalExpression || "");
    });
  });

  document.querySelectorAll("[data-expression]").forEach((button) => {
    button.addEventListener("click", () => {
      const value = button.dataset.expression || "";
      fillPreset(value);
    });
  });

  if (elements.bridgeConnect) {
    elements.bridgeConnect.addEventListener("click", () => {
      bridgeConnect();
    });
  }
  if (elements.bridgeDisconnect) {
    elements.bridgeDisconnect.addEventListener("click", () => {
      bridgeDisconnect();
    });
  }

  window.addEventListener("resize", () => {
    const windowView = getVisibleWindow();
    renderPlots(state.primaryTrace.at(-1) ?? NaN, windowView.startIndex, windowView.timeValues);
  });
  window.addEventListener("beforeunload", () => {
    saveAppSettings();
  });

  bridgeHealthCheck();
  scheduleBridgePolling();
  setInterval(bridgeHealthCheck, 3000);
  saveAppSettings();
  animate();
}

setup();


