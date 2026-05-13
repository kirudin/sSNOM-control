const inputs = {
  a: document.getElementById("targetAInput"),
  b: document.getElementById("targetBInput"),
  velocity: document.getElementById("velocityInput"),
  accel: document.getElementById("accelInput"),
  stepSize: document.getElementById("stepSizeInput"),
  timeZero: document.getElementById("timeZeroInput"),
  umPerPs: document.getElementById("umPerPsInput"),
  delaySign: document.getElementById("delaySignInput"),
};

const buttons = {
  connect: document.getElementById("connectButton"),
  disconnect: document.getElementById("disconnectButton"),
  apply: document.getElementById("applyParametersButton"),
  goA: document.getElementById("goToAButton"),
  goB: document.getElementById("goToBButton"),
  goZero: document.getElementById("goToZeroButton"),
  homing: document.getElementById("homingButton"),
  stop: document.getElementById("stopButton"),
  stepBack: document.getElementById("stepBackButton"),
  stepForward: document.getElementById("stepForwardButton"),
  setDefault: document.getElementById("setDefaultButton"),
  repeat: document.getElementById("repeatToggle"),
  monitorUnitToggle: document.getElementById("monitorUnitToggle"),
  themeToggle: document.getElementById("themeToggle"),
  clearMessages: document.getElementById("clearMessagesButton"),
};

const view = {
  versionApiLatency: document.getElementById("versionApiLatency"),
  versionDeviceLatency: document.getElementById("versionDeviceLatency"),
  connectionStatusText: document.getElementById("connectionStatusText"),
  connectionDetailText: document.getElementById("connectionDetailText"),
  currentMm: document.getElementById("currentMmValue"),
  currentPs: document.getElementById("currentPsValue"),
  currentPos: document.getElementById("currentPositionValue"),
  currentPosLabel: document.getElementById("currentPositionLabel"),
  targets: document.getElementById("monitorTargetsValue"),
  targetsLabel: document.getElementById("monitorTargetsLabel"),
  velocity: document.getElementById("monitorVelocityValue"),
  accel: document.getElementById("monitorAccelValue"),
  expectedTime: document.getElementById("monitorExpectedTimeValue"),
  realTime: document.getElementById("monitorRealTimeValue"),
  homing: document.getElementById("monitorHomingValue"),
  markerA: document.getElementById("markerA"),
  markerB: document.getElementById("markerB"),
  markerACaption: document.getElementById("markerACaption"),
  markerBCaption: document.getElementById("markerBCaption"),
  aTargetTimeHint: document.getElementById("aTargetTimeHint"),
  bTargetTimeHint: document.getElementById("bTargetTimeHint"),
  stepSizeTimeHint: document.getElementById("stepSizeTimeHint"),
  currentMarker: document.getElementById("currentMarker"),
  currentMarkerLabel: document.getElementById("currentMarkerLabel"),
  timeZeroMarker: document.getElementById("timeZeroMarker"),
  stageAxisTop: document.getElementById("stageAxisTop"),
  stageAxisBottom: document.getElementById("stageAxisBottom"),
  connectionDot: document.querySelector(".connection-pill .status-dot"),
  rangeFill: document.getElementById("trackRangeFill"),
  scaleMin: document.getElementById("scaleMinLabel"),
  scaleMid: document.getElementById("scaleMidLabel"),
  scaleMax: document.getElementById("scaleMaxLabel"),
  graphMeta: document.getElementById("graphMetaLabel"),
  graphSvg: document.getElementById("graphSvg"),
  graphGrid: document.getElementById("graphGrid"),
  graphAxes: document.getElementById("graphAxes"),
  graphYLabels: document.getElementById("graphYLabels"),
  graphXLabels: document.getElementById("graphXLabels"),
  graphArea: document.getElementById("graphArea"),
  graphStroke: document.getElementById("graphStroke"),
  messageList: document.getElementById("messageList"),
  leds: {
    servo: document.getElementById("servoLed"),
    stop: document.getElementById("stopLed"),
    moving: document.getElementById("movingLed"),
    plusLimit: document.getElementById("plusLimitLed"),
    minusLimit: document.getElementById("minusLimitLed"),
    alarm: document.getElementById("alarmLed"),
  },
};

const API_BASE = "http://127.0.0.1:8765";

const LIMIT_MIN = 0;
const LIMIT_MAX = 100000;
const LIMIT_LOW_ALERT = 1000;
const LIMIT_HIGH_ALERT = 5000;
const TARGET_MIN = 500;
const TARGET_MAX = 97500;
const DISPLAY_MIN = -1000;
const DISPLAY_MAX = 101000;
const MOTION_LIMITS = {
  a: { min: TARGET_MIN, max: TARGET_MAX, label: "A target" },
  b: { min: TARGET_MIN, max: TARGET_MAX, label: "B target" },
  velocity: { min: 1, max: 30000, label: "Velocity" },
  accel: { min: 1, max: 500, label: "Accel/Decel time" },
  stepSize: { min: 1, max: LIMIT_MAX, label: "Step size" },
};

const DEFAULT_SETTINGS = {
  a: 40000,
  b: 60000,
  velocity: 10000,
  accel: 100,
  stepSize: 150,
};

