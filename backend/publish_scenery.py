"""Publish approved local scenery into the public route API."""
import json
from hashlib import sha256
import re

import psycopg
from psycopg.rows import dict_row

from backend.config import DATA, DATABASE_URL, ROOT, put_object

REGIONS = {
    "香港島": "hk-island", "西貢": "hk-sai-kung", "大嶼山": "hk-lantau",
    "新界北區": "hk-north", "新界中區": "hk-central", "新界西區": "hk-west",
}
LABELS = {"nearby": "目的地参考景观", "along_route": "沿线实景", "trailhead": "起终点景观"}


def store_asset(conn, folder, photo):
    source_pattern = re.compile(re.escape(photo["id"]) + "-[0-9a-f]{12}")
    originals = [path for path in (DATA / "scenery-originals").iterdir() if source_pattern.fullmatch(path.name)]
    if len(originals) != 1:
        raise ValueError(f"Expected one cached source for {photo['id']}")
    original = originals[0].read_bytes()
    digest = sha256(original).hexdigest()
    original_key = f"original/images/{digest}.jpg"
    current = conn.execute("SELECT id FROM wg_media_asset WHERE sha256 = %s AND approved", (digest,)).fetchone()
    if current:
        return current["id"]
    put_object(original_key, original, "image/jpeg", public=False)
    asset = conn.execute("""
        INSERT INTO wg_media_asset (original_key, sha256, author, source_url, license_url, changes, approved)
        VALUES (%s, %s, %s, %s, %s, %s, true)
        ON CONFLICT (sha256) DO NOTHING RETURNING id
    """, (original_key, digest, photo["author"], photo["sourceUrl"], photo["licenseUrl"], photo["changes"])).fetchone()
    if asset is None:
        return None
    for variant in photo["variants"]:
        key = f'images/{digest}/{variant["file"]}'
        put_object(key, (folder / variant["file"]).read_bytes(), "image/webp", public=True)
        conn.execute("INSERT INTO wg_media_variant VALUES (%s, %s, %s, %s)",
                     (asset["id"], variant["width"], variant["height"], key))
    return asset["id"]


def main():
    folder = ROOT / "assets/scenery"
    photos = json.loads((folder / "catalog.json").read_text(encoding="utf-8"))
    with psycopg.connect(DATABASE_URL, row_factory=dict_row) as conn:
        routes = conn.execute("""
            SELECT id, public_id, name, search_text, details->>'location' AS location
            FROM wg_route WHERE source = 'afcd' AND published
        """).fetchall()
        if not routes:
            raise SystemExit("Import the AFCD route catalog first")
        assets = {p["id"]: store_asset(conn, folder, p) for p in photos if p["group"] in REGIONS.values()}
        for route in routes:
            group = REGIONS.get((route["location"] or "").split("·")[-1].strip())
            candidates = [p for p in photos if p["group"] == group and assets.get(p["id"])]
            def rank(photo):
                if route["public_id"] in photo.get("routes", []):
                    return 2
                return bool(photo["keywords"] and any(
                    word in route["search_text"] for word in photo["keywords"].split("|")
                ))
            for order, photo in enumerate(sorted(candidates, key=rank, reverse=True)[:3], start=20):
                match = photo.get("match", "nearby") if route["public_id"] in photo.get("routes", []) else "nearby"
                if route["public_id"] == "hk-cty_1" and photo["id"] in ("tai-tam-park", "tai-tam-aerial"):
                    match = "trailhead"
                conn.execute("""
                    INSERT INTO wg_route_media
                    VALUES (%s, %s, %s, %s, %s, %s, true)
                    ON CONFLICT (route_id, media_asset_id) DO UPDATE
                    SET sort_order = excluded.sort_order, alt = excluded.alt, caption = excluded.caption,
                        location_match = excluded.location_match
                    WHERE wg_route_media.sort_order >= 20
                """, (route["id"], assets[photo["id"]], order, photo["place"],
                      LABELS[match] + " · " + photo["place"], match))
    print(f"Published scenery for {len(routes)} AFCD routes")


if __name__ == "__main__":
    main()
