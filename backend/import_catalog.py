import argparse
from hashlib import md5, sha256
from io import BytesIO
import json
from urllib.parse import quote
from urllib.request import Request, urlopen
import xml.etree.ElementTree as ET

from PIL import Image, ImageOps
import psycopg
from psycopg.types.json import Jsonb

from backend.config import DATABASE_URL, ROOT, put_object

SOURCE_URL = "https://portal.csdi.gov.hk/geoportal/?datasetId=afcd_rcd_1665568199103_4360"
CREDIT = "© 香港特别行政区政府（渔农自然护理署），来源：空间数据共享平台 CSDI。"
LICENSE_URL = "https://creativecommons.org/licenses/by-sa/4.0/"
GPX_NS = "{http://www.topografix.com/GPX/1/1}"


def migrate(conn):
    with conn.transaction():
        conn.execute("SELECT pg_advisory_xact_lock(541502)")
        conn.execute("CREATE TABLE IF NOT EXISTS wg_migration (name text PRIMARY KEY)")
        for path in sorted((ROOT / "backend" / "migrations").glob("*.sql")):
            if not conn.execute("SELECT 1 FROM wg_migration WHERE name = %s", (path.name,)).fetchone():
                conn.execute(path.read_text(encoding="utf-8"))
                conn.execute("INSERT INTO wg_migration VALUES (%s)", (path.name,))


def track_geojson(gpx):
    lines = []
    for segment in ET.fromstring(gpx).iter(GPX_NS + "trkseg"):
        coordinates = []
        for point in segment.findall(GPX_NS + "trkpt"):
            lng, lat = float(point.attrib["lon"]), float(point.attrib["lat"])
            if not (-180 <= lng <= 180 and -90 <= lat <= 90):
                raise ValueError("GPX 经纬度超出范围")
            ele_el = point.find(GPX_NS + "ele")
            if ele_el is not None and ele_el.text:
                coordinates.append([lng, lat, float(ele_el.text)])
            else:
                coordinates.append([lng, lat])
        if len(coordinates) >= 2:
            lines.append(coordinates)
    if not lines:
        raise ValueError("GPX 未找到可发布的轨迹段")
    return {"type": "MultiLineString", "coordinates": lines}


def import_routes(conn, all_routes):
    catalog_path = ROOT / "assets/js/afcd-catalog.js"
    if not catalog_path.exists():
        catalog_path = ROOT / "assets/js/afcd-trails.js"
    text = catalog_path.read_text(encoding="utf-8")
    catalog = json.loads(text.split("WE.data.addAfcdTrails(", 1)[1].rsplit(");", 1)[0])
    for item in catalog:
        key = item["key"]
        if not all_routes and key != "cty_1":
            continue
        public_id = f"hk-{key}"
        path = ROOT / "assets" / "tracks" / "afcd" / key
        gpx, kml = path.with_suffix(".gpx").read_bytes(), path.with_suffix(".kml").read_bytes()
        geometry = track_geojson(gpx)
        full = json.dumps({"type": "Feature", "geometry": geometry, "properties": {
            "name": item["name"], "credit": CREDIT, "sourceUrl": SOURCE_URL
        }}, ensure_ascii=False, separators=(",", ":")).encode()
        digest = sha256(gpx + sha256(kml).digest()).hexdigest()
        files = {"gpx": (gpx, "application/gpx+xml"), "kml": (kml, "application/vnd.google-earth.kml+xml"),
                 "geojson": (full, "application/geo+json")}
        prefix = f"tracks/{public_id}/{digest}"
        downloads = {fmt: f"{prefix}/track.{fmt}" for fmt in files}
        original = f"original/{prefix}/track.gpx"
        hk_district_map = {
            "香港島": "港岛", "西貢": "西贡", "西贡": "西贡", "大嶼山": "大屿山",
            "新界北區": "新界北", "新界中區": "新界中", "新界西區": "新界西",
        }
        sub_district = hk_district_map.get(item["region"], item["region"] or "香港")
        meta = {
            "sourceUrl": SOURCE_URL, "credit": CREDIT,
            "countryCode": "CN", "country": "中国", "adminRegion": "香港",
            "province": "香港", "region": item["region"],
            "location": f"中国 · 香港 · {sub_district}", "grade": item["grade"],
            "distance": item["distance"],
            "gain": item.get("gain"),
            "duration": item.get("duration"),
            "elevationRange": item.get("elevationRange"),
            "elevationSource": item.get("elevationSource"),
            "tags": [item["kind"], item["en"]], "start": item["start"], "end": item["end"],
            "desc": f'{item["name"]}。官方标示长度 {item["distance"]} 公里。'
        }
        if item["start"] and item["end"]:
            meta["desc"] = f'{item["name"]}，{item["start"]} 至 {item["end"]}。官方标示长度 {item["distance"]} 公里。'
        with conn.transaction():
            route_id = conn.execute("""
                INSERT INTO wg_route (
                    public_id, source, source_route_id, name, country_code, country, admin_region, city,
                    difficulty, search_text, details,
                    distance_km, gain_m, duration_h, elevation_source, published, updated_at
                )
                VALUES (%s, 'afcd', %s, %s, 'CN', '中国', '香港', %s, %s, %s, %s, %s, %s, %s, %s, true, now())
                ON CONFLICT (source, source_route_id) DO UPDATE SET
                    name = excluded.name, country_code = excluded.country_code, country = excluded.country,
                    admin_region = excluded.admin_region, city = excluded.city,
                    difficulty = excluded.difficulty,
                    search_text = excluded.search_text, details = excluded.details,
                    distance_km = excluded.distance_km, gain_m = excluded.gain_m,
                    duration_h = excluded.duration_h, elevation_source = excluded.elevation_source,
                    updated_at = now()
                RETURNING id
            """, (public_id, key, item["name"], sub_district, item["difficulty"],
                  " ".join(["中国", "香港", "中国香港", sub_district] + [item[field] or "" for field in ("name", "alias", "en", "start", "end", "region", "kind")]),
                  Jsonb(meta), item["distance"], item.get("gain"), item.get("duration"), item.get("elevationSource"))).fetchone()[0]
            if not conn.execute(
                "SELECT 1 FROM wg_route_track WHERE route_id = %s AND sha256 = %s", (route_id, digest)
            ).fetchone():
                put_object(original, gpx, files["gpx"][1], public=False)
                put_object(f"original/{prefix}/track.kml", kml, files["kml"][1], public=False)
                for fmt, (body, mime) in files.items():
                    put_object(downloads[fmt], body, mime, public=True)
                conn.execute("""
                    INSERT INTO wg_route_track
                        (route_id, version, input_crs, sha256, point_count, original_key, download_keys, preview)
                    VALUES (%s, (SELECT coalesce(max(version), 0) + 1 FROM wg_route_track WHERE route_id = %s),
                        'WGS-84', %s, %s, %s, %s, ST_Multi(ST_Force2D(ST_Simplify(ST_GeomFromGeoJSON(%s), 0.00003, true))))
                """, (route_id, route_id, digest, sum(map(len, geometry["coordinates"])),
                      original, Jsonb(downloads), json.dumps(geometry)))
        print(public_id)


