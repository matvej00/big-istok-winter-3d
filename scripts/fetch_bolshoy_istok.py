#!/usr/bin/env python3
"""
Fetches real OpenStreetMap geodata for Bolshoy Istok (Sverdlovsk Oblast, relation/16734229)
and real terrain elevation from AWS Mapzen Terrarium DEM (zoom 13), cross-checked against
Open-Meteo Elevation API.

Bakes compact static files into public/data/world/:
  - manifest.json
  - heightmap.bin (Uint16Array little-endian)
  - lod_horizon.json (coarse silhouettes for all buildings + major roads + river)
  - chunks/c_{cx}_{cz}.json (250m x 250m chunks)
"""

import json
import math
import os
import struct
import urllib.parse
import urllib.request
import zlib
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
RAW_DIR = ROOT / "data" / "raw"
OUT_DIR = ROOT / "public" / "data" / "world"
CHUNKS_DIR = OUT_DIR / "chunks"

RAW_DIR.mkdir(parents=True, exist_ok=True)
CHUNKS_DIR.mkdir(parents=True, exist_ok=True)

HEADERS = {"User-Agent": "BigIstokWinter3D/1.0 (https://github.com/matvej00/big-istok-winter-3d)"}

# Main Square origin: ul. Lenina 119 / 119A & Memorial
LAT0 = 56.71405
LON0 = 60.77613
COS_LAT0 = math.cos(math.radians(LAT0))
M_PER_DEG_LAT = 111320.0
M_PER_DEG_LON = 111320.0 * COS_LAT0

CHUNK_SIZE = 250.0

# World heightmap bounds (meters relative to origin)
HM_MIN_X = -3600.0
HM_MAX_X = 2400.0
HM_MIN_Z = -2800.0
HM_MAX_Z = 1200.0
HM_W = 256
HM_H = 192


def project(lat: float, lon: float) -> tuple[float, float]:
    """+X = East, -Z = North, +Z = South."""
    x = (lon - LON0) * M_PER_DEG_LON
    z = -(lat - LAT0) * M_PER_DEG_LAT
    return x, z


def unproject(x: float, z: float) -> tuple[float, float]:
    lat = LAT0 - z / M_PER_DEG_LAT
    lon = LON0 + x / M_PER_DEG_LON
    return lat, lon


def r1(v: float) -> float:
    return round(v, 1)


def decode_png_rgb(data: bytes) -> tuple[int, int, bytearray]:
    """Pure Python stdlib PNG decoder returning (width, height, RGB bytearray)."""
    assert data[:8] == b"\x89PNG\r\n\x1a\n", "Not a PNG"
    pos = 8
    idat = bytearray()
    width = height = bit_depth = color_type = 0
    while pos < len(data):
        length = struct.unpack(">I", data[pos : pos + 4])[0]
        ctype = data[pos + 4 : pos + 8]
        chunk = data[pos + 8 : pos + 8 + length]
        pos += 12 + length
        if ctype == b"IHDR":
            width, height, bit_depth, color_type, comp, flt, inter = struct.unpack(">IIBBBBB", chunk)
            assert bit_depth == 8 and comp == 0 and flt == 0 and inter == 0, f"Unsupported PNG: {bit_depth} {color_type} {inter}"
            assert color_type in (2, 6), f"Unsupported color_type: {color_type}"
        elif ctype == b"IDAT":
            idat.extend(chunk)
        elif ctype == b"IEND":
            break
    raw = zlib.decompress(bytes(idat))
    bpp = 3 if color_type == 2 else 4
    stride = width * bpp
    recon = bytearray(height * stride)
    src = 0
    for y in range(height):
        flt = raw[src]
        src += 1
        row_start = y * stride
        prev_start = (y - 1) * stride
        for i in range(stride):
            x = raw[src + i]
            a = recon[row_start + i - bpp] if i >= bpp else 0
            b = recon[prev_start + i] if y > 0 else 0
            c = recon[prev_start + i - bpp] if (y > 0 and i >= bpp) else 0
            if flt == 0:
                recon[row_start + i] = x
            elif flt == 1:
                recon[row_start + i] = (x + a) & 0xFF
            elif flt == 2:
                recon[row_start + i] = (x + b) & 0xFF
            elif flt == 3:
                recon[row_start + i] = (x + ((a + b) >> 1)) & 0xFF
            elif flt == 4:
                p = a + b - c
                pa, pb, pc = abs(p - a), abs(p - b), abs(p - c)
                pr = a if (pa <= pb and pa <= pc) else (b if pb <= pc else c)
                recon[row_start + i] = (x + pr) & 0xFF
            else:
                raise ValueError(f"Unknown PNG filter {flt}")
        src += stride
    if bpp == 3:
        return width, height, recon
    rgb = bytearray(width * height * 3)
    for p in range(width * height):
        rgb[p * 3 : p * 3 + 3] = recon[p * 4 : p * 4 + 3]
    return width, height, rgb


def latlon_to_tile_float(lat: float, lon: float, z: int) -> tuple[float, float]:
    n = 2.0 ** z
    xt = (lon + 180.0) / 360.0 * n
    lat_r = math.radians(lat)
    yt = (1.0 - math.asinh(math.tan(lat_r)) / math.pi) / 2.0 * n
    return xt, yt


