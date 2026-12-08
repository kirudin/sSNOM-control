import hashlib
import math
import re
from pathlib import Path


def _read_header(path: Path) -> bytes:
    byte_limit = 1_048_576
    header = bytearray()
    with path.open("rb") as stream:
        while line := stream.readline(byte_limit - len(header) + 1):
            # VistaScan appends the parameter-event log after the image descriptors.
            if line.lstrip().startswith(b";(at "):
                break
            header.extend(line)
            if len(header) > byte_limit:
                raise ValueError("VistaScan scan metadata is too large.")
    return bytes(header)


def _number(raw: str | None) -> float | None:
    try:
        value = float((raw or "").split(";", 1)[0].strip())
    except ValueError:
        return None
    return value if math.isfinite(value) else None


def _scan_geometry(fields: dict) -> dict | None:
    geometry = {key: _number(fields.get(field)) for key, field in (
        ("x_center_um", "xcenter"), ("y_center_um", "ycenter"),
        ("x_range_um", "xscanrange"), ("y_range_um", "yscanrange"),
        ("angle_deg", "angle"),
    )}
    if None in geometry.values() or geometry["x_range_um"] <= 0 or geometry["y_range_um"] <= 0:
        return None
    factors = {"nm": 0.001, "um": 1.0, "mm": 1000.0, "m": 1_000_000.0}
    for axis in ("x", "y"):
        unit = fields.get(f"{axis}physunit", "").split(";", 1)[0].strip().lower()
        factor = factors.get(unit.replace("\u00b5", "u").replace("\u03bc", "u"))
        if factor is None:
            return None
        geometry[f"{axis}_center_um"] *= factor
        geometry[f"{axis}_range_um"] *= factor
    return geometry if all(math.isfinite(value) for value in geometry.values()) else None


def read_saved_scan(save_dir: str, recent_filename: str) -> dict:
    if not recent_filename:
        raise ValueError("Save a scan in VistaScan first.")
    root = Path(save_dir).resolve()
    header = (root / Path(recent_filename).with_suffix(".txt").name).resolve()
    if header.parent != root or not header.is_file():
        raise FileNotFoundError(f"Latest VistaScan scan header not found: {header.name}")

    raw = _read_header(header)
    try:
        text = raw.decode("utf-8-sig")
    except UnicodeDecodeError:
        text = raw.decode("cp1252", errors="replace")

    fields = {}
    descriptors = []
    descriptor = None
    for line in text.splitlines():
        line = line.strip()
        if line == "FileDescBegin":
            descriptor = {}
        elif line == "FileDescEnd":
            if descriptor:
                descriptors.append(descriptor)
            descriptor = None
        elif not line.startswith(";") and ":" in line:
            key, value = line.split(":", 1)
            target = fields if descriptor is None else descriptor
            target[key.strip().lower()] = value.strip()

    width = _number(fields.get("xpixel")) or 0.0
    height = _number(fields.get("ypixel")) or 0.0
    if not (width.is_integer() and height.is_integer() and width > 0 and height > 0 and width * height <= 4_194_304):
        raise ValueError("Unsupported raster dimensions in VistaScan header.")
    width, height = int(width), int(height)
    channels = []
    for desc in descriptors:
        name = re.split(r"[\\/]", desc.get("filename", ""))[-1]
        if not name.lower().endswith(".int"):
            continue
        image = (root / name).resolve()
        if image.parent != root or not image.is_file() or image.stat().st_size != width * height * 4:
            continue
        caption = desc.get("caption") or name
        label = re.sub(r"\s*(fwd|bwd)$", lambda match: f" {match[1].upper()}", caption, flags=re.I)
        scale = _number(desc.get("scale"))
        offset = _number(desc.get("offset"))
        channels.append({
            "label": label, "unit": desc.get("physunit", ""),
            "scale": 1.0 if scale is None else scale,
            "offset": 0.0 if offset is None else offset,
            "path": image,
        })
    if not channels:
        raise ValueError(f"No matching .int channels for {header.name}.")
    return {
        "id": hashlib.sha256(str(header).encode("utf-8") + b"\0" + raw).hexdigest(),
        "filename": header.name, "width": width, "height": height,
        "scanner": fields.get("scanner", ""),
        "scanner_calibration": fields.get("scanner calibration", ""),
        "geometry": _scan_geometry(fields), "channels": channels,
    }


def read_channel(scan: dict, index: int) -> bytes:
    if not 0 <= index < len(scan["channels"]):
        raise ValueError("Unknown image channel.")
    size = scan["width"] * scan["height"] * 4
    with scan["channels"][index]["path"].open("rb") as stream:
        data = stream.read(size + 1)
    if len(data) != size:
        raise ValueError("Channel size changed. Refresh the latest scan.")
    return data
