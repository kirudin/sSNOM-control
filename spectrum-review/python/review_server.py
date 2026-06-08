import json
import math
import os
import re
import struct
from datetime import datetime
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, urlparse


HOST = "127.0.0.1"
PORT = int(os.environ.get("SPECTRUM_REVIEW_PORT", "8775"))
APP_ROOT = Path(__file__).resolve().parents[1]
WEB_ROOT = APP_ROOT / "webui"
DATA_ROOT = Path(os.environ.get("SPECTRUM_REVIEW_ROOT", os.getcwd())).expanduser()
CURRENT_DATA_ROOT = {"path": DATA_ROOT}
MVI_METADATA_CACHE = {}


def current_data_root() -> Path:
    return CURRENT_DATA_ROOT["path"].expanduser()


def spectrum_id_from_name(filename: str) -> str:
    match = re.search(r"(?:^|[_-])spectrum[_-]?(\d+)", str(filename), flags=re.IGNORECASE)
    return match.group(1) if match else Path(str(filename)).stem


def image_channel_from_name(base: str, path: Path) -> str:
    name = path.name
    suffix = name[len(base):] if name.startswith(base) else path.name
    suffix = suffix.replace(".int.cache.bmp", "").replace(".cache.bmp", "")
    suffix = suffix[:-4] if suffix.lower().endswith(".int") else suffix
    return suffix.strip(" _-") or "Image"


def display_image_channel(channel: str) -> str:
    if channel == "GenLockin RFwd":
        return "GenLockin R"
    label = re.sub(r"(Fwd|Bwd)$", r" \1", channel).strip()
    return label.replace("Fwd", "FWD").replace("Bwd", "BWD") or "Image"


def parse_float_value(value: str, default: float = 0.0) -> float:
    text = str(value or "").split(";", 1)[0].strip()
    if not text:
        return default
    try:
        return float(text.split()[0])
    except ValueError:
        return default


def parse_optional_float(value) -> float | None:
    if value is None:
        return None
    text = str(value or "").split(";", 1)[0].strip()
    if not text:
        return None
    try:
        number = float(text.split()[0])
    except ValueError:
        return None
    return number if math.isfinite(number) else None


def normalized_key(value: str) -> str:
    return re.sub(r"[^a-z0-9]+", "", str(value or "").lower())


def metadata_lookup(metadata: dict, *keys: str):
    by_key = {normalized_key(key): value for key, value in (metadata or {}).items()}
    for key in keys:
        value = by_key.get(normalized_key(key))
        if value is not None:
            return value
    return None


def mvi_scan_geometry(root: Path, base: str) -> dict:
    fields = mvi_metadata(root, base).get("fields", {})
    x_pixels = parse_optional_float(metadata_lookup(fields, "xPixel", "X pixel", "XPixel"))
    y_pixels = parse_optional_float(metadata_lookup(fields, "yPixel", "Y pixel", "YPixel"))
    return {
        "x_pixels": int(x_pixels) if x_pixels else None,
        "y_pixels": int(y_pixels) if y_pixels else None,
        "x_range_um": parse_optional_float(metadata_lookup(fields, "XScanRange", "X Scan Range")),
        "y_range_um": parse_optional_float(metadata_lookup(fields, "YScanRange", "Y Scan Range")),
        "x_center_um": parse_optional_float(metadata_lookup(fields, "xCenter", "X center")),
        "y_center_um": parse_optional_float(metadata_lookup(fields, "yCenter", "Y center")),
        "angle_deg": parse_optional_float(metadata_lookup(fields, "Angle", "Scan angle")) or 0.0,
    }


def scanner_raw_to_um(value: float | None) -> float | None:
    if value is None:
        return None
    # VistaScan.GetScannerPosition() reports SI-scale coordinates on our setup.
    # Values already written as um are kept as-is; tiny raw values are converted.
    if abs(value) < 0.01:
        return value * 1_000_000.0
    return value