const state = {
  applied: { ...DEFAULT_SETTINGS },
  currentPos: 33757,
  displayCurrentPos: 33757,
  displayAnimFrame: null,
  homingValue: null,
  isMoving: false,
  connected: false,
  connectionPort: "COM2",
  apiReady: false,
  connectionPhase: "idle",
  apiRttMs: null,
  apiRttAvgMs: null,
  devicePollMs: null,
  devicePollAvgMs: null,
  statusBits: null,
  stopUntil: 0,
  motionOffTimer: null,
  commandBusy: false,
  repeatTimer: null,
  repeatNext: "A",
  pollingInFlight: false,
  versionMetricTimer: null,
  stepPosHoldUntil: 0,
  motionStartAtMs: null,
  motionElapsedMs: 0,
  suspiciousMaxPosHits: 0,
  suspiciousMinPosHits: 0,
  alarmActive: false,
  darkTheme: false,
  messages: [],
};

const motionInputElements = [
  inputs.a,
  inputs.b,
  inputs.velocity,
  inputs.accel,
  inputs.stepSize,
].filter(Boolean);

function parseNumber(value, fallback = 0) {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : fallback;
}

function clamp(value, min, max) {
  return Math.min(Math.max(value, min), max);
}

function formatInt(value) {
  return `${Math.round(value)}`;
}

function formatCount(value) {
  return Math.round(value).toLocaleString("en-US");
}

function formatMm(valueUm) {
  return (valueUm / 1000).toFixed(3);
}

function formatPs(posUm) {
  const timeZero = parseNumber(inputs.timeZero?.value, 30000);
  const umPerPs = Math.max(parseNumber(inputs.umPerPs?.value, 150), 1);
  const sign = parseNumber(inputs.delaySign?.value, 1);
  return (sign * (posUm - timeZero) / umPerPs).toFixed(3);
}

function calcPsValue(posUm) {
  const timeZero = parseNumber(inputs.timeZero?.value, 30000);
  const umPerPs = Math.max(parseNumber(inputs.umPerPs?.value, 150), 1);
  const sign = parseNumber(inputs.delaySign?.value, 1);
  return sign * (posUm - timeZero) / umPerPs;
}

function formatSignedPs(posUm) {
  const value = calcPsValue(posUm);
  const sign = value >= 0 ? "+" : "";
  return `${sign}${value.toFixed(2)} ps`;
}

function formatSeconds(value) {
  return `${value.toFixed(3)} s`;
}

function toDisplayPercent(value) {
  const range = DISPLAY_MAX - DISPLAY_MIN;
  return ((clamp(value, DISPLAY_MIN, DISPLAY_MAX) - DISPLAY_MIN) / range) * 100;
}

function readMotionDraft() {
  return {
    a: parseNumber(inputs.a?.value, state.applied.a),
    b: parseNumber(inputs.b?.value, state.applied.b),
    velocity: parseNumber(inputs.velocity?.value, state.applied.velocity),
    accel: parseNumber(inputs.accel?.value, state.applied.accel),
    stepSize: parseNumber(inputs.stepSize?.value, state.applied.stepSize),
  };
}

function normalizeMotionDraft(draft) {
  return {
    a: clamp(Math.round(draft.a), MOTION_LIMITS.a.min, MOTION_LIMITS.a.max),
    b: clamp(Math.round(draft.b), MOTION_LIMITS.b.min, MOTION_LIMITS.b.max),
    velocity: clamp(Math.round(draft.velocity), MOTION_LIMITS.velocity.min, MOTION_LIMITS.velocity.max),
    accel: clamp(Math.round(draft.accel), MOTION_LIMITS.accel.min, MOTION_LIMITS.accel.max),
    stepSize: clamp(Math.round(draft.stepSize), MOTION_LIMITS.stepSize.min, MOTION_LIMITS.stepSize.max),
  };
}

function clearMotionInputFlags() {
  motionInputElements.forEach((element) => {
    element.classList.remove("input-invalid");
    element.removeAttribute("aria-invalid");
  });
}

function markMotionInputInvalid(name) {
  const element = inputs[name];
  if (!element) return;
  element.classList.add("input-invalid");
  element.setAttribute("aria-invalid", "true");
}

function validateMotionDraft(draft, keys) {
  clearMotionInputFlags();
  for (const key of keys) {
    const limit = MOTION_LIMITS[key];
    const value = draft[key];
    if (!Number.isFinite(value)) {
      markMotionInputInvalid(key);
      return `${limit.label} requires a valid number.`;
    }
    if (!Number.isInteger(value)) {
      markMotionInputInvalid(key);
      return `${limit.label} must be an integer.`;
    }
    if (value < limit.min || value > limit.max) {
      markMotionInputInvalid(key);
      return `${limit.label} must be between ${limit.min} and ${limit.max}. Got ${value}.`;
    }
  }
  return null;
}

function getProfile(config) {
  const distance = Math.abs(config.b - config.a);
  const tAcc = Math.max(config.accel / 1000, 0.001);
  const accelRate = config.velocity / tAcc;
  const fullRampDistance = config.velocity * tAcc;

  if (distance <= fullRampDistance) {
    const triAcc = Math.sqrt(distance / accelRate);
    return {
      type: "triangular",
      distance,
      tAcc: triAcc,
      tCruise: 0,
      tTotal: triAcc * 2,
      vPeak: accelRate * triAcc,
    };
  }

  const cruiseDistance = distance - fullRampDistance;
  const tCruise = cruiseDistance / config.velocity;
  return {
    type: "trapezoidal",
    distance,
    tAcc,
    tCruise,
    tTotal: (tAcc * 2) + tCruise,
    vPeak: config.velocity,
  };
}

function getStepDelta(config) {
  return Math.max(Math.round(config.stepSize), 1);
}

function setLed(element, kind) {
  if (!element) return;
  element.className = `led ${kind}`;
}

function setDisabled(element, disabled) {
  if (!element) return;
  element.disabled = disabled;
}