def fetch_osm_data() -> dict:
    cache_path = RAW_DIR / "bolshoy_istok_osm.json"
    if cache_path.exists() and cache_path.stat().st_size > 100_000:
        print(f"Using cached OSM data: {cache_path} ({cache_path.stat().st_size // 1024} KB)")
        return json.loads(cache_path.read_text(encoding="utf-8"))

    query = """
[out:json][timeout:60];
area(3616734229)->.bi;
(
  way["building"](area.bi);
  relation["building"](area.bi);
  way["highway"](area.bi);
  way["railway"](area.bi);
  node["railway"](area.bi);
  way["waterway"](area.bi);
  way["natural"~"water|wood|scrub|wetland"](area.bi);
  relation["natural"="water"](area.bi);
  way["landuse"](area.bi);
  way["leisure"](area.bi);
  relation["leisure"](area.bi);
  node["highway"="bus_stop"](area.bi);
  nwr["historic"](area.bi);
  nwr["tourism"](area.bi);
  nwr["amenity"](area.bi);
  nwr["shop"](area.bi);
);
out geom tags;
"""
    urls = [
        "https://overpass-api.de/api/interpreter",
        "https://overpass.kumi.systems/api/interpreter",
    ]
    last_err = None
    for url in urls:
        try:
            print(f"Fetching OSM from {url} ...")
            req = urllib.request.Request(
                url,
                data=urllib.parse.urlencode({"data": query}).encode(),
                headers=HEADERS,
            )
            with urllib.request.urlopen(req, timeout=75) as resp:
                raw = resp.read()
            data = json.loads(raw.decode("utf-8"))
            els = data.get("elements", [])
            print(f"Fetched {len(els)} OSM elements ({len(raw) // 1024} KB)")
            if len(els) < 1500:
                raise RuntimeError(f"Too few elements returned: {len(els)}")
            cache_path.write_bytes(raw)
            return data
        except Exception as e:
            print(f"Overpass error from {url}: {e}")
            last_err = e
    raise RuntimeError(f"All Overpass mirrors failed: {last_err}")


def fetch_terrarium_tiles(z: int = 13) -> dict[tuple[int, int], tuple[int, int, bytearray]]:
    min_lat, min_lon = unproject(HM_MIN_X - 200, HM_MAX_Z + 200)
    max_lat, max_lon = unproject(HM_MAX_X + 200, HM_MIN_Z - 200)
    x0f, y1f = latlon_to_tile_float(min_lat, min_lon, z)
    x1f, y0f = latlon_to_tile_float(max_lat, max_lon, z)
    tiles = {}
    for tx in range(int(math.floor(x0f)), int(math.floor(x1f)) + 1):
        for ty in range(int(math.floor(y0f)), int(math.floor(y1f)) + 1):
            tpath = RAW_DIR / f"terrarium_{z}_{tx}_{ty}.png"
            if tpath.exists() and tpath.stat().st_size > 500:
                raw = tpath.read_bytes()
            else:
                url = f"https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{tx}/{ty}.png"
                print(f"Downloading DEM tile {url} ...")
                req = urllib.request.Request(url, headers=HEADERS)
                with urllib.request.urlopen(req, timeout=25) as resp:
                    raw = resp.read()
                tpath.write_bytes(raw)
            tiles[(tx, ty)] = decode_png_rgb(raw)
    return tiles


def sample_terrarium(tiles, lat: float, lon: float, z: int = 13) -> float:
    xf, yf = latlon_to_tile_float(lat, lon, z)
    tx, ty = int(math.floor(xf)), int(math.floor(yf))
    w, h, rgb = tiles[(tx, ty)]
    px = (xf - tx) * w - 0.5
    py = (yf - ty) * h - 0.5
    x0 = max(0, min(w - 1, int(math.floor(px))))
    y0 = max(0, min(h - 1, int(math.floor(py))))
    x1 = max(0, min(w - 1, x0 + 1))
    y1 = max(0, min(h - 1, y0 + 1))
    fx = max(0.0, min(1.0, px - x0))
    fy = max(0.0, min(1.0, py - y0))

    def elev_at(ix: int, iy: int) -> float:
        idx = (iy * w + ix) * 3
        r, g, b = rgb[idx], rgb[idx + 1], rgb[idx + 2]
        return (r * 256.0 + g + b / 256.0) - 32768.0

    e00 = elev_at(x0, y0)
    e10 = elev_at(x1, y0)
    e01 = elev_at(x0, y1)
    e11 = elev_at(x1, y1)
    return (e00 * (1 - fx) + e10 * fx) * (1 - fy) + (e01 * (1 - fx) + e11 * fx) * fy