def import_photos(conn, photos_dir):
    route_id = conn.execute("SELECT id FROM wg_route WHERE public_id = 'hk-cty_1'").fetchone()[0]
    sources = json.loads((ROOT / "backend/pilot_media.json").read_text(encoding="utf-8"))
    for order, item in enumerate(sources):
        filename = item["file"]
        slug = filename.replace(" ", "_")
        hash_path = md5(slug.encode(), usedforsecurity=False).hexdigest()
        source_url = "https://commons.wikimedia.org/wiki/File:" + quote(slug)
        if photos_dir:
            original = (photos_dir / filename).read_bytes()
        else:
            url = f"https://upload.wikimedia.org/wikipedia/commons/{hash_path[0]}/{hash_path[:2]}/{quote(slug)}"
            request = Request(url, headers={"User-Agent": "WalkEarth/1.0 (https://github.com/bsxy000/WalkEarth)"})
            with urlopen(request, timeout=25) as response:
                original = response.read(12 * 1024 * 1024 + 1)
        if len(original) > 12 * 1024 * 1024:
            raise ValueError("图片超过 12 MiB")
        digest = sha256(original).hexdigest()
        original_key = f"original/images/{digest}.jpg"
        with Image.open(BytesIO(original)) as opened:
            if opened.format != "JPEG" or opened.width * opened.height > 30_000_000:
                raise ValueError("示例图片须为 3000 万像素以内的 JPEG")
            image = ImageOps.exif_transpose(opened).convert("RGB")
        put_object(original_key, original, "image/jpeg", public=False)
        with conn.transaction():
            asset_id = conn.execute("""
                INSERT INTO wg_media_asset (original_key, sha256, author, source_url, license_url, changes, approved)
                VALUES (%s, %s, %s, %s, %s, '已缩放并转换为 WebP', true)
                ON CONFLICT (sha256) DO UPDATE SET
                    author = excluded.author, source_url = excluded.source_url, license_url = excluded.license_url
                RETURNING id
            """, (original_key, digest, item["author"], source_url, LICENSE_URL)).fetchone()[0]
            for width in sorted({min(image.width, target) for target in (640, 1280, 1920)}):
                height = round(image.height * width / image.width)
                output = BytesIO()
                image.resize((width, height), Image.Resampling.LANCZOS).save(output, "WEBP", quality=84)
                body = output.getvalue()
                object_key = f"images/{digest}/{sha256(body).hexdigest()}/banner-{width}.webp"
                put_object(object_key, body, "image/webp", public=True)
                conn.execute("""
                    INSERT INTO wg_media_variant VALUES (%s, %s, %s, %s)
                    ON CONFLICT (media_asset_id, width) DO UPDATE SET height = excluded.height, object_key = excluded.object_key
                """, (asset_id, width, height, object_key))
            conn.execute("""
                INSERT INTO wg_route_media VALUES (%s, %s, %s, %s, %s, 'trailhead', true)
                ON CONFLICT (route_id, media_asset_id) DO UPDATE SET
                    sort_order = excluded.sort_order, alt = excluded.alt, caption = excluded.caption
            """, (route_id, asset_id, order, item["alt"], item["caption"]))
        print(filename)


def main():
    from pathlib import Path

    parser = argparse.ArgumentParser()
    parser.add_argument("--all-afcd", action="store_true")
    parser.add_argument("--publish-pilot-photos", action="store_true")
    parser.add_argument("--photos-dir", type=Path)
    args = parser.parse_args()
    with psycopg.connect(DATABASE_URL, autocommit=True) as conn:
        migrate(conn)
        import_routes(conn, args.all_afcd)
        if args.publish_pilot_photos:
            import_photos(conn, args.photos_dir)


if __name__ == "__main__":
    main()