function applyTheme(isDark) {
  state.darkTheme = Boolean(isDark);
  document.body.classList.toggle("dark-theme", state.darkTheme);
  if (buttons.themeToggle) {
    buttons.themeToggle.checked = state.darkTheme;
  }
  try {
    localStorage.setItem("delaylim-theme", state.darkTheme ? "dark" : "bright");
  } catch (_error) {
    // ignore storage failures
  }
}

function initTheme() {
  let savedTheme = null;
  try {
    savedTheme = localStorage.getItem("delaylim-theme");
  } catch (_error) {
    savedTheme = null;
  }
  const prefersDark = window.matchMedia?.("(prefers-color-scheme: dark)")?.matches;
  applyTheme(savedTheme ? savedTheme === "dark" : Boolean(prefersDark));
}

function setConnectionUi() {
  if (!view.connectionStatusText || !view.connectionDetailText) return;
  const phase = state.connectionPhase;
  if (!state.apiReady) {
    view.connectionStatusText.textContent = "API offline";
    view.connectionDetailText.textContent = "Start delay-stage-python/api_server.py";
  } else if (phase === "connecting") {
    view.connectionStatusText.textContent = "Connecting...";
    view.connectionDetailText.textContent = `Checking ${state.connectionPort}`;
  } else if (phase === "disconnecting") {
    view.connectionStatusText.textContent = "Disconnecting...";
    view.connectionDetailText.textContent = `Closing ${state.connectionPort}`;
  } else if (state.connected) {
    view.connectionStatusText.textContent = "Connected";
    view.connectionDetailText.textContent = `Device responding on ${state.connectionPort}`;
  } else {
    view.connectionStatusText.textContent = "Disconnected";
    view.connectionDetailText.textContent = "Device not connected";
  }
  if (view.connectionDot) {
    const dotClass =
      !state.apiReady ? "status-dot offline"
        : phase === "connecting" || phase === "disconnecting" ? "status-dot pending"
          : state.connected ? "status-dot connected"
            : "status-dot";
    view.connectionDot.className = dotClass;
  }
}

function smoothMetric(prev, next, alpha = 0.2) {
  if (!Number.isFinite(next)) return prev;
  if (!Number.isFinite(prev)) return next;
  return (prev * (1 - alpha)) + (next * alpha);
}

function beginMotionTracking() {
  state.motionStartAtMs = performance.now();
  state.motionElapsedMs = 0;
}

function clearMotionTracking() {
  state.motionStartAtMs = null;
  state.motionElapsedMs = 0;
}

function finishMotionTracking() {
  if (state.motionStartAtMs != null) {
    state.motionElapsedMs = performance.now() - state.motionStartAtMs;
    state.motionStartAtMs = null;
  }
}

function formatHomingState(value) {
  if (!Number.isFinite(value)) return "--";
  if (value === 100) return "100 (Done)";
  if (value === -1) return "-1 (Homing)";
  return `${Math.round(value)}`;
}

async function executeMotionCommand(path, body, errorLabel, options = {}) {
  const preserveCurrentPos = options.preserveCurrentPos !== false;
  beginMotionTracking();
  setCommandBusy(true);
  try {
    const payload = await apiRequest(path, "POST", body);
    applyApiState(payload.state, { preserveCurrentPos });
    return payload;
  } catch (error) {
    clearMotionTracking();
    addAlarmMessage(`${errorLabel} failed: ${error.message}`, "severe");
    return null;
  } finally {
    setCommandBusy(false);
  }
}

async function apiRequest(path, method = "GET", body = null) {
  const started = performance.now();
  const init = { method };
  if (body !== null) {
    init.headers = { "Content-Type": "application/json" };
    init.body = JSON.stringify(body);
  }
  const response = await fetch(`${API_BASE}${path}`, init);
  const payload = await response.json();
  const elapsed = performance.now() - started;
  state.apiRttMs = elapsed;
  state.apiRttAvgMs = smoothMetric(state.apiRttAvgMs, elapsed, 0.2);
  if (!response.ok || payload.ok === false) {
    throw new Error(payload.error || `HTTP ${response.status}`);
  }
  return payload;
}