def cross_check_open_meteo(tiles):
    sw_lat, sw_lon = unproject(-3600.0, 802.0)
    pts = [
        (LAT0, LON0),
        (56.71268, 60.77615),  # Church
        (56.71388, 60.79315),  # Babushkina Sq
        (56.72573, 60.75461),  # ZET crossing
        (56.71800, 60.77350),  # Park
        (sw_lat, sw_lon),      # SW corner ridge check
    ]
    lats = ",".join(f"{p[0]:.5f}" for p in pts)
    lons = ",".join(f"{p[1]:.5f}" for p in pts)
    url = f"https://api.open-meteo.com/v1/elevation?latitude={lats}&longitude={lons}"
    try:
        req = urllib.request.Request(url, headers=HEADERS)
        with urllib.request.urlopen(req, timeout=15) as resp:
            om = json.loads(resp.read().decode("utf-8")).get("elevation", [])
        print("DEM cross-check (Terrarium vs Open-Meteo Copernicus):")
        for (la, lo), ome in zip(pts, om):
            te = sample_terrarium(tiles, la, lo)
            print(f"  ({la:.5f}, {lo:.5f}): Terrarium={te:.1f}m | Open-Meteo={ome:.1f}m | diff={te - ome:+.1f}m")
    except Exception as e:
        print(f"Open-Meteo cross-check skipped: {e}")


def point_to_segment_dist(px, pz, ax, az, bx, bz) -> float:
    dx, dz = bx - ax, bz - az
    l2 = dx * dx + dz * dz
    if l2 < 1e-6:
        return math.hypot(px - ax, pz - az)
    t = max(0.0, min(1.0, ((px - ax) * dx + (pz - az) * dz) / l2))
    return math.hypot(px - (ax + t * dx), pz - (az + t * dz))


def build_heightmap(tiles, river_lines: list, road_lines: list) -> dict:
    cross_check_open_meteo(tiles)
    grid = [[0.0] * HM_W for _ in range(HM_H)]
    origin_elev = sample_terrarium(tiles, LAT0, LON0)

    for iy in range(HM_H):
        z = HM_MIN_Z + (iy / (HM_H - 1)) * (HM_MAX_Z - HM_MIN_Z)
        for ix in range(HM_W):
            x = HM_MIN_X + (ix / (HM_W - 1)) * (HM_MAX_X - HM_MIN_X)
            lat, lon = unproject(x, z)
            grid[iy][ix] = sample_terrarium(tiles, lat, lon) - origin_elev

    # Gentle box blur smoothing (2 passes) to eliminate DEM stair-stepping
    for _ in range(2):
        nxt = [[0.0] * HM_W for _ in range(HM_H)]
        for iy in range(HM_H):
            for ix in range(HM_W):
                s = 0.0
                c = 0
                for dy in (-1, 0, 1):
                    ny = iy + dy
                    if 0 <= ny < HM_H:
                        for dx in (-1, 0, 1):
                            nx = ix + dx
                            if 0 <= nx < HM_W:
                                w = 2.0 if (dx == 0 and dy == 0) else 1.0
                                s += grid[ny][nx] * w
                                c += w
                nxt[iy][ix] = s / c
        grid = nxt

    # Carve subtle river channel (-1.1m near river centerline)
    river_segs = []
    for line in river_lines:
        for i in range(len(line) - 1):
            river_segs.append((line[i][0], line[i][1], line[i + 1][0], line[i + 1][1]))

    if river_segs:
        for iy in range(HM_H):
            z = HM_MIN_Z + (iy / (HM_H - 1)) * (HM_MAX_Z - HM_MIN_Z)
            for ix in range(HM_W):
                x = HM_MIN_X + (ix / (HM_W - 1)) * (HM_MAX_X - HM_MIN_X)
                md = 999.0
                for ax, az, bx, bz in river_segs:
                    if min(ax, bx) - 65 <= x <= max(ax, bx) + 65 and min(az, bz) - 65 <= z <= max(az, bz) + 65:
                        d = point_to_segment_dist(x, z, ax, az, bx, bz)
                        if d < md:
                            md = d
                if md < 45.0:
                    carve = 1.2 * (1.0 - md / 45.0) ** 2
                    grid[iy][ix] -= carve

    # Flatten slightly around Main Square (origin radius 85m) so plaza & memorial sit level
    for iy in range(HM_H):
        z = HM_MIN_Z + (iy / (HM_H - 1)) * (HM_MAX_Z - HM_MIN_Z)
        for ix in range(HM_W):
            x = HM_MIN_X + (ix / (HM_W - 1)) * (HM_MAX_X - HM_MIN_X)
            d = math.hypot(x, z)
            if d < 95.0:
                t = max(0.0, min(1.0, (d - 42.0) / 53.0))
                smooth = t * t * (3 - 2 * t)
                grid[iy][ix] = grid[iy][ix] * smooth

    flat = [v for row in grid for v in row]
    min_h = math.floor(min(flat) - 1.0)
    max_h = math.ceil(max(flat) + 1.0)
    span = max(1.0, max_h - min_h)

    buf = bytearray(HM_W * HM_H * 2)
    idx = 0
    for iy in range(HM_H):
        for ix in range(HM_W):
            u = int(round(((grid[iy][ix] - min_h) / span) * 65535.0))
            u = max(0, min(65535, u))
            struct.pack_into("<H", buf, idx, u)
            idx += 2

    hm_path = OUT_DIR / "heightmap.bin"
    hm_path.write_bytes(bytes(buf))
    print(f"Wrote {hm_path.name}: {hm_path.stat().st_size} B | rel elev range [{min_h:.1f}, {max_h:.1f}] m (origin {origin_elev:.1f} m ASL)")
    return {
        "file": "heightmap.bin",
        "width": HM_W,
        "height": HM_H,
        "minX": HM_MIN_X,
        "maxX": HM_MAX_X,
        "minZ": HM_MIN_Z,
        "maxZ": HM_MAX_Z,
        "minH": min_h,
        "maxH": max_h,
        "originElevASL": round(origin_elev, 1),
    }