def marker_from_spectrum_metadata(metadata: dict, root: Path, base: str) -> dict:
    geometry = mvi_scan_geometry(root, base)
    width = geometry.get("x_pixels")
    height = geometry.get("y_pixels")
    marker = {
        "source": "missing",
        "visible": False,
    }

    pixel_x = parse_optional_float(metadata_lookup(
        metadata,
        "MVI Pixel X",
        "MVI pixel x",
        "Pixel X",
        "Pixel index X",
    ))
    pixel_y = parse_optional_float(metadata_lookup(
        metadata,
        "MVI Pixel Y",
        "MVI pixel y",
        "Pixel Y",
        "Row index",
    ))

    scanner_x_um = parse_optional_float(metadata_lookup(
        metadata,
        "MVI Scanner X (um)",
        "MVI Scanner X um",
        "Scanner X (um)",
        "Scanner X um",
    ))
    scanner_y_um = parse_optional_float(metadata_lookup(
        metadata,
        "MVI Scanner Y (um)",
        "MVI Scanner Y um",
        "Scanner Y (um)",
        "Scanner Y um",
    ))
    if scanner_x_um is None:
        scanner_x_um = scanner_raw_to_um(parse_optional_float(metadata_lookup(
            metadata,
            "MVI Scanner X raw",
            "Scanner X raw",
        )))
    if scanner_y_um is None:
        scanner_y_um = scanner_raw_to_um(parse_optional_float(metadata_lookup(
            metadata,
            "MVI Scanner Y raw",
            "Scanner Y raw",
        )))

    if pixel_x is None and scanner_x_um is not None:
        x_center = geometry.get("x_center_um")
        x_range = geometry.get("x_range_um")
        y_center = geometry.get("y_center_um")
        y_range = geometry.get("y_range_um")
        if None not in (x_center, x_range, y_center, y_range, scanner_y_um) and x_range and y_range and width and height:
            dx = scanner_x_um - x_center
            dy = scanner_y_um - y_center
            angle = math.radians(float(geometry.get("angle_deg") or 0.0))
            cos_a = math.cos(angle)
            sin_a = math.sin(angle)
            # Inverse rotate scanner coordinates into the image scan axes.
            scan_x = dx * cos_a + dy * sin_a
            scan_y = -dx * sin_a + dy * cos_a
            pixel_x = ((scan_x / x_range) + 0.5) * max(width - 1, 1)
            pixel_y = (0.5 - (scan_y / y_range)) * max(height - 1, 1)

    if pixel_x is not None and pixel_y is not None and width and height:
        left_pct = ((pixel_x + 0.5) / width) * 100.0
        top_pct = ((pixel_y + 0.5) / height) * 100.0
        marker.update({
            "source": "pixel" if scanner_x_um is None else "scanner",
            "visible": 0.0 <= left_pct <= 100.0 and 0.0 <= top_pct <= 100.0,
            "left_pct": left_pct,
            "top_pct": top_pct,
            "pixel_x": pixel_x,
            "pixel_y": pixel_y,
            "scanner_x_um": scanner_x_um,
            "scanner_y_um": scanner_y_um,
        })
    elif scanner_x_um is not None or scanner_y_um is not None:
        marker.update({
            "source": "scanner-unmapped",
            "scanner_x_um": scanner_x_um,
            "scanner_y_um": scanner_y_um,
        })
    return marker


