/* Shared normalized-image geometry. This module has no device access. */
((root) => {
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
    if (shape.type === "point") return [shape.a];
    const out = [];
    if (shape.type === "line") {
      for (let i = 0; i < shape.count; i++) {
        const t = i / (shape.count - 1);
        out.push({ u: shape.a.u + t * (shape.b.u - shape.a.u), v: shape.a.v + t * (shape.b.v - shape.a.v) });
      }
    } else {
      // Serpentine order avoids returning across each completed grid row.
      for (let j = 0; j < shape.ny; j++) {
        for (let k = 0; k < shape.nx; k++) {
          const i = j % 2 ? shape.nx - 1 - k : k;
          out.push({ u: shape.a.u + i / (shape.nx - 1) * (shape.b.u - shape.a.u),
            v: shape.a.v + j / (shape.ny - 1) * (shape.b.v - shape.a.v) });
        }
      }
    }
    return out;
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
  function imagePosition(g, x, y) {
    const a = g.angle_deg * Math.PI / 180, dx = x - g.x_center_um, dy = y - g.y_center_um;
    return { u: .5 + (dx * Math.cos(a) + dy * Math.sin(a)) / g.x_range_um,
      v: .5 - (-dx * Math.sin(a) + dy * Math.cos(a)) / g.y_range_um };
  }
  const api = { clamp, scannerPosition, imagePosition, pointCount, constrainedEndpoint, points, translate, dimensions, sameScanFrame };
  if (typeof module !== "undefined") module.exports = api;
  else root.PlanGeometry = api;
})(globalThis);