def polygon_area(pts: list[list[float]]) -> float:
    a = 0.0
    n = len(pts)
    for i in range(n):
        x0, z0 = pts[i]
        x1, z1 = pts[(i + 1) % n]
        a += x0 * z1 - x1 * z0
    return 0.5 * a


def clean_ring(geom: list[dict]) -> list[list[float]]:
    pts = []
    for p in geom:
        x, z = project(p["lat"], p["lon"])
        if not pts or math.hypot(x - pts[-1][0], z - pts[-1][1]) > 0.25:
            pts.append([r1(x), r1(z)])
    if len(pts) >= 2 and math.hypot(pts[0][0] - pts[-1][0], pts[0][1] - pts[-1][1]) < 0.4:
        pts.pop()
    return pts


def infer_levels_and_style(tags: dict, area: float) -> tuple[int, str, float]:
    btype = tags.get("building", "yes")
    lv_raw = tags.get("building:levels")
    levels = None
    if lv_raw:
        try:
            levels = max(1, min(12, int(round(float(str(lv_raw).split(";")[0].replace(",", "."))))))
        except Exception:
            levels = None

    if levels is None:
        if btype in ("apartments",):
            levels = 4 if area > 450 else 3
        elif btype in ("school", "kindergarten"):
            levels = 2
        elif btype in ("industrial", "warehouse"):
            levels = 2 if area > 900 else 1
        elif btype in ("garage", "garages", "roof", "shed"):
            levels = 1
        elif btype in ("retail", "commercial", "office"):
            levels = 2 if area > 350 else 1
        elif btype == "house":
            levels = 2 if area > 130 else 1
        else:
            if area < 70:
                levels = 1
            elif area > 550:
                levels = 3
            elif area > 220:
                levels = 2
            else:
                levels = 1

    # Classify architectural style for Ural 180+ surface library
    if btype in ("apartments",):
        style = "apt"
    elif btype in ("industrial", "warehouse"):
        style = "ind"
    elif btype in ("garage", "garages"):
        style = "gar"
    elif btype in ("school", "kindergarten", "office", "commercial", "retail") or tags.get("shop") or tags.get("amenity") in ("school", "kindergarten", "library", "post_office"):
        style = "pub"
    elif btype == "house" or area < 190:
        style = "house"
    else:
        style = "pub" if levels >= 2 and area > 280 else "house"

    floor_h = 3.1 if style in ("pub", "ind") else (2.9 if style == "apt" else 2.8)
    roof_base = 3.6 if style == "ind" else (levels * floor_h + (0.6 if style == "apt" else 0.35))
    return levels, style, round(roof_base, 1)


def obb_from_ring(ring: list[list[float]]) -> tuple[float, float, float, float, float]:
    """Compute approximate center, width, depth, rotation for LOD2 distant silhouette."""
    cx = sum(p[0] for p in ring) / len(ring)
    cz = sum(p[1] for p in ring) / len(ring)
    best_ang = 0.0
    best_len = 0.0
    for i in range(len(ring)):
        p0 = ring[i]
        p1 = ring[(i + 1) % len(ring)]
        dx, dz = p1[0] - p0[0], p1[1] - p0[1]
        l = math.hypot(dx, dz)
        if l > best_len:
            best_len = l
            best_ang = math.atan2(dz, dx)
    ca, sa = math.cos(-best_ang), math.sin(-best_ang)
    us, vs = [], []
    for px, pz in ring:
        rx, rz = px - cx, pz - cz
        us.append(rx * ca - rz * sa)
        vs.append(rx * sa + rz * ca)
    w = max(us) - min(us)
    d = max(vs) - min(vs)
    return r1(cx), r1(cz), r1(max(2.0, w)), r1(max(2.0, d)), round(best_ang, 3)


def road_width(hwy: str) -> float:
    return {
        "primary": 9.0,
        "secondary": 7.8,
        "tertiary": 6.8,
        "unclassified": 5.6,
        "residential": 5.2,
        "living_street": 4.2,
        "service": 3.6,
        "track": 3.0,
        "footway": 2.0,
        "path": 1.6,
        "pedestrian": 4.0,
    }.get(hwy, 4.4)