function applyApiState(snapshot, options = {}) {
  if (!snapshot) return;
  const liveOnly = Boolean(options.liveOnly);
  const updateMotionState = Boolean(options.updateMotionState);
  const preserveCurrentPos = Boolean(options.preserveCurrentPos);
  state.connected = Boolean(snapshot.connected);
  state.connectionPort = snapshot.port || "COM2";
  if (!state.connected) {
    state.homingValue = null;
  }

  const mapping = snapshot.target_mapping || null;
  if (snapshot.data) {
    const data = snapshot.data;
    if (typeof data.homing === "number") {
      state.homingValue = data.homing;
    }
    if (!preserveCurrentPos && typeof data.pos === "number") {
      const candidatePos = clamp(data.pos, LIMIT_MIN, LIMIT_MAX);
      const bits = snapshot.status_bits || null;
      const plusLimit = bits ? Boolean(bits.plus_limit) : false;
      const minusLimit = bits ? Boolean(bits.minus_limit) : false;
      const prev = state.currentPos;
      const holdCurrentPos = liveOnly && Date.now() < state.stepPosHoldUntil;

      if (!holdCurrentPos) {
        const suspiciousMax =
          liveOnly &&
          candidatePos === LIMIT_MAX &&
          !plusLimit &&
          prev < (LIMIT_MAX - 2000);
        const suspiciousMin =
          liveOnly &&
          candidatePos === LIMIT_MIN &&
          !minusLimit &&
          prev > (LIMIT_MIN + 2000);

        if (suspiciousMax) {
          state.suspiciousMaxPosHits += 1;
          if (state.suspiciousMaxPosHits >= 3) {
            state.currentPos = candidatePos;
            state.suspiciousMaxPosHits = 0;
          }
        } else if (suspiciousMin) {
          state.suspiciousMinPosHits += 1;
          if (state.suspiciousMinPosHits >= 3) {
            state.currentPos = candidatePos;
            state.suspiciousMinPosHits = 0;
          }
        } else {
          state.currentPos = candidatePos;
          state.suspiciousMaxPosHits = 0;
          state.suspiciousMinPosHits = 0;
          if (!liveOnly) {
            state.displayCurrentPos = candidatePos;
          } else {
            startDisplayAnimation();
          }
        }
      }
    }
    if (updateMotionState) {
      if (mapping && typeof mapping.target_a_pos === "number") {
        state.applied.a = clamp(mapping.target_a_pos, LIMIT_MIN, LIMIT_MAX);
      } else if (typeof data.ini_pos === "number") {
        state.applied.a = clamp(data.ini_pos, LIMIT_MIN, LIMIT_MAX);
      }
      if (mapping && typeof mapping.target_b_pos === "number") {
        state.applied.b = clamp(mapping.target_b_pos, LIMIT_MIN, LIMIT_MAX);
      } else if (typeof data.fin_pos === "number") {
        state.applied.b = clamp(data.fin_pos, LIMIT_MIN, LIMIT_MAX);
      }
      if (typeof data.vel === "number") state.applied.velocity = Math.max(data.vel, 1);
      if (typeof data.acc === "number") state.applied.accel = Math.max(data.acc, 1);
    }
  }
  if (snapshot.metrics) {
    const deviceMs = Number(snapshot.metrics.snapshot_ms);
    if (Number.isFinite(deviceMs)) {
      state.devicePollMs = deviceMs;
      state.devicePollAvgMs = smoothMetric(state.devicePollAvgMs, deviceMs, 0.2);
    }
  }

  if (snapshot.status_bits) {
    const wasMoving = state.isMoving;
    state.statusBits = snapshot.status_bits;
    state.isMoving = Boolean(snapshot.status_bits.moving);
    state.alarmActive = Boolean(snapshot.status_bits.alarm);
    if (state.isMoving && state.motionStartAtMs == null) beginMotionTracking();
    if (wasMoving && !state.isMoving) finishMotionTracking();
  } else {
    state.statusBits = null;
    state.isMoving = false;
    finishMotionTracking();
  }

}

function renderVersionMetrics() {
  if (view.versionApiLatency) {
    const value = Number.isFinite(state.apiRttAvgMs) ? state.apiRttAvgMs : state.apiRttMs;
    view.versionApiLatency.textContent = Number.isFinite(value) ? `${Math.round(value)} ms` : "-- ms";
  }
  if (view.versionDeviceLatency) {
    const value = Number.isFinite(state.devicePollAvgMs) ? state.devicePollAvgMs : state.devicePollMs;
    view.versionDeviceLatency.textContent = Number.isFinite(value) ? `${Math.round(value)} ms` : "-- ms";
  }
}

function updateControlLocks() {
  const lock = state.isMoving || state.commandBusy;
  const noConnection = !state.connected;
  const connectionBusy = state.connectionPhase !== "idle";

  [
    inputs.a,
    inputs.b,
    inputs.velocity,
    inputs.accel,
    inputs.stepSize,
  ].forEach((el) => setDisabled(el, lock || noConnection));

  [
    buttons.apply,
    buttons.goA,
    buttons.goB,
    buttons.goZero,
    buttons.stepBack,
    buttons.stepForward,
    buttons.setDefault,
    buttons.repeat,
    buttons.homing,
  ].forEach((el) => setDisabled(el, lock || noConnection));

  setDisabled(buttons.stop, noConnection);
  setDisabled(buttons.connect, state.connected || connectionBusy);
  setDisabled(buttons.disconnect, !state.connected || connectionBusy);
}

function addAlarmMessage(text, level = "warn") {
  state.messages.unshift({
    id: Date.now() + Math.random(),
    time: new Date().toLocaleString("en-US", {
      hour12: false,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
    }),
    text,
    level,
  });
  state.messages = state.messages.slice(0, 20);
  if (level === "severe") {
    state.alarmActive = true;
  }
}

function clearMessagesAndAlarm() {
  state.messages = [];
  state.alarmActive = false;
  renderAll();
}

function renderMessages() {
  if (!view.messageList) return;
  if (state.messages.length === 0) {
    view.messageList.innerHTML = `<p class="message-empty">No active alarms.</p>`;
    return;
  }
  view.messageList.innerHTML = state.messages
    .map((msg) => `<div class="message-item ${msg.level || "warn"}"><span>${msg.time}</span><strong>${msg.text}</strong></div>`)
    .join("");
}

function pulseMotion(durationMs = 300) {
  state.isMoving = true;
  if (state.motionOffTimer) {
    clearTimeout(state.motionOffTimer);
  }
  state.motionOffTimer = setTimeout(() => {
    state.isMoving = false;
    renderAll();
  }, durationMs);
}

function startDisplayAnimation() {
  if (state.displayAnimFrame) return;
  const tick = () => {
    const delta = state.currentPos - state.displayCurrentPos;
    if (Math.abs(delta) < 0.5) {
      state.displayCurrentPos = state.currentPos;
      state.displayAnimFrame = null;
      renderSchematic(state.applied);
      return;
    }
    state.displayCurrentPos += delta * 0.13;
    renderSchematic(state.applied);
    state.displayAnimFrame = requestAnimationFrame(tick);
  };
  state.displayAnimFrame = requestAnimationFrame(tick);
}

