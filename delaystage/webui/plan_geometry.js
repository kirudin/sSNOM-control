/* Shared normalized-image geometry. This module has no device access. */
((root) => {
  const LIMITS = Object.freeze({line: 500, grid: 256, positions: 65536, shapes: 5000, repeats: 100});
  const clamp = (v, low = 0, high = 1) => Math.max(low, Math.min(high, v));
  function scannerPosition(g, u, v) {
    const x = (u - 0.5) * g.x_range_um;
    const y = (0.5 - v) * g.y_range_um;
    const a = g.angle_deg * Math.PI / 180;
    return { x: g.x_center_um + x * Math.cos(a) - y * Math.sin(a),
      y: g.y_center_um + x * Math.sin(a) + y * Math.cos(a) };
  }
  function pointCount(shape) {
    return shape.type === "point" ? 1 : shape.type === "line" ? shape.count : shape.nx * shape.ny;
  }
  function constrainedEndpoint(g, type, anchor, pointer) {
    const du = pointer.u - anchor.u, dv = pointer.v - anchor.v;
    const width = g.x_range_um, height = g.y_range_um;
    if (type === "line") {
      return Math.abs(du * width) >= Math.abs(dv * height)
        ? {u: pointer.u, v: anchor.v} : {u: anchor.u, v: pointer.v};
    }
    if (type !== "grid") return {...pointer};
    const sx = du < 0 ? -1 : 1, sy = dv < 0 ? -1 : 1;
    // Clip both dimensions together so the physical square stays inside the image.
    const size = Math.min(Math.max(Math.abs(du * width), Math.abs(dv * height)),
      (sx > 0 ? 1 - anchor.u : anchor.u) * width,
      (sy > 0 ? 1 - anchor.v : anchor.v) * height);
    return {u: clamp(anchor.u + sx * size / width), v: clamp(anchor.v + sy * size / height)};
  }
  function points(shape) {
    return Array.from({length: pointCount(shape)}, (_, i) => pointAt(shape, i));
  }
  function pointAt(shape, index) {
    if (!Number.isInteger(index) || index < 0 || index >= pointCount(shape)) throw new Error("Point index out of range.");
    if (shape.type === "point") return {...shape.a};
    if (shape.type === "line") {
      const t = index / (shape.count - 1);
      return {u: shape.a.u + t * (shape.b.u - shape.a.u), v: shape.a.v + t * (shape.b.v - shape.a.v)};
    }
    const row = Math.floor(index / shape.nx), k = index % shape.nx;
    const col = row % 2 ? shape.nx - 1 - k : k;
    return {u: shape.a.u + col / (shape.nx - 1) * (shape.b.u - shape.a.u),
      v: shape.a.v + row / (shape.ny - 1) * (shape.b.v - shape.a.v)};
  }
  function previewIndices(shape, budget) {
    const size = pointCount(shape);
    budget = Math.max(1, Math.floor(budget));
    if (size <= budget) return Array.from({length: size}, (_, i) => i);
    if (shape.type !== "grid" || budget < 4) {
      if (budget === 1) return [0];
      return Array.from({length: budget}, (_, i) => Math.round(i * (size - 1) / (budget - 1)));
    }
    // Sample image rows/columns uniformly, not every Nth serpentine index (which aliases diagonally).
    const cols = Math.min(shape.nx, Math.floor(budget / 2), Math.max(2, Math.floor(Math.sqrt(budget * shape.nx / shape.ny))));
    const rows = Math.min(shape.ny, Math.floor(budget / cols));
    const result = [];
    for (let j = 0; j < rows; j++) {
      const row = Math.round(j * (shape.ny - 1) / (rows - 1));
      for (let i = 0; i < cols; i++) {
        const col = Math.round(i * (shape.nx - 1) / (cols - 1));
        result.push(row * shape.nx + (row % 2 ? shape.nx - 1 - col : col));
      }
    }
    return result;
  }
  function translate(shape, du, dv) {
    const anchors = shape.b ? [shape.a, shape.b] : [shape.a];
    du = clamp(du, -Math.min(...anchors.map(p => p.u)), 1 - Math.max(...anchors.map(p => p.u)));
    dv = clamp(dv, -Math.min(...anchors.map(p => p.v)), 1 - Math.max(...anchors.map(p => p.v)));
    const shifted = { ...shape, a: { u: shape.a.u + du, v: shape.a.v + dv } };
    if (shape.b) shifted.b = { u: shape.b.u + du, v: shape.b.v + dv };
    return shifted;
  }
  function dimensions(g, shape) {
    if (!shape.b) return null;
    // Scan-local distances use physical ranges; rotating the frame preserves lengths.
    const width = Math.abs(shape.b.u - shape.a.u) * g.x_range_um;
    const height = Math.abs(shape.b.v - shape.a.v) * g.y_range_um;
    if (shape.type === "line") {
      const length = Math.hypot(width, height);
      return { length, spacing: length / (shape.count - 1) };
    }
    return { width, height, spacingX: width / (shape.nx - 1), spacingY: height / (shape.ny - 1) };
  }
  function sameScanFrame(a, b) {
    if (!a?.geometry || !b?.geometry) return false;
    if ((a.scanner || "") !== (b.scanner || "") || (a.scanner_calibration || "") !== (b.scanner_calibration || "")) return false;
    const keys = ["x_center_um", "y_center_um", "x_range_um", "y_range_um"];
    if (!keys.every(k => Number.isFinite(a.geometry[k]) && Number.isFinite(b.geometry[k]) && Math.abs(a.geometry[k] - b.geometry[k]) <= 1e-9)) return false;
    const aa = a.geometry.angle_deg, ba = b.geometry.angle_deg;
    if (!Number.isFinite(aa) || !Number.isFinite(ba)) return false;
    return Math.abs(((aa - ba + 180) % 360 + 360) % 360 - 180) <= 1e-7;
  }
  function editDimension(g, shape, key, value) {
    if (!Number.isFinite(value) || value <= 0) throw new Error("Enter a positive finite value in um.");
    if (!g || ![g.x_range_um, g.y_range_um].every(n => Number.isFinite(n) && n > 0)) throw new Error("Scan dimensions are unavailable.");
    const d = dimensions(g, shape);
    if (!d) throw new Error("Select a line or grid first.");
    const next = {...shape, a: {...shape.a}, b: {...shape.b}};
    const spacingCount = (span, maximum) => {
      if (value > span * (1 + 1e-9)) throw new Error("Spacing cannot exceed the selected length.");
      const count = Math.round(span / value) + 1;
      if (!Number.isSafeInteger(count) || count < 2 || count > maximum)
        throw new Error(`Spacing requires more than ${maximum} points. Increase the spacing.`);
      return count;
    };
    if (shape.type === "line" && key === "length") {
      if (!(d.length > 0)) throw new Error("Draw a nonzero line before setting length.");
      const scale = value / d.length;
      next.b = {u: shape.a.u + (shape.b.u - shape.a.u) * scale, v: shape.a.v + (shape.b.v - shape.a.v) * scale};
    } else if (shape.type === "line" && key === "spacing") {
      next.count = spacingCount(d.length, LIMITS.line);
    } else if (shape.type === "grid" && ["width", "height"].includes(key)) {
      const axis = key === "width" ? "u" : "v";
      const range = key === "width" ? g.x_range_um : g.y_range_um;
      const sign = Math.sign(shape.b[axis] - shape.a[axis]);
      if (!sign) throw new Error("Draw a nonzero grid before setting size.");
      next.b[axis] = shape.a[axis] + sign * value / range;
    } else if (shape.type === "grid" && key === "spacingX") {
      next.nx = spacingCount(d.width, LIMITS.grid);
    } else if (shape.type === "grid" && key === "spacingY") {
      next.ny = spacingCount(d.height, LIMITS.grid);
    } else throw new Error("Unsupported dimension for this shape.");
    // Only absorb floating-point boundary noise, never silently shorten a requested size.
    if (![next.b.u, next.b.v].every(n => Number.isFinite(n) && n >= -1e-12 && n <= 1 + 1e-12))
      throw new Error("Requested size extends outside the scan image. Move the start point or reduce the size.");
    next.b.u = clamp(next.b.u); next.b.v = clamp(next.b.v);
    return next;
  }
  function imagePosition(g, x, y) {
    const a = g.angle_deg * Math.PI / 180, dx = x - g.x_center_um, dy = y - g.y_center_um;
    return { u: .5 + (dx * Math.cos(a) + dy * Math.sin(a)) / g.x_range_um,
      v: .5 - (-dx * Math.sin(a) + dy * Math.cos(a)) / g.y_range_um };
  }
  function validateRepeat(repeat, count) {
    if (!repeat || !["point", "plan"].includes(repeat.mode) || !Number.isInteger(repeat.count) || repeat.count < 1 || repeat.count > LIMITS.repeats)
      throw new Error("Repeat count must be 1-100; mode must be Point or Plan.");
    if (!Number.isInteger(count) || count < 0 || count > LIMITS.positions) throw new Error(`Limit: ${LIMITS.positions} planned positions.`);
    return {mode: repeat.mode, count: repeat.count};
  }
  function loadDefinition(data, scan) {
    if (data?.format !== "delaylim-plan" || data.version !== 1) throw new Error("Unsupported Plan file format.");
    if (!sameScanFrame(data.scan, scan)) throw new Error("Scan coordinates or scanner do not match. Plan was not changed.");
    if (!Array.isArray(data.shapes) || !data.shapes.length || data.shapes.length > LIMITS.shapes) throw new Error("Invalid Plan shapes.");
    const anchor = p => {
      if (!p || ![p.u, p.v].every(n => Number.isFinite(n) && n >= 0 && n <= 1)) throw new Error("Plan point is outside the image.");
      return {u: p.u, v: p.v};
    };
    const count = (n, max) => {
      if (!Number.isInteger(n) || n < 2 || n > max) throw new Error("Invalid Plan point count.");
      return n;
    };
    let total = 0;
    const shapes = data.shapes.map(s => {
      if (!s || !["point", "line", "grid"].includes(s.type)) throw new Error("Unsupported Plan shape.");
      const shape = {type: s.type, a: anchor(s.a)};
      if (s.type !== "point") shape.b = anchor(s.b);
      if (s.type === "line") {
        shape.count = count(s.count, LIMITS.line);
        if (shape.a.u === shape.b.u && shape.a.v === shape.b.v) throw new Error("Line has zero length.");
      }
      if (s.type === "grid") {
        shape.nx = count(s.nx, LIMITS.grid); shape.ny = count(s.ny, LIMITS.grid);
        if (shape.a.u === shape.b.u || shape.a.v === shape.b.v) throw new Error("Grid has zero area.");
      }
      total += pointCount(shape);
      if (total > LIMITS.positions) throw new Error(`Limit: ${LIMITS.positions} planned positions.`);
      return shape;
    });
    return {shapes, repeat: validateRepeat(data.repeat, total)};
  }
  const api = { LIMITS, clamp, scannerPosition, imagePosition, pointCount, pointAt, previewIndices, constrainedEndpoint, points, translate, dimensions, editDimension, sameScanFrame, validateRepeat, loadDefinition };
  if (typeof module !== "undefined") module.exports = api;
  else root.PlanGeometry = api;
})(globalThis);