def main():
    osm = fetch_osm_data()
    els = osm.get("elements", [])

    # Partition containers
    chunks: dict[tuple[int, int], dict] = {}

    def get_chunk(cx: int, cz: int) -> dict:
        key = (cx, cz)
        if key not in chunks:
            chunks[key] = {
                "b": [],  # buildings
                "r": [],  # roads
                "rw": [], # railways
                "w": [],  # water
                "l": [],  # landuse / leisure / woods
                "p": [],  # pois / bus stops / memorials
            }
        return chunks[key]

    def chunk_idx(x: float, z: float) -> tuple[int, int]:
        return int(math.floor(x / CHUNK_SIZE)), int(math.floor(z / CHUNK_SIZE))

    lod_buildings = []
    lod_roads = []
    lod_water = []
    lod_woods = []
    traffic_roads = []
    river_lines = []
    road_lines = []
    named_streets = set()
    landmark_refs = {}
    way_by_id = {}

    b_count = 0
    r_count = 0
    rw_count = 0
    w_count = 0

    for el in els:
        etype = el.get("type")
        eid = el.get("id")
        tags = el.get("tags") or {}
        geom = el.get("geometry")

        # Handle relation outer members for multipolygons
        if etype == "relation" and not geom and "members" in el:
            outers = [m for m in el["members"] if m.get("role") == "outer" and m.get("geometry")]
            if outers:
                geom = outers[0]["geometry"]

        # Track landmark footprints explicitly
        if eid in (1465639819, 1465639820, 135308704, 135570045, 135570191, 135308926, 135569923, 1230069887, 1230069886, 135569628, 147549581, 145171982, 13442495387, 13442495388, 11888516361):
            if geom:
                pts = clean_ring(geom)
                if pts:
                    cx = sum(p[0] for p in pts) / len(pts)
                    cz = sum(p[1] for p in pts) / len(pts)
                    _, _, _, _, ang = obb_from_ring(pts)
                    landmark_refs[str(eid)] = {"x": r1(cx), "z": r1(cz), "ang": round(ang, 4), "pts": pts, "tags": tags}
            elif "lat" in el and "lon" in el:
                px, pz = project(el["lat"], el["lon"])
                landmark_refs[str(eid)] = {"x": r1(px), "z": r1(pz), "tags": tags}

        # 1. Buildings
        if "building" in tags and geom:
            ring = clean_ring(geom)
            if len(ring) >= 3:
                area = abs(polygon_area(ring))
                if area < 6.0 or area > 80000.0:
                    continue
                levels, style, h = infer_levels_and_style(tags, area)
                bcx = sum(p[0] for p in ring) / len(ring)
                bcz = sum(p[1] for p in ring) / len(ring)
                ci = chunk_idx(bcx, bcz)
                # Store compact building record
                b_rec = {
                    "id": eid,
                    "p": ring,
                    "l": levels,
                    "h": h,
                    "s": style,
                    "t": tags.get("building", "yes"),
                }
                if tags.get("name"):
                    b_rec["n"] = tags["name"]
                if tags.get("addr:street") or tags.get("addr:housenumber"):
                    b_rec["a"] = f"{tags.get('addr:street', '')} {tags.get('addr:housenumber', '')}".strip()
                if tags.get("roof:shape"):
                    b_rec["rs"] = tags["roof:shape"]
                get_chunk(*ci)["b"].append(b_rec)

                ox, oz, ow, od, oang = obb_from_ring(ring)
                style_idx = {"house": 0, "apt": 1, "pub": 2, "ind": 3, "gar": 4}.get(style, 0)
                # Skip huge duplicate boxes for tiny sheds < 20m2 in LOD2
                if area >= 18.0:
                    lod_buildings.append([ox, oz, ow, od, h, oang, style_idx, eid % 12])
                b_count += 1
            continue

        # 2. Highways
        if "highway" in tags and geom:
            hwy = tags["highway"]
            if hwy in ("steps", "cycleway", "corridor", "bus_stop", "crossing"):
                continue
            pts = [[r1(x), r1(z)] for x, z in (project(p["lat"], p["lon"]) for p in geom)]
            if len(pts) < 2:
                continue
            # Deduplicate consecutive points
            clean = [pts[0]]
            for p in pts[1:]:
                if math.hypot(p[0] - clean[-1][0], p[1] - clean[-1][1]) > 0.6:
                    clean.append(p)
            if len(clean) < 2:
                continue
            w = road_width(hwy)
            name = tags.get("name", "")
            if name:
                named_streets.add(name)
            road_lines.append(clean)
            if hwy in ("primary", "secondary", "tertiary", "unclassified", "residential"):
                # Simplified LOD road for map & horizon
                step = max(1, len(clean) // 18)
                simp = clean[::step]
                if simp[-1] != clean[-1]:
                    simp.append(clean[-1])
                lod_roads.append({"k": hwy, "w": w, "n": name, "p": simp})
            if eid in (49145674, 812674534, 135952905, 35681630, 35681682, 49153603, 49153586):
                way_by_id[eid] = {"name": name, "p": clean}
            # Assign road to every chunk its bbox touches (so roads don't disappear at chunk border)
            xs = [p[0] for p in clean]
            zs = [p[1] for p in clean]
            c0x, c0z = chunk_idx(min(xs) - 2, min(zs) - 2)
            c1x, c1z = chunk_idx(max(xs) + 2, max(zs) + 2)
            rec = {"k": hwy, "w": w, "p": clean}
            if name:
                rec["n"] = name
            if tags.get("bridge") == "yes":
                rec["br"] = 1
            for cx in range(c0x, c1x + 1):
                for cz in range(c0z, c1z + 1):
                    get_chunk(cx, cz)["r"].append(rec)
            r_count += 1
            continue

        # 3. Railways
        if "railway" in tags and geom and etype == "way":
            pts = [[r1(x), r1(z)] for x, z in (project(p["lat"], p["lon"]) for p in geom)]
            if len(pts) >= 2:
                xs = [p[0] for p in pts]
                zs = [p[1] for p in pts]
                c0x, c0z = chunk_idx(min(xs) - 2, min(zs) - 2)
                c1x, c1z = chunk_idx(max(xs) + 2, max(zs) + 2)
                for cx in range(c0x, c1x + 1):
                    for cz in range(c1z, c1z + 1):
                        get_chunk(cx, cz)["rw"].append({"p": pts, "s": tags.get("service", "")})
                rw_count += 1
            continue

        # 4. Water / River Iset
        if ("waterway" in tags or tags.get("natural") == "water") and geom:
            pts = [[r1(x), r1(z)] for x, z in (project(p["lat"], p["lon"]) for p in geom)]
            if len(pts) < 2:
                continue
            is_poly = tags.get("natural") == "water" and len(pts) >= 3
            if is_poly and math.hypot(pts[0][0] - pts[-1][0], pts[0][1] - pts[-1][1]) < 1.0:
                pts.pop()
            if not is_poly:
                river_lines.append(pts)
            step = max(1, len(pts) // 24)
            simp = pts[::step]
            if simp[-1] != pts[-1]:
                simp.append(pts[-1])
            lod_water.append({"poly": is_poly, "p": simp})
            xs = [p[0] for p in pts]
            zs = [p[1] for p in pts]
            c0x, c0z = chunk_idx(min(xs) - 2, min(zs) - 2)
            c1x, c1z = chunk_idx(max(xs) + 2, max(zs) + 2)
            rec = {"poly": is_poly, "w": 18.0 if tags.get("waterway") == "river" else 5.0, "p": pts}
            for cx in range(c0x, c1x + 1):
                for cz in range(c1z, c1z + 1):
                    get_chunk(cx, cz)["w"].append(rec)
            w_count += 1
            continue

        # 5. Landuse / Leisure / Natural wood + REAL amenity=parking polygons!
        if ("landuse" in tags or "leisure" in tags or tags.get("natural") in ("wood", "scrub", "wetland") or tags.get("amenity") == "parking") and geom:
            pts = clean_ring(geom)
            if len(pts) >= 3:
                kind = "parking" if tags.get("amenity") == "parking" else (tags.get("leisure") or tags.get("landuse") or tags.get("natural"))
                if kind in ("parking", "park", "pitch", "playground", "forest", "wood", "scrub", "meadow", "grass", "recreation_ground", "village_green", "residential", "industrial", "commercial", "education", "allotments", "garages", "cemetery", "wetland"):
                    pcx = sum(p[0] for p in pts) / len(pts)
                    pcz = sum(p[1] for p in pts) / len(pts)
                    ci = chunk_idx(pcx, pcz)
                    get_chunk(*ci)["l"].append({"k": kind, "p": pts, "n": tags.get("name", "")})
                    if kind in ("wood", "forest", "park", "scrub", "recreation_ground"):
                        step = max(1, len(pts) // 14)
                        simp = pts[::step]
                        if len(simp) >= 3:
                            lod_woods.append({"k": kind, "p": simp})
            continue

        # 6. Point & building-centroid POIs (bus stops, memorials, shops, schools, libraries, outposts!)
        poi_kind = (
            tags.get("highway") if tags.get("highway") == "bus_stop"
            else tags.get("railway") if tags.get("railway") == "level_crossing"
            else tags.get("shop")
            or (tags.get("amenity") if tags.get("amenity") in ("place_of_worship", "pharmacy", "library", "post_office", "school", "kindergarten") else None)
            or tags.get("historic")
            or (tags.get("tourism") if tags.get("tourism") == "attraction" else None)
        )
        if poi_kind and etype == "node" and "lat" in el and "lon" in el:
            px, pz = project(el["lat"], el["lon"])
            ci = chunk_idx(px, pz)
            get_chunk(*ci)["p"].append({"x": r1(px), "z": r1(pz), "k": poi_kind, "n": tags.get("name", "")})
        elif poi_kind and geom and etype == "way" and "building" not in tags:
            pts = clean_ring(geom)
            if pts:
                px = sum(p[0] for p in pts) / len(pts)
                pz = sum(p[1] for p in pts) / len(pts)
                if tags.get("name"):
                    ci = chunk_idx(px, pz)
                    get_chunk(*ci)["p"].append({"x": r1(px), "z": r1(pz), "k": poi_kind, "n": tags.get("name", "")})

    # Build heightmap
    tiles = fetch_terrarium_tiles(13)
    hm_meta = build_heightmap(tiles, river_lines, road_lines)

    # Clear old chunks and write new chunks
    for old in CHUNKS_DIR.glob("*.json"):
        old.unlink()

    chunk_index = []
    total_chunk_bytes = 0
    for (cx, cz), payload in sorted(chunks.items()):
        if not any(payload.values()):
            continue
        fname = f"c_{cx}_{cz}.json"
        raw = json.dumps(payload, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
        (CHUNKS_DIR / fname).write_bytes(raw)
        total_chunk_bytes += len(raw)
        chunk_index.append({"cx": cx, "cz": cz, "nb": len(payload["b"]), "nr": len(payload["r"]), "sz": len(raw)})

    # Build continuous ordered traffic arteries from real OSM ways
    if 49145674 in way_by_id:
        p1 = way_by_id[49145674]["p"]
        if 812674534 in way_by_id:
            p2 = list(reversed(way_by_id[812674534]["p"]))
            traffic_roads.append({"name": "улица Ленина", "p": p1 + p2[1:]})
        else:
            traffic_roads.append({"name": "улица Ленина", "p": p1})
    for wid, fallback in [(135952905, "улица Декабристов"), (35681630, "Кооперативная улица"), (35681682, "улица Свердлова"), (49153603, "Советская улица")]:
        if wid in way_by_id:
            traffic_roads.append({"name": way_by_id[wid]["name"] or fallback, "p": way_by_id[wid]["p"]})

    # Write LOD horizon + map data
    lod_data = {
        "b": lod_buildings,
        "r": lod_roads,
        "w": lod_water,
        "rail": [rw["p"] for c in chunks.values() for rw in c["rw"]],
        "woods": lod_woods,
        "traffic": traffic_roads,
    }
    lod_raw = json.dumps(lod_data, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
    (OUT_DIR / "lod_horizon.json").write_bytes(lod_raw)

    # Key landmark coordinates (100% exact OSM footprints & open-road spawns!)
    ch_main = landmark_refs.get("1465639819", {"x": 6.2, "z": 152.2, "ang": -0.009})
    ch_cath = landmark_refs.get("1465639820", {"x": -48.8, "z": 150.7, "ang": 3.135})
    ckd = landmark_refs.get("135308704", {"x": -65.3, "z": 7.1, "ang": 0.049})
    tc_iset = landmark_refs.get("135570191", {"x": -121.4, "z": -27.5, "ang": 0.49})
    sch5 = landmark_refs.get("135308926", {"x": 140.6, "z": -4.8, "ang": 3.103})
    mem = landmark_refs.get("13442495388", {"x": 29.4, "z": -21.7})
    bab_x, bab_z = project(56.71388, 60.79315)
    sch_x, sch_z = project(56.71402, 60.78847)
    zem_b = landmark_refs.get("135569923", {"x": r1(sch_x), "z": r1(sch_z), "ang": 0.0})
    ret_hub = landmark_refs.get("1230069887", {"x": 1065.3, "z": -49.8, "ang": -2.33})
    koop_b = landmark_refs.get("135569628", {"x": 685.0, "z": -268.2, "ang": -2.14})
    bridge_pts = way_by_id[49153586]["p"] if 49153586 in way_by_id else [[-246.0, -137.0], [-239.0, -112.0]]
    bridge_x = r1((bridge_pts[0][0] + bridge_pts[-1][0]) * 0.5)
    bridge_z = r1((bridge_pts[0][1] + bridge_pts[-1][1]) * 0.5)
    zet_x, zet_z = project(56.72573, 60.75461)
    park_x, park_z = project(56.71800, 60.77350)

    # Exact open-road spawn on Кооперативная улица (way/35681630) looking toward Кооперативная 4
    koop_spawn_x, koop_spawn_z, koop_spawn_yaw = 656.0, -242.0, 2.0
    if 35681630 in way_by_id:
        kp = way_by_id[35681630]["p"]
        best_d, best_pt = 1e9, kp[0]
        for i in range(len(kp) - 1):
            ax, az = kp[i]
            bx, bz = kp[i + 1]
            dx, dz = bx - ax, bz - az
            l2 = dx * dx + dz * dz
            t = max(0.0, min(1.0, ((koop_b["x"] - ax) * dx + (koop_b["z"] - az) * dz) / l2)) if l2 > 0 else 0.0
            px, pz = ax + t * dx, az + t * dz
            d = math.hypot(koop_b["x"] - px, koop_b["z"] - pz)
            if d < best_d:
                best_d, best_pt = d, (px, pz)
        koop_spawn_x = r1(best_pt[0])
        koop_spawn_z = r1(best_pt[1])
        koop_spawn_yaw = round(math.atan2(koop_b["x"] - koop_spawn_x, koop_b["z"] - koop_spawn_z), 3)

    landmarks = [
        {
            "id": "square",
            "name": "Главная площадь",
            "subtitle": "ЦКД (ул. Ленина, 119А), ТЦ «Исеть» и Мемориал Воинам-землякам",
            "x": 0.0,
            "z": 0.0,
            "spawnX": -29.1,
            "spawnZ": -36.2,
            "spawnYaw": 1.65,
            "osm": ["135308704", "135570045", "135570191", "13442495388"],
            "detail": {
                "ckd": {"x": ckd["x"], "z": ckd["z"], "ang": ckd.get("ang", 0.049)},
                "memorial": {"x": mem["x"], "z": mem["z"]},
                "tcIset": {"x": tc_iset["x"], "z": tc_iset["z"], "ang": tc_iset.get("ang", 0.49)},
                "school5": {"x": sch5["x"], "z": sch5["z"], "ang": sch5.get("ang", 3.103)},
            },
        },
        {
            "id": "church",
            "name": "Храмовый комплекс",
            "subtitle": "Храм прп. Сергия Радонежского и Екатерининская церковь",
            "x": r1(ch_main["x"]),
            "z": r1(ch_main["z"]),
            "spawnX": 58.9,
            "spawnZ": 88.5,
            "spawnYaw": -0.69,
            "osm": ["1465639819", "1465639820"],
            "detail": {
                "main": {"x": ch_main["x"], "z": ch_main["z"], "ang": ch_main.get("ang", -0.009)},
                "catherine": {"x": ch_cath["x"], "z": ch_cath["z"], "ang": ch_cath.get("ang", 3.135)},
            },
        },
        {
            "id": "babushkina",
            "name": "Площадь Бабушкина",
            "subtitle": "Памятник И. И. Бабушкину, Магнит/Fix Price и Земская школа (1902 г.)",
            "x": r1(bab_x),
            "z": r1(bab_z),
            "spawnX": 1060.2,
            "spawnZ": 21.5,
            "spawnYaw": -1.70,
            "osm": ["13442495387", "11888516361"],
            "detail": {
                "monument": {"x": r1(bab_x), "z": r1(bab_z)},
                "zemSchool": {"x": zem_b["x"], "z": zem_b["z"], "ang": zem_b.get("ang", 0.0)},
                "retailHub": {"x": ret_hub["x"], "z": ret_hub["z"], "ang": ret_hub.get("ang", -2.33)},
            },
        },
        {
            "id": "kooperativnaya",
            "name": "ТЦ на Кооперативной",
            "subtitle": "Магнит, Wildberries, Ozon, Аптека и библиотека",
            "x": r1(koop_b["x"]),
            "z": r1(koop_b["z"]),
            "spawnX": koop_spawn_x,
            "spawnZ": koop_spawn_z,
            "spawnYaw": koop_spawn_yaw,
            "osm": ["135569628", "1238537117"],
            "detail": {"retail": {"x": koop_b["x"], "z": koop_b["z"], "ang": koop_b.get("ang", -2.14)}},
        },
        {
            "id": "park",
            "name": "Парк культуры и отдыха",
            "subtitle": "Сквер, Старинный мост через Исеть и промветка «ЗЭТ»",
            "x": r1(park_x),
            "z": r1(park_z),
            "spawnX": -157.3,
            "spawnZ": -398.6,
            "spawnYaw": -3.06,
            "osm": ["147549581", "49153586", "103814791"],
            "detail": {
                "bridge": {"x": bridge_x, "z": bridge_z},
                "zetCrossing": {"x": r1(zet_x), "z": r1(zet_z)},
            },
        },
    ]

    manifest = {
        "name": "Большой Исток (Свердловская область)",
        "osmRelation": 16734229,
        "origin": {"lat": LAT0, "lon": LON0, "cosLat": round(COS_LAT0, 6)},
        "chunkSize": CHUNK_SIZE,
        "heightmap": hm_meta,
        "stats": {
            "buildings": b_count,
            "roads": r_count,
            "railways": rw_count,
            "waters": w_count,
            "chunks": len(chunk_index),
            "streets": len(named_streets),
            "lodBuildings": len(lod_buildings),
            "totalChunkKB": round(total_chunk_bytes / 1024, 1),
            "lodHorizonKB": round(len(lod_raw) / 1024, 1),
        },
        "landmarks": landmarks,
        "namedStreets": sorted(named_streets),
        "chunks": chunk_index,
        "races": [
            {
                "id": "central",
                "name": "Центральное кольцо",
                "laps": 2,
                "waypoints": [
                    [0, -24],
                    [260, -18],
                    [620, 40],
                    [1040, 20],
                    [1040, -190],
                    [620, -280],
                    [180, -340],
                    [-120, -380],
                    [-120, -120],
                    [0, -24],
                ],
            },
            {
                "id": "zet_drift",
                "name": "Железнодорожный дрифт ЗЭТ",
                "laps": 2,
                "waypoints": [
                    [-140, -400],
                    [-360, -560],
                    [-720, -820],
                    [-1120, -1100],
                    [-1310, -1280],
                    [-1050, -900],
                    [-650, -640],
                    [-260, -430],
                    [-140, -400],
                ],
            },
            {
                "id": "grand_istok",
                "name": "Большой круг по Истоку",
                "laps": 1,
                "waypoints": [
                    [0, -24],
                    [500, 10],
                    [1050, 20],
                    [820, -380],
                    [140, -540],
                    [-480, -760],
                    [-1280, -1260],
                    [-960, -860],
                    [-340, -440],
                    [-120, -10],
                    [0, -24],
                ],
            },
        ],
    }
    man_raw = json.dumps(manifest, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
    (OUT_DIR / "manifest.json").write_bytes(man_raw)

    print("=== GEODATA BAKE COMPLETE ===")
    print(json.dumps(manifest["stats"], ensure_ascii=False, indent=2))
    print(f"manifest.json: {len(man_raw) / 1024:.1f} KB")
    print(f"lod_horizon.json: {len(lod_raw) / 1024:.1f} KB")
    print("Landmarks:")
    for lm in landmarks:
        print(f"  - {lm['id']}: {lm['name']} at ({lm['x']}, {lm['z']})")


if __name__ == "__main__":
    main()