def mvi_metadata(root: Path, base: str) -> dict:
    safe_base = Path(str(base)).name
    metadata_path = root / f"{safe_base}.txt"
    if not metadata_path.exists():
        return {"fields": {}, "files": {}}
    stat = metadata_path.stat()
    cache_key = str(metadata_path.resolve())
    cached = MVI_METADATA_CACHE.get(cache_key)
    if cached and cached.get("mtime") == stat.st_mtime and cached.get("size") == stat.st_size:
        return cached["metadata"]

    fields = {}
    files = {}
    current_file = None
    in_file_desc = False
    for line in metadata_path.read_text(encoding="utf-8", errors="replace").splitlines():
        stripped = line.strip()
        if not stripped:
            continue
        if stripped == "FileDescBegin":
            in_file_desc = True
            current_file = {}
            continue
        if stripped == "FileDescEnd":
            if current_file and current_file.get("FileName"):
                files[current_file["FileName"]] = current_file
            in_file_desc = False
            current_file = None
            continue
        if ":" not in stripped:
            continue
        key, value = [part.strip() for part in stripped.split(":", 1)]
        if in_file_desc and current_file is not None:
            current_file[key] = value
        else:
            fields[key] = value

    metadata = {"fields": fields, "files": files}
    MVI_METADATA_CACHE[cache_key] = {
        "mtime": stat.st_mtime,
        "size": stat.st_size,
        "metadata": metadata,
    }
    return metadata


def image_descriptor(root: Path, base: str, filename: str) -> dict:
    descriptor = mvi_metadata(root, base).get("files", {}).get(Path(str(filename)).name, {})
    scale = parse_float_value(descriptor.get("Scale"), 1.0)
    offset = parse_float_value(descriptor.get("Offset"), 0.0)
    return {
        "caption": descriptor.get("Caption", ""),
        "scale": scale,
        "offset": offset,
        "unit": descriptor.get("PhysUnit", ""),
    }


def image_files_for_base(root: Path, base: str) -> list[dict]:
    safe_base = Path(str(base)).name
    if not safe_base:
        return []
    images_by_channel = {}
    for path in sorted(root.glob(f"{safe_base}*.int")):
        channel = image_channel_from_name(safe_base, path)
        descriptor = image_descriptor(root, safe_base, path.name)
        images_by_channel[channel] = {
            "channel": channel,
            "label": display_image_channel(channel),
            "file": path.name,
            "path": str(path),
            "source": "int",
            "hasRaw": True,
            "scale": descriptor["scale"],
            "offset": descriptor["offset"],
            "unit": descriptor["unit"],
            "caption": descriptor["caption"],
            "url": f"/review/image?base={safe_base}&channel={channel}",
            "data_url": f"/review/image_data?base={safe_base}&channel={channel}",
        }
    for path in sorted(root.glob(f"{safe_base}*.int.cache.bmp")):
        channel = image_channel_from_name(safe_base, path)
        if channel in images_by_channel:
            images_by_channel[channel]["cache_file"] = path.name
            images_by_channel[channel]["cache_path"] = str(path)
            continue
        images_by_channel[channel] = {
                "channel": channel,
                "label": display_image_channel(channel),
                "file": path.name,
                "path": str(path),
                "source": "cache",
                "hasRaw": False,
                "url": f"/review/image?base={safe_base}&channel={channel}",
                "data_url": f"/review/image_data?base={safe_base}&channel={channel}",
            }
    images = list(images_by_channel.values())
    def sort_key(image: dict) -> tuple[int, str]:
        label = str(image.get("label", "")).lower()
        if label.startswith("topography"):
            return (0, label)
        if "topography" in label:
            return (1, label)
        if "genlockin r" in label:
            return (2, label)
        if "amplitude" in label:
            return (3, label)
        if "phase" in label:
            return (4, label)
        return (5, label)
    images.sort(key=sort_key)
    return images


def resolve_image_resource(root: Path, base: str, channel: str) -> dict:
    for image in image_files_for_base(root, base):
        if image["channel"] == channel:
            path = Path(image["path"]).resolve()
            resolved_root = root.resolve()
            if path == resolved_root or resolved_root in path.parents:
                return {**image, "resolved_path": path}
    raise FileNotFoundError(f"MVI image cache not found for {Path(str(base)).name} / {channel}")