function setCommandBusy(isBusy) {
  state.commandBusy = Boolean(isBusy);
  renderAll({ full: false });
}

function clearRepeatTimer() {
  if (state.repeatTimer) {
    clearInterval(state.repeatTimer);
    state.repeatTimer = null;
  }
}

function getRepeatIntervalMs(profile) {
  return clamp(Math.round(profile.tTotal * 1000), 450, 4000);
}

function runRepeatStep() {
  const nextTarget = state.repeatNext === "A" ? state.applied.a : state.applied.b;
  state.repeatNext = state.repeatNext === "A" ? "B" : "A";
  moveTo(nextTarget, false);
}

function startRepeatLoop() {
  clearRepeatTimer();
  const profile = getProfile(state.applied);
  state.repeatNext = "A";
  runRepeatStep();
  state.repeatTimer = setInterval(runRepeatStep, getRepeatIntervalMs(profile));
}

function stopAllMotion() {
  clearRepeatTimer();
  if (buttons.repeat) {
    buttons.repeat.checked = false;
  }
  state.isMoving = false;
  finishMotionTracking();
  state.stopUntil = Date.now() + 1200;
  renderAll({ full: false });
}

function updateStatusByPosition() {
  const hitPlus = state.currentPos >= (LIMIT_MAX - LIMIT_HIGH_ALERT);
  const hitMinus = state.currentPos <= (LIMIT_MIN + LIMIT_LOW_ALERT);
  if (hitPlus) {
    addAlarmMessage(`Reached +Limit (${LIMIT_MAX})`, "severe");
  }
  if (hitMinus) {
    addAlarmMessage(`Reached -Limit (${LIMIT_MIN})`, "severe");
  }
}

function updateLeds() {
  const bits = state.statusBits;
  const isServoOn = bits ? Boolean(bits.servo_on) : false;
  const isMoving = bits ? Boolean(bits.moving) : state.isMoving;
  const isStop = bits ? Boolean(bits.stopped) : Date.now() < state.stopUntil;
  const isPlusLimit =
    Boolean(bits?.plus_limit) || state.currentPos >= (LIMIT_MAX - LIMIT_HIGH_ALERT);
  const isMinusLimit =
    Boolean(bits?.minus_limit) || state.currentPos <= (LIMIT_MIN + LIMIT_LOW_ALERT);
  const isAlarmFromDevice = bits ? Boolean(bits.alarm) : false;
  const isSevereMessage = state.messages.some((msg) => msg.level === "severe");
  const isWarnMessage = state.messages.length > 0;
  const alarmLevel = isAlarmFromDevice || state.alarmActive || isSevereMessage ? "red" : (isWarnMessage ? "yellow" : "gray");

  setLed(view.leds.servo, isServoOn ? "green" : "gray");
  setLed(view.leds.moving, isMoving ? "green" : "gray");
  setLed(view.leds.stop, isStop ? "red" : "gray");
  setLed(view.leds.plusLimit, isPlusLimit ? "red" : "gray");
  setLed(view.leds.minusLimit, isMinusLimit ? "red" : "gray");
  setLed(view.leds.alarm, alarmLevel);
}

function renderUnits() {
  if (view.currentMm) {
    view.currentMm.textContent = formatMm(state.currentPos);
  }
  if (view.currentPs) {
    view.currentPs.textContent = formatPs(state.currentPos);
  }
}

function renderTargetHints() {
  const aValue = clamp(parseNumber(inputs.a?.value, state.applied.a), LIMIT_MIN, LIMIT_MAX);
  const bValue = clamp(parseNumber(inputs.b?.value, state.applied.b), LIMIT_MIN, LIMIT_MAX);
  const stepSize = Math.max(parseNumber(inputs.stepSize?.value, state.applied.stepSize), 0);

  if (view.aTargetTimeHint) {
    view.aTargetTimeHint.textContent = `${calcPsValue(aValue).toFixed(2)} ps`;
  }
  if (view.bTargetTimeHint) {
    view.bTargetTimeHint.textContent = `${calcPsValue(bValue).toFixed(2)} ps`;
  }
  if (view.stepSizeTimeHint) {
    const umPerPs = Math.max(parseNumber(inputs.umPerPs?.value, 150), 1);
    view.stepSizeTimeHint.textContent = `${(stepSize / umPerPs).toFixed(2)} ps`;
  }
}

function renderSchematic(config) {
  const aPct = toDisplayPercent(config.a);
  const bPct = toDisplayPercent(config.b);
  const currentPct = toDisplayPercent(state.displayCurrentPos);
  const timeZeroPct = toDisplayPercent(parseNumber(inputs.timeZero?.value, 30000));
  const leftPct = Math.min(aPct, bPct);
  const widthPct = Math.abs(aPct - bPct);

  if (view.markerA) view.markerA.style.left = `${aPct}%`;
  if (view.markerB) view.markerB.style.left = `${bPct}%`;
  if (view.currentMarker) view.currentMarker.style.left = `${currentPct}%`;
  if (view.timeZeroMarker) view.timeZeroMarker.style.left = `${timeZeroPct}%`;
  if (view.rangeFill) {
    view.rangeFill.style.left = `${leftPct}%`;
    view.rangeFill.style.width = "0%";
  }

  if (view.markerACaption) view.markerACaption.textContent = formatCount(config.a);
  if (view.markerBCaption) view.markerBCaption.textContent = formatCount(config.b);
  if (view.currentMarkerLabel) {
    view.currentMarkerLabel.innerHTML = `
      <span class="current-label-main">Current</span>
      <span class="current-label-sub">${formatCount(state.displayCurrentPos)} | ${formatSignedPs(state.displayCurrentPos)}</span>
    `;
  }

  const ticks = Array.from({ length: 7 }, (_, index) => Math.round((100000 * index) / 6));
  const axisTop = ticks
    .map((tick) => `<span style="left:${toDisplayPercent(tick)}%">${formatSignedPs(tick)}</span>`)
    .join("");
  const axisBottom = ticks
    .map((tick) => `<span style="left:${toDisplayPercent(tick)}%">${formatCount(tick)}</span>`)
    .join("");

  if (view.stageAxisTop) view.stageAxisTop.innerHTML = axisTop;
  if (view.stageAxisBottom) view.stageAxisBottom.innerHTML = axisBottom;
}

