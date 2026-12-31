"""AWS Mapzen Terrarium 30m DEM tile sampler with local caching and hysteresis gain."""
import math
from pathlib import Path
from urllib.request import Request, urlopen

from PIL import Image

from backend.config import DATA

TILE_URL = "https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png"
TILE_CACHE = DATA / "dem-tiles"
DEM_ZOOM = 12  # ~30m/pixel at 22N-40N
ELEVATION_SOURCE = "AWS Terrarium DEM 30m（地形估算）"

_memory_tiles = {}


def _fetch_tile(z: int, x: int, y: int) -> Image.Image:
    key = (z, x, y)
    if key in _memory_tiles:
        return _memory_tiles[key]
    path = TILE_CACHE / str(z) / str(x) / f"{y}.png"
    if not path.is_file():
        path.parent.mkdir(parents=True, exist_ok=True)
        url = TILE_URL.format(z=z, x=x, y=y)
        req = Request(url, headers={"User-Agent": "WalkEarth/2.0 (DEM enrichment)"})
        with urlopen(req, timeout=20) as resp:
            data = resp.read()
        tmp = path.with_suffix(".tmp")
        tmp.write_bytes(data)
        tmp.replace(path)
    img = Image.open(path).convert("RGB")
    _memory_tiles[key] = img
    return img


def _decode_rgb(r: int, g: int, b: int) -> float:
    return (r * 256.0 + g + b / 256.0) - 32768.0


def sample_elevation(lng: float, lat: float, z: int = DEM_ZOOM) -> float:
    """Bilinearly interpolate elevation in meters from Terrarium DEM tiles."""
    n = 1 << z
    fx = (lng + 180.0) / 360.0 * n
    lat_rad = math.radians(max(-85.0511, min(85.0511, lat)))
    fy = (1.0 - math.asinh(math.tan(lat_rad)) / math.pi) / 2.0 * n
    tx, ty = int(math.floor(fx)), int(math.floor(fy))
    px = (fx - tx) * 256.0
    py = (fy - ty) * 256.0

    x0 = max(0, min(255, int(math.floor(px))))
    y0 = max(0, min(255, int(math.floor(py))))
    x1 = min(255, x0 + 1)
    y1 = min(255, y0 + 1)
    dx = px - x0
    dy = py - y0

    img = _fetch_tile(z, tx, ty)
    e00 = _decode_rgb(*img.getpixel((x0, y0)))
    e10 = _decode_rgb(*img.getpixel((x1, y0)))
    e01 = _decode_rgb(*img.getpixel((x0, y1)))
    e11 = _decode_rgb(*img.getpixel((x1, y1)))

    top = e00 * (1.0 - dx) + e10 * dx
    bot = e01 * (1.0 - dx) + e11 * dx
    return top * (1.0 - dy) + bot * dy


def haversine_m(a, b) -> float:
    r = 6371000.0
    rad = math.pi / 180.0
    dlat = (b[1] - a[1]) * rad
    dlng = (b[0] - a[0]) * rad
    s = math.sin(dlat / 2) ** 2 + math.cos(a[1] * rad) * math.cos(b[1] * rad) * math.sin(dlng / 2) ** 2
    return 2 * r * math.atan2(math.sqrt(s), math.sqrt(1 - s))


def _smooth_segment_elevations(elevs: list[float], window: int = 5) -> list[float]:
    n = len(elevs)
    if n < 3:
        return elevs
    half = window // 2
    out = []
    for i in range(n):
        lo = max(0, i - half)
        hi = min(n, i + half + 1)
        out.append(sum(elevs[lo:hi]) / (hi - lo))
    return out


def compute_gain_hysteresis(segments: list[list[list[float]]], threshold: float = 3.0) -> int:
    """Compute cumulative positive elevation gain using 3m hysteresis to suppress DEM ripple."""
    total_gain = 0.0
    for seg in segments:
        if len(seg) < 2:
            continue
        ref = seg[0][2]
        for pt in seg[1:]:
            ele = pt[2]
            if ele - ref >= threshold:
                total_gain += ele - ref
                ref = ele
            elif ref - ele >= threshold:
                ref = ele
    return int(round(total_gain))


def estimate_duration_hours(distance_km: float, gain_m: int) -> float:
    """Naismith/Tobler-inspired walking duration estimate in hours."""
    raw = (distance_km / 4.2) + (gain_m / 600.0)
    return round(max(0.3, raw), 1)


def enrich_segments_with_dem(segments: list[list[list[float]]], z: int = DEM_ZOOM):
    """Attach smooth 30m DEM elevation (meters) to every [lng, lat] point across segments.

    Returns (enriched_segments, metrics_dict).
    """
    enriched = []
    total_dist_m = 0.0
    min_ele = float("inf")
    max_ele = float("-inf")

    for seg in segments:
        raw_eles = [sample_elevation(p[0], p[1], z=z) for p in seg]
        smooth_eles = _smooth_segment_elevations(raw_eles, window=5)
        out_seg = []
        for idx, (pt, ele) in enumerate(zip(seg, smooth_eles)):
            e_round = round(ele, 1)
            out_seg.append([round(pt[0], 6), round(pt[1], 6), e_round])
            min_ele = min(min_ele, e_round)
            max_ele = max(max_ele, e_round)
            if idx > 0:
                total_dist_m += haversine_m(out_seg[idx - 1], out_seg[idx])
        if len(out_seg) >= 2:
            enriched.append(out_seg)

    dist_km = round(total_dist_m / 1000.0, 2)
    gain_m = compute_gain_hysteresis(enriched, threshold=3.0)
    duration_h = estimate_duration_hours(dist_km, gain_m)
    return enriched, {
        "distance_km": round(dist_km, 1),
        "gain": gain_m,
        "duration": duration_h,
        "elevationRange": [round(min_ele, 1), round(max_ele, 1)] if min_ele <= max_ele else None,
        "elevationSource": ELEVATION_SOURCE,
    }