def scan_dimensions(root: Path, base: str, value_count: int) -> tuple[int, int]:
    metadata_path = root / f"{Path(str(base)).name}.txt"
    x_pixel = None
    y_pixel = None
    if metadata_path.exists():
        for line in metadata_path.read_text(encoding="utf-8", errors="replace").splitlines():
            if line.startswith("xPixel"):
                x_pixel = int(float(line.split(":", 1)[1].strip().split()[0]))
            elif line.startswith("yPixel"):
                y_pixel = int(float(line.split(":", 1)[1].strip().split()[0]))
            if x_pixel and y_pixel:
                break
    if x_pixel and y_pixel and x_pixel * y_pixel == value_count:
        return x_pixel, y_pixel
    side = int(math.sqrt(value_count))
    for width in range(side, 0, -1):
        if value_count % width == 0:
            height = value_count // width
            return max(width, height), min(width, height)
    return value_count, 1


def grayscale_bmp(width: int, height: int, pixels: list[int]) -> bytes:
    row_stride = ((width * 3 + 3) // 4) * 4
    pixel_data_size = row_stride * height
    file_size = 54 + pixel_data_size
    header = bytearray()
    header.extend(b"BM")
    header.extend(struct.pack("<IHHI", file_size, 0, 0, 54))
    header.extend(struct.pack("<IiiHHIIiiII", 40, width, height, 1, 24, 0, pixel_data_size, 2835, 2835, 0, 0))
    rows = bytearray()
    padding = b"\x00" * (row_stride - width * 3)
    for y in range(height - 1, -1, -1):
        row = pixels[y * width:(y + 1) * width]
        for value in row:
            rows.extend(bytes((value, value, value)))
        rows.extend(padding)
    return bytes(header + rows)


def percentile(values: list[float], fraction: float) -> float:
    if not values:
        return 0.0
    ordered = sorted(values)
    index = max(0, min(len(ordered) - 1, int(round((len(ordered) - 1) * fraction))))
    return ordered[index]


def values_to_grayscale_bmp(width: int, height: int, values: list[float], *, auto_contrast: bool = False) -> bytes:
    finite = [value for value in values if math.isfinite(value)]
    if not finite:
        finite = [0.0]
    if auto_contrast and len(finite) > 12:
        lo = percentile(finite, 0.01)
        hi = percentile(finite, 0.99)
    else:
        lo = min(finite)
        hi = max(finite)
    span = hi - lo if hi > lo else 1.0
    pixels = []
    for value in values:
        if not math.isfinite(value):
            value = lo
        pixels.append(max(0, min(255, int(round(((value - lo) / span) * 255)))))
    return grayscale_bmp(width, height, pixels)


def read_int_values(path: Path, root: Path, base: str) -> tuple[int, int, list[float], dict]:
    raw = path.read_bytes()
    value_count = len(raw) // 4
    raw_values = list(struct.unpack(f"<{value_count}i", raw[:value_count * 4]))
    descriptor = image_descriptor(root, base, path.name)
    scale = descriptor.get("scale", 1.0)
    offset = descriptor.get("offset", 0.0)
    values = [(value * scale) + offset for value in raw_values]
    finite_raw = [value for value in raw_values if math.isfinite(value)]
    descriptor["raw_min"] = min(finite_raw) if finite_raw else 0
    descriptor["raw_max"] = max(finite_raw) if finite_raw else 0
    width, height = scan_dimensions(root, base, value_count)
    return width, height, values, descriptor


def read_bmp_luminance(path: Path) -> tuple[int, int, list[float]]:
    raw = path.read_bytes()
    if raw[:2] != b"BM" or len(raw) < 54:
        raise ValueError(f"Unsupported image file: {path.name}")
    pixel_offset = struct.unpack_from("<I", raw, 10)[0]
    width = struct.unpack_from("<i", raw, 18)[0]
    signed_height = struct.unpack_from("<i", raw, 22)[0]
    bit_depth = struct.unpack_from("<H", raw, 28)[0]
    compression = struct.unpack_from("<I", raw, 30)[0]
    if compression != 0 or bit_depth not in (24, 32):
        raise ValueError(f"Only uncompressed 24/32-bit BMP previews can be processed: {path.name}")
    height = abs(signed_height)
    channels = bit_depth // 8
    row_stride = ((width * channels + 3) // 4) * 4
    values = [0.0] * (width * height)
    top_down = signed_height < 0
    for display_y in range(height):
        source_y = display_y if top_down else height - 1 - display_y
        row_offset = pixel_offset + source_y * row_stride
        for x in range(width):
            offset = row_offset + x * channels
            if offset + 2 >= len(raw):
                continue
            blue = raw[offset]
            green = raw[offset + 1]
            red = raw[offset + 2]
            values[display_y * width + x] = 0.2126 * red + 0.7152 * green + 0.0722 * blue
    return width, height, values


def line_first_flatten(width: int, height: int, values: list[float]) -> list[float]:
    finite = [value for value in values if math.isfinite(value)]
    global_mean = sum(finite) / len(finite) if finite else 0.0
    flattened = values[:]
    if width < 2:
        return flattened
    x_mean = (width - 1) / 2
    x_var = sum((x - x_mean) ** 2 for x in range(width)) or 1.0
    for y in range(height):
        start = y * width
        row = values[start:start + width]
        finite_row = [(x, value) for x, value in enumerate(row) if math.isfinite(value)]
        if len(finite_row) < 2:
            continue
        row_mean = sum(value for _x, value in finite_row) / len(finite_row)
        slope = sum((x - x_mean) * (value - row_mean) for x, value in finite_row) / x_var
        intercept = row_mean - slope * x_mean
        for x, value in enumerate(row):
            if math.isfinite(value):
                flattened[start + x] = value - (slope * x + intercept) + global_mean
    return flattened


def is_relative_height_image(resource: dict, descriptor: dict) -> bool:
    text = " ".join([
        str(resource.get("label", "")),
        str(resource.get("channel", "")),
        str(descriptor.get("caption", "")),
    ]).lower()
    unit = str(descriptor.get("unit", "")).strip().lower()
    height_terms = ("topography", "height", "afmhead-z", "scanner-z", "scansensor-z")
    return unit in {"nm", "um", "µm"} and any(term in text for term in height_terms)


def zero_reference_values(values: list[float]) -> tuple[list[float], float]:
    finite = [value for value in values if math.isfinite(value)]
    if not finite:
        return values, 0.0
    baseline = min(finite)
    return [
        value - baseline if math.isfinite(value) else value
        for value in values
    ], baseline


def processed_image_to_bmp(resource: dict, root: Path, base: str, flatten: str, contrast: str) -> bytes:
    image_path = resource["resolved_path"]
    use_cache_preview = flatten == "cache" and contrast != "auto"
    if resource.get("source") == "cache" and use_cache_preview:
        return image_path.read_bytes()

    int_path = image_path
    if resource.get("source") == "cache":
        int_path = Path(str(image_path).replace(".int.cache.bmp", ".int").replace(".cache.bmp", ".int"))

    if int_path.exists() and int_path.suffix.lower() == ".int":
        width, height, values, _descriptor = read_int_values(int_path, root, base)
    else:
        width, height, values = read_bmp_luminance(image_path)

    if flatten == "line1":
        values = line_first_flatten(width, height, values)
    if int_path.exists() and int_path.suffix.lower() == ".int":
        descriptor = image_descriptor(root, base, int_path.name)
        if is_relative_height_image(resource, descriptor):
            values, _baseline = zero_reference_values(values)
    return values_to_grayscale_bmp(width, height, values, auto_contrast=(contrast == "auto"))


def processed_image_payload(resource: dict, root: Path, base: str, flatten: str, contrast: str) -> dict:
    image_path = resource["resolved_path"]
    data_source = "int"
    if resource.get("source") == "int":
        width, height, values, descriptor = read_int_values(image_path, root, base)
    else:
        int_path = Path(str(image_path).replace(".int.cache.bmp", ".int").replace(".cache.bmp", ".int"))
        if int_path.exists():
            width, height, values, descriptor = read_int_values(int_path, root, base)
        else:
            width, height, values = read_bmp_luminance(image_path)
            descriptor = {"scale": 1.0, "offset": 0.0, "unit": "", "caption": "", "raw_min": 0, "raw_max": 255}
            data_source = "cache-bmp-fallback"

    if flatten == "line1":
        values = line_first_flatten(width, height, values)
    relative_baseline = None
    if is_relative_height_image(resource, descriptor):
        values, relative_baseline = zero_reference_values(values)

    finite = [value for value in values if math.isfinite(value)]
    if not finite:
        finite = [0.0]
    if contrast == "auto" and len(finite) > 12:
        lo = percentile(finite, 0.01)
        hi = percentile(finite, 0.99)
    else:
        lo = min(finite)
        hi = max(finite)
    span = hi - lo if hi > lo else 1.0
    pixels = []
    for value in values:
        if not math.isfinite(value):
            value = lo
        pixels.append(max(0, min(255, int(round(((value - lo) / span) * 255)))))
    return {
        "width": width,
        "height": height,
        "pixels": pixels,
        "source": data_source,
        "channel": resource.get("channel", ""),
        "label": resource.get("label", ""),
        "flatten": flatten,
        "contrast": contrast,
        "unit": descriptor.get("unit", ""),
        "scale": descriptor.get("scale", 1.0),
        "offset": descriptor.get("offset", 0.0),
        "caption": descriptor.get("caption", ""),
        "relative": {
            "enabled": relative_baseline is not None,
            "mode": "min-zero" if relative_baseline is not None else "raw",
            "baseline": relative_baseline,
        },
        "range": {
            "min": min(finite),
            "max": max(finite),
            "display_min": lo,
            "display_max": hi,
            "raw_min": descriptor.get("raw_min", 0),
            "raw_max": descriptor.get("raw_max", 0),
        },
    }


def int_file_to_bmp(path: Path, root: Path, base: str) -> bytes:
    width, height, values, _descriptor = read_int_values(path, root, base)
    return values_to_grayscale_bmp(width, height, values)


def parse_spectrum_header(path: Path) -> dict:
    metadata = {}
    header = []
    for line in path.read_text(encoding="utf-8", errors="replace").splitlines():
        if line.startswith(";"):
            body = line[1:]
            if ":" in body:
                key, value = body.split(":", 1)
                metadata[key.strip()] = value.strip()
            continue
        if line.startswith("#"):
            header = [part.strip() for part in line[1:].split("\t")]
            break
    channels = [name for name in header[2:] if name and not name.startswith("Valid:")] if header else []
    return {"metadata": metadata, "channels": channels}


def scan_spectrum_files(root: Path) -> list[dict]:
    if not root.exists():
        return []
    items = []
    for path in sorted(root.rglob("*_delaylim_spectrum*.txt"), reverse=True):
        parsed = parse_spectrum_header(path)
        metadata = parsed["metadata"]
        base = path.name.split("_delaylim_spectrum", 1)[0]
        try:
            row_count = int(float(metadata.get("Actual data points", "0")))
        except ValueError:
            row_count = 0
        items.append({
            "spectrum_id": spectrum_id_from_name(path.name),
            "spectrum_file": path.name,
            "spectrum_path": str(path),
            "base": base,
            "mvi_file": metadata.get("VistaScanFile", ""),
            "created_at": metadata.get("CreatedAt", ""),
            "channels": parsed["channels"],
            "row_count": row_count,
            "requested_points": metadata.get("Requested curve points"),
            "actual_points": row_count,
            "direction": metadata.get("Direction", ""),
            "settings": {},
            "marker": marker_from_spectrum_metadata(metadata, root, base),
        })
    return items


def make_review_payload(root: Path) -> dict:
    items = scan_spectrum_files(root)
    items.sort(key=lambda entry: str(entry.get("created_at", "")), reverse=True)
    return {
        "root": str(root),
        "connected": True,
        "sessions": group_sessions(items, root),
        "items": items,
    }


def select_folder_dialog(initial_dir: Path) -> Path | None:
    import tkinter as tk
    from tkinter import filedialog

    root = tk.Tk()
    root.withdraw()
    root.attributes("-topmost", True)
    try:
        selected = filedialog.askdirectory(
            title="Select VistaScan / DelayLim data folder",
            initialdir=str(initial_dir if initial_dir.exists() else Path.home()),
        )
    finally:
        root.destroy()
    if not selected:
        return None
    return Path(selected).expanduser()


def group_sessions(items: list[dict], root: Path | None = None) -> list[dict]:
    sessions_by_base = {}
    for item in items:
        base = str(item.get("base") or Path(str(item.get("spectrum_file", ""))).stem)
        session = sessions_by_base.setdefault(base, {
            "id": base,
            "base": base,
            "date": str(item.get("created_at", ""))[:10],
            "mvi_file": item.get("mvi_file", ""),
            "spectra": [],
        })
        session["spectra"].append(item)
        if not session.get("mvi_file") and item.get("mvi_file"):
            session["mvi_file"] = item.get("mvi_file")
    sessions = list(sessions_by_base.values())
    if root is not None:
        for session in sessions:
            session["images"] = image_files_for_base(root, str(session.get("base", "")))
    sessions.sort(key=lambda session: str(session.get("date", "")), reverse=True)
    return sessions


def resolve_spectrum_file(file_value: str, root: Path) -> Path:
    if not file_value:
        raise ValueError("file query is required.")
    candidate = Path(file_value)
    if not candidate.is_absolute():
        candidate = root / file_value
    resolved = candidate.resolve()
    resolved_root = root.resolve()
    if resolved != resolved_root and resolved_root not in resolved.parents:
        raise ValueError("Requested file is outside the review root.")
    if not resolved.exists() or not resolved.is_file():
        raise FileNotFoundError(f"Spectrum file not found: {resolved.name}")
    return resolved


def load_spectrum(file_value: str, root: Path) -> dict:
    path = resolve_spectrum_file(file_value, root)
    metadata = {}
    header = []
    data_lines = []
    for line in path.read_text(encoding="utf-8", errors="replace").splitlines():
        if line.startswith(";"):
            body = line[1:]
            if ":" in body:
                key, value = body.split(":", 1)
                metadata[key.strip()] = value.strip()
            continue
        if line.startswith("#"):
            header = [part.strip() for part in line[1:].split("\t")]
            continue
        if line.strip():
            data_lines.append(line)

    if len(header) < 3:
        raise ValueError("Spectrum file header is missing or invalid.")

    channel_indices = []
    for index in range(2, len(header)):
        name = header[index]
        if name and not name.startswith("Valid:"):
            valid_name = f"Valid:{name}"
            valid_index = header.index(valid_name) if valid_name in header else None
            channel_indices.append((name, index, valid_index))

    rows = []
    for line in data_lines:
        parts = line.split("\t")
        if len(parts) < 2:
            continue
        try:
            delay_ps = float(parts[0])
            position_um = float(parts[1])
        except ValueError:
            continue
        values = {}
        valid = {}
        for name, value_index, valid_index in channel_indices:
            value = None
            ok = False
            if value_index < len(parts):
                try:
                    value = float(parts[value_index])
                    ok = math.isfinite(value)
                except ValueError:
                    value = None
            if valid_index is not None and valid_index < len(parts):
                ok = parts[valid_index].strip() == "1"
            values[name] = value
            valid[name] = 1 if ok else 0
        rows.append({
            "delay_ps": delay_ps,
            "position_um": position_um,
            "values": values,
            "valid": valid,
        })

    return {
        "file": path.name,
        "path": str(path),
        "spectrum_id": spectrum_id_from_name(path.name),
        "metadata": metadata,
        "channels": [name for name, _value_index, _valid_index in channel_indices],
        "marker": marker_from_spectrum_metadata(metadata, root, path.name.split("_delaylim_spectrum", 1)[0]),
        "rows": rows,
    }


def json_response(handler: SimpleHTTPRequestHandler, code: int, payload: dict) -> None:
    data = json.dumps(payload).encode("utf-8")
    handler.send_response(code)
    handler.send_header("Content-Type", "application/json; charset=utf-8")
    handler.send_header("Content-Length", str(len(data)))
    handler.send_header("Access-Control-Allow-Origin", "*")
    handler.send_header("Access-Control-Allow-Headers", "Content-Type")
    handler.send_header("Access-Control-Allow-Methods", "GET, OPTIONS")
    handler.end_headers()
    handler.wfile.write(data)


def binary_response(handler: SimpleHTTPRequestHandler, code: int, data: bytes, content_type: str) -> None:
    handler.send_response(code)
    handler.send_header("Content-Type", content_type)
    handler.send_header("Content-Length", str(len(data)))
    handler.send_header("Access-Control-Allow-Origin", "*")
    handler.end_headers()
    handler.wfile.write(data)


class ReviewHandler(SimpleHTTPRequestHandler):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=str(WEB_ROOT), **kwargs)

    def do_OPTIONS(self):
        json_response(self, 200, {"ok": True})

    def do_GET(self):
        parsed = urlparse(self.path)
        path = parsed.path
        query = parse_qs(parsed.query)
        try:
            if path == "/health":
                json_response(self, 200, {
                    "ok": True,
                    "service": "spectrum-review",
                    "root": str(current_data_root()),
                    "time": datetime.now().isoformat(timespec="seconds"),
                })
                return
            if path == "/review/select_folder":
                selected = select_folder_dialog(current_data_root())
                if selected is not None:
                    CURRENT_DATA_ROOT["path"] = selected
                json_response(self, 200, {
                    "ok": True,
                    "selected": selected is not None,
                    "review": make_review_payload(current_data_root()),
                })
                return
            if path == "/review/datasets":
                json_response(self, 200, {
                    "ok": True,
                    "review": make_review_payload(current_data_root()),
                })
                return
            if path == "/review/spectrum":
                file_value = query.get("file", [""])[0]
                json_response(self, 200, {
                    "ok": True,
                    "spectrum_data": load_spectrum(file_value, current_data_root()),
                })
                return
            if path == "/review/image":
                base = query.get("base", [""])[0]
                channel = query.get("channel", [""])[0]
                flatten = query.get("flatten", ["cache"])[0]
                contrast = query.get("contrast", ["raw"])[0]
                resource = resolve_image_resource(current_data_root(), base, channel)
                data = processed_image_to_bmp(resource, current_data_root(), base, flatten, contrast)
                binary_response(self, 200, data, "image/bmp")
                return
            if path == "/review/image_data":
                base = query.get("base", [""])[0]
                channel = query.get("channel", [""])[0]
                flatten = query.get("flatten", ["cache"])[0]
                contrast = query.get("contrast", ["raw"])[0]
                resource = resolve_image_resource(current_data_root(), base, channel)
                json_response(self, 200, {
                    "ok": True,
                    "image_data": processed_image_payload(resource, current_data_root(), base, flatten, contrast),
                })
                return
            return super().do_GET()
        except Exception as exc:
            json_response(self, 400, {"ok": False, "error": str(exc)})


def main() -> None:
    WEB_ROOT.mkdir(parents=True, exist_ok=True)
    server = ThreadingHTTPServer((HOST, PORT), ReviewHandler)
    print(f"Spectrum review running at http://{HOST}:{PORT}/review.html")
    print(f"Data root: {current_data_root()}")
    server.serve_forever()


if __name__ == "__main__":
    main()