function renderMonitor(config, profile) {
  const t0Mode = Boolean(buttons.monitorUnitToggle?.checked);
  const realTimeSeconds = state.isMoving
    ? ((state.motionStartAtMs == null ? performance.now() : performance.now() - state.motionStartAtMs) / 1000)
    : (state.motionElapsedMs / 1000);

  if (view.currentPosLabel) {
    view.currentPosLabel.textContent = t0Mode ? "Current point (ps)" : "Current position";
  }
  if (view.targetsLabel) {
    view.targetsLabel.textContent = t0Mode ? "A/B (ps)" : "A/B";
  }

  if (view.currentPos) {
    view.currentPos.textContent = t0Mode ? formatPs(state.currentPos) : formatInt(state.currentPos);
  }
  if (view.targets) {
    view.targets.textContent = t0Mode
      ? `${formatPs(config.a)} / ${formatPs(config.b)}`
      : `${formatInt(config.a)} / ${formatInt(config.b)}`;
  }
  if (view.velocity) view.velocity.textContent = formatInt(config.velocity);
  if (view.accel) view.accel.textContent = formatInt(config.accel);
  if (view.expectedTime) view.expectedTime.textContent = formatSeconds(profile.tTotal);
  if (view.realTime) view.realTime.textContent = formatSeconds(Math.max(realTimeSeconds, 0));
  if (view.homing) view.homing.textContent = formatHomingState(state.homingValue);
}

function svgLine(x1, y1, x2, y2) {
  return `<line x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}"></line>`;
}

function svgText(x, y, text, anchor = "start") {
  return `<text x="${x}" y="${y}" text-anchor="${anchor}">${text}</text>`;
}

function getGraphGeometry() {
  const fallback = {
    boxLeft: 24,
    boxTop: 16,
    boxWidth: 236,
    boxHeight: 370,
  };

  const rect = view.graphSvg?.querySelector(".graph-bg");
  const boxLeft = Number.parseFloat(rect?.getAttribute("x")) || fallback.boxLeft;
  const boxTop = Number.parseFloat(rect?.getAttribute("y")) || fallback.boxTop;
  const boxWidth = Number.parseFloat(rect?.getAttribute("width")) || fallback.boxWidth;
  const boxHeight = Number.parseFloat(rect?.getAttribute("height")) || fallback.boxHeight;

  const leftInset = boxWidth * 0.136;
  const rightInset = boxWidth * 0.042;
  const topInset = boxHeight * 0.076;
  const bottomInset = boxHeight * 0.059;

  const plotLeft = boxLeft + leftInset;
  const plotRight = boxLeft + boxWidth - rightInset;
  const plotTop = boxTop + topInset;
  const plotBottom = boxTop + boxHeight - bottomInset;

  return {
    boxLeft,
    boxTop,
    boxWidth,
    boxHeight,
    plotLeft,
    plotRight,
    plotTop,
    plotBottom,
    plotWidth: plotRight - plotLeft,
    plotHeight: plotBottom - plotTop,
  };
}

