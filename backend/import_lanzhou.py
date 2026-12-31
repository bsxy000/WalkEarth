"""Publish the existing Lanzhou demo route with its licensed destination photos."""
import argparse
from hashlib import sha256
import json
from pathlib import Path

import psycopg
from psycopg.types.json import Jsonb

from backend.config import DATABASE_URL, ROOT, put_object
from backend.import_catalog import migrate


ROUTE_ID = "lanzhou-easy"


def publish_route(conn, seed):
    route = dict(seed["route"])
    if route.pop("id") != ROUTE_ID or route.pop("source") != "demo":
        raise ValueError("Expected the Lanzhou demo route")
    name, city, difficulty = (route.pop(field) for field in ("name", "city", "difficulty"))
    route["countryCode"] = "CN"
    route["country"] = "中国"
    route["adminRegion"] = "甘肃"
    route["province"] = "甘肃"
    route["location"] = "中国 · 甘肃 · 兰州"
    search_text = " ".join(["中国", "甘肃", name, city, route["location"], *route["tags"], *route["highlights"]])
    route_id = conn.execute("""
        INSERT INTO wg_route (
            public_id, source, source_route_id, name, country_code, country, admin_region, city,
            difficulty, search_text, details,
            distance_km, gain_m, duration_h, elevation_source, published, updated_at
        )
        VALUES (%s, 'demo', %s, %s, 'CN', '中国', '甘肃', %s, %s, %s, %s, %s, %s, %s, '程序模拟（非实测）', true, now())
        ON CONFLICT (source, source_route_id) DO UPDATE SET
            name = excluded.name, country_code = excluded.country_code, country = excluded.country,
            admin_region = excluded.admin_region, city = excluded.city, difficulty = excluded.difficulty,
            search_text = excluded.search_text, details = excluded.details,
            distance_km = excluded.distance_km, gain_m = excluded.gain_m,
            duration_h = excluded.duration_h, elevation_source = excluded.elevation_source,
            published = true, updated_at = now()
        RETURNING id
    """, (
        ROUTE_ID, ROUTE_ID, name, city, difficulty, search_text, Jsonb(route),
        route.get("distance"), route.get("gain"), route.get("duration"),
    )).fetchone()[0]

    geometry = seed["geometry"]
    geojson = json.dumps({"type": "Feature", "geometry": geometry, "properties": {
        "name": name, "credit": route["credit"]
    }}, ensure_ascii=False, separators=(",", ":")).encode()
    gpx, kml = seed["gpx"].encode(), seed["kml"].encode()
    digest = sha256(gpx + sha256(kml).digest() + sha256(geojson).digest()).hexdigest()
    prefix = f"tracks/{ROUTE_ID}/{digest}"
    files = {"gpx": (gpx, "application/gpx+xml"),
             "kml": (kml, "application/vnd.google-earth.kml+xml"),
             "geojson": (geojson, "application/geo+json")}
    original = f"original/{prefix}/track.gpx"
    downloads = {fmt: f"{prefix}/track.{fmt}" for fmt in files}
    put_object(original, *files["gpx"], public=False)
    for fmt, (body, mime) in files.items():
        put_object(downloads[fmt], body, mime, public=True)
    conn.execute("""
        INSERT INTO wg_route_track
            (route_id, version, input_crs, sha256, point_count, original_key, download_keys, preview)
        VALUES (%s, (SELECT coalesce(max(version), 0) + 1 FROM wg_route_track WHERE route_id = %s),
            'WGS-84', %s, %s, %s, %s, ST_Multi(ST_Force2D(ST_GeomFromGeoJSON(%s))))
        ON CONFLICT (route_id, sha256) DO NOTHING
    """, (route_id, route_id, digest, sum(map(len, geometry["coordinates"])),
          original, Jsonb(downloads), json.dumps(geometry)))
    return route_id


def publish_photos(conn, route_id):
    folder = ROOT / "dist/assets/scenery"
    catalog = json.loads((folder / "catalog.json").read_text(encoding="utf-8"))
    photos = [photo for photo in catalog if ROUTE_ID in photo.get("routes", [])]
    if not photos:
        raise ValueError("No Lanzhou photos in the scenery catalog")
    for order, photo in enumerate(photos):
        variant = max(photo["variants"], key=lambda item: item["width"])
        filename = variant["file"]
        master = (folder / filename).read_bytes()
        digest = sha256(master).hexdigest()
        mime = "image/webp" if filename.endswith(".webp") else "image/jpeg"
        source_copy = f"original/images/{digest}/{filename}"
        put_object(source_copy, master, mime, public=False)
        asset_id = conn.execute("""
            INSERT INTO wg_media_asset (original_key, sha256, author, source_url, license_url, changes, approved)
            VALUES (%s, %s, %s, %s, %s, %s, true)
            ON CONFLICT (sha256) DO UPDATE SET author = excluded.author, source_url = excluded.source_url,
                license_url = excluded.license_url, changes = excluded.changes, approved = true
            RETURNING id
        """, (source_copy, digest, photo["author"], photo["sourceUrl"], photo["licenseUrl"], photo["changes"])).fetchone()[0]
        for variant in photo["variants"]:
            filename = variant["file"]
            body = (folder / filename).read_bytes()
            key = f"images/{sha256(body).hexdigest()}/{filename}"
            mime = "image/webp" if filename.endswith(".webp") else "image/jpeg"
            put_object(key, body, mime, public=True)
            conn.execute("""
                INSERT INTO wg_media_variant VALUES (%s, %s, %s, %s)
                ON CONFLICT (media_asset_id, width) DO UPDATE SET height = excluded.height, object_key = excluded.object_key
            """, (asset_id, variant["width"], variant["height"], key))
        conn.execute("""
            INSERT INTO wg_route_media VALUES (%s, %s, %s, %s, %s, 'nearby', true)
            ON CONFLICT (route_id, media_asset_id) DO UPDATE SET sort_order = excluded.sort_order,
                alt = excluded.alt, caption = excluded.caption, location_match = excluded.location_match, published = true
        """, (route_id, asset_id, order, photo["place"], "目的地参考景观 · " + photo["place"]))
    return len(photos)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("seed", type=Path)
    args = parser.parse_args()
    seed = json.loads(args.seed.read_text(encoding="utf-8"))
    with psycopg.connect(DATABASE_URL, autocommit=True) as conn:
        migrate(conn)
        with conn.transaction():
            route_id = publish_route(conn, seed)
            photos = publish_photos(conn, route_id)
    print(f"Published {ROUTE_ID} with {photos} photos")


if __name__ == "__main__":
    main()