function renderGraph(profile) {
  const {
    plotLeft,
    plotRight,
    plotTop,
    plotBottom,
    plotWidth,
    plotHeight,
  } = getGraphGeometry();

  const timeToX = (time) => plotLeft + ((profile.tTotal <= 0 ? 0 : time / profile.tTotal) * plotWidth);
  const speedToY = (speed) => plotBottom - ((speed / Math.max(profile.vPeak, 1)) * (plotHeight - 16));

  const x0 = timeToX(0);
  const x1 = timeToX(profile.tAcc);
  const x2 = timeToX(profile.tAcc + profile.tCruise);
  const x3 = timeToX(profile.tTotal);
  const y0 = plotBottom;
  const yPeak = speedToY(profile.vPeak);

  const verticals = [];
  const horizontals = [];
  for (let i = 0; i <= 5; i += 1) {
    const x = plotLeft + (plotWidth / 5) * i;
    verticals.push(svgLine(x, plotTop, x, plotBottom));
  }
  for (let i = 0; i <= 4; i += 1) {
    const y = plotTop + (plotHeight / 4) * i;
    horizontals.push(svgLine(plotLeft, y, plotRight, y));
  }
  if (view.graphGrid) view.graphGrid.innerHTML = [...verticals, ...horizontals].join("");

  if (view.graphAxes) {
    view.graphAxes.innerHTML = [
      svgLine(plotLeft, plotBottom, plotRight, plotBottom),
      svgLine(plotLeft, plotTop, plotLeft, plotBottom),
      svgLine(plotLeft, plotTop, plotLeft + 5, plotTop + 8),
      svgLine(plotLeft, plotTop, plotLeft - 5, plotTop + 8),
      svgLine(plotRight, plotBottom, plotRight - 7, plotBottom - 4),
      svgLine(plotRight, plotBottom, plotRight - 7, plotBottom + 4),
    ].join("");
  }

  if (view.graphYLabels) {
    view.graphYLabels.innerHTML = [svgText(plotLeft - 6, plotBottom + 4, "0", "end")].join("");
  }
  if (view.graphXLabels) {
    view.graphXLabels.innerHTML = [
      svgText(plotLeft, plotBottom + 16, "0.000 s", "start"),
      svgText(plotRight, plotBottom + 16, formatSeconds(profile.tTotal), "end"),
    ].join("");
  }

  if (view.graphArea && view.graphStroke) {
    if (profile.distance === 0) {
      view.graphArea.setAttribute("d", `M ${x0} ${y0} L ${x3} ${y0} L ${x3} ${y0} Z`);
      view.graphStroke.setAttribute("d", `M ${x0} ${y0} L ${x3} ${y0}`);
    } else if (profile.type === "triangular") {
      view.graphArea.setAttribute("d", `M ${x0} ${y0} L ${x1} ${yPeak} L ${x3} ${y0} L ${x3} ${y0} Z`);
      view.graphStroke.setAttribute("d", `M ${x0} ${y0} L ${x1} ${yPeak} L ${x3} ${y0}`);
    } else {
      view.graphArea.setAttribute("d", `M ${x0} ${y0} L ${x1} ${yPeak} L ${x2} ${yPeak} L ${x3} ${y0} L ${x3} ${y0} Z`);
      view.graphStroke.setAttribute("d", `M ${x0} ${y0} L ${x1} ${yPeak} L ${x2} ${yPeak} L ${x3} ${y0}`);
    }
  }

  if (view.graphMeta) {
    view.graphMeta.textContent = `${profile.type} | tacc ${formatSeconds(profile.tAcc)} | cruise ${formatSeconds(profile.tCruise)}`;
  }
}

function renderAll(options = {}) {
  const full = options.full !== false;
  const config = state.applied;
  const profile = getProfile(config);
  setConnectionUi();
  renderUnits();
  renderSchematic(config);
  renderMonitor(config, profile);
  if (full) {
    renderTargetHints();
    renderGraph(profile);
  }
  renderMessages();
  updateControlLocks();
  updateLeds();
}

function applyInputs() {
  const draft = readMotionDraft();
  const validationError = validateMotionDraft(draft, ["a", "b", "velocity", "accel"]);
  if (validationError) {
    addAlarmMessage(validationError, "severe");
    renderAll();
    return;
  }
  const snapshot = normalizeMotionDraft(draft);
  if (!state.apiReady || !state.connected) {
    state.applied = snapshot;
    state.stopUntil = 0;
    if (buttons.repeat?.checked) {
      startRepeatLoop();
    }
    renderAll();
    return;
  }
  clearMotionInputFlags();
  setCommandBusy(true);
  apiRequest("/set_params", "POST", {
    a: snapshot.a,
    b: snapshot.b,
    velocity: snapshot.velocity,
    accel: snapshot.accel,
  })
    .then((payload) => {
      applyApiState(payload.state, { updateMotionState: true, preserveCurrentPos: true });
      renderAll();
    })
    .catch((error) => {
      clearMotionTracking();
      addAlarmMessage(`Apply failed: ${error.message}`, "severe");
    })
    .finally(() => {
      setCommandBusy(false);
    });
}

function moveTo(position, detectLimits = true) {
  if (state.apiReady && state.connected) {
    const target = Math.abs(position - state.applied.a) <= Math.abs(position - state.applied.b) ? "a" : "b";
    return executeMotionCommand("/move", { target }, "Move");
  }
  state.currentPos = clamp(position, LIMIT_MIN, LIMIT_MAX);
  state.displayCurrentPos = state.currentPos;
  state.stopUntil = 0;
  pulseMotion();
  if (detectLimits) {
    updateStatusByPosition();
  }
  renderAll();
}

function moveAbsolute(position) {
  if (state.apiReady && state.connected) {
    return executeMotionCommand("/move_absolute", { target: Math.round(position) }, "Move T0");
  }
  state.currentPos = clamp(position, LIMIT_MIN, LIMIT_MAX);
  state.displayCurrentPos = state.currentPos;
  state.stopUntil = 0;
  pulseMotion();
  renderAll();
}

function stepMove(direction) {
  if (state.apiReady && state.connected) {
    const draft = readMotionDraft();
    const validationError = validateMotionDraft(draft, ["stepSize"]);
    if (validationError) {
      addAlarmMessage(validationError, "severe");
      renderAll();
      return;
    }
    const normalized = normalizeMotionDraft(draft);
    state.stepPosHoldUntil = Date.now() + 700;
    return executeMotionCommand("/step", {
      direction,
      step_size: normalized.stepSize,
    }, "Step");
  }
  const delta = getStepDelta(state.applied);
  moveTo(state.currentPos + (direction * delta));
}

async function connectDevice() {
  state.connectionPhase = "connecting";
  setCommandBusy(true);
  renderAll({ full: false });
  try {
    const payload = await apiRequest("/connect", "POST", {
      port: state.connectionPort || "COM2",
    });
    state.apiReady = true;
    applyApiState(payload.state, { preserveCurrentPos: true });
    await pollDeviceState();
  } catch (error) {
    if (error instanceof TypeError) {
      state.apiReady = false;
    }
    addAlarmMessage(`Connect failed: ${error.message}`, "severe");
  } finally {
    state.connectionPhase = "idle";
    setCommandBusy(false);
  }
}

async function disconnectDevice() {
  if (!state.apiReady) {
    state.connected = false;
    state.connectionPhase = "idle";
    clearMotionTracking();
    renderAll({ full: false });
    return;
  }
  try {
    state.connectionPhase = "disconnecting";
    setCommandBusy(true);
    renderAll({ full: false });
    const payload = await apiRequest("/disconnect", "POST", {});
    applyApiState(payload.state, { preserveCurrentPos: true });
    clearMotionTracking();
    await pollDeviceState();
  } catch (error) {
    if (error instanceof TypeError) {
      state.apiReady = false;
    }
    addAlarmMessage(`Disconnect failed: ${error.message}`, "severe");
  } finally {
    state.connectionPhase = "idle";
    setCommandBusy(false);
  }
}

async function stopMotion() {
  if (!state.apiReady || !state.connected) {
    stopAllMotion();
    return;
  }
  try {
    setCommandBusy(true);
    const payload = await apiRequest("/stop", "POST", {});
    applyApiState(payload.state, { preserveCurrentPos: true });
  } catch (error) {
    addAlarmMessage(`Stop failed: ${error.message}`, "severe");
  } finally {
    setCommandBusy(false);
  }
}

async function startHoming() {
  if (!state.apiReady || !state.connected) {
    addAlarmMessage("Connect device first.", "warn");
    renderAll({ full: false });
    return;
  }
  return executeMotionCommand("/home", {}, "Homing");
}

async function pollDeviceState() {
  if (!state.apiReady || state.pollingInFlight) return;
  state.pollingInFlight = true;
  try {
    const payload = await apiRequest("/state?full=0");
    state.apiReady = true;
    applyApiState(payload.state, { liveOnly: true });
    renderAll({ full: false });
  } catch (_error) {
    state.apiReady = false;
    state.connectionPhase = "idle";
    state.connected = false;
    renderAll({ full: false });
  } finally {
    state.pollingInFlight = false;
  }
}

async function initBackend() {
  try {
    await apiRequest("/health");
    state.apiReady = true;
    await pollDeviceState();
  } catch (_error) {
    state.apiReady = false;
  }
  renderAll();
  renderVersionMetrics();
}

buttons.connect?.addEventListener("click", connectDevice);
buttons.disconnect?.addEventListener("click", disconnectDevice);
buttons.apply?.addEventListener("click", applyInputs);
buttons.goA?.addEventListener("click", () => moveTo(state.applied.a));
buttons.goB?.addEventListener("click", () => moveTo(state.applied.b));
buttons.goZero?.addEventListener("click", () => moveAbsolute(parseNumber(inputs.timeZero?.value, 30000)));
buttons.homing?.addEventListener("click", startHoming);
buttons.stop?.addEventListener("click", stopMotion);
buttons.stepBack?.addEventListener("click", () => stepMove(-1));
buttons.stepForward?.addEventListener("click", () => stepMove(1));

buttons.repeat?.addEventListener("change", (event) => {
  if (state.apiReady) {
    // Repeat backend loop will be implemented after core motion integration.
    if (event.target?.checked) {
      addAlarmMessage("Repeat backend mode: coming next.", "warn");
      event.target.checked = false;
      renderAll();
    }
    return;
  }
  if (event.target?.checked) {
    startRepeatLoop();
    return;
  }
  clearRepeatTimer();
  state.isMoving = false;
  renderAll();
});

buttons.setDefault?.addEventListener("click", () => {
  inputs.a.value = `${DEFAULT_SETTINGS.a}`;
  inputs.b.value = `${DEFAULT_SETTINGS.b}`;
  inputs.velocity.value = `${DEFAULT_SETTINGS.velocity}`;
  inputs.accel.value = `${DEFAULT_SETTINGS.accel}`;
  inputs.stepSize.value = `${DEFAULT_SETTINGS.stepSize}`;
  if (state.apiReady && state.connected) {
    applyInputs();
  } else {
    state.applied = { ...DEFAULT_SETTINGS };
    stopAllMotion();
    renderAll();
  }
});

buttons.clearMessages?.addEventListener("click", clearMessagesAndAlarm);
buttons.monitorUnitToggle?.addEventListener("change", renderAll);
buttons.themeToggle?.addEventListener("change", (event) => applyTheme(Boolean(event.target?.checked)));
inputs.a?.addEventListener("input", renderTargetHints);
inputs.a?.addEventListener("change", renderTargetHints);
inputs.b?.addEventListener("input", renderTargetHints);
inputs.b?.addEventListener("change", renderTargetHints);
inputs.stepSize?.addEventListener("input", () => {
  state.applied.stepSize = Math.max(parseNumber(inputs.stepSize?.value, state.applied.stepSize), 1);
  renderTargetHints();
});
inputs.stepSize?.addEventListener("change", () => {
  state.applied.stepSize = Math.max(parseNumber(inputs.stepSize?.value, state.applied.stepSize), 1);
  renderTargetHints();
});

[inputs.a, inputs.b, inputs.velocity, inputs.accel, inputs.stepSize].forEach((element) => {
  element?.addEventListener("input", () => {
    element.classList.remove("input-invalid");
    element.removeAttribute("aria-invalid");
  });
});

[inputs.timeZero, inputs.umPerPs, inputs.delaySign].forEach((element) => {
  element?.addEventListener("input", renderAll);
  element?.addEventListener("change", renderAll);
});

window.addEventListener("resize", renderAll);

initTheme();
initBackend();
// Keep the UI responsive without overwhelming the serial bridge.
setInterval(pollDeviceState, 80);
state.versionMetricTimer = setInterval(renderVersionMetrics, 3000);
renderAll();
