from contextlib import asynccontextmanager
from hashlib import sha256
import json
import os
from urllib.parse import urlencode

from fastapi import Depends, FastAPI, HTTPException, Query, Request
from fastapi.responses import FileResponse, HTMLResponse, RedirectResponse, Response
from fastapi.staticfiles import StaticFiles
from psycopg import OperationalError
from psycopg.rows import dict_row
from psycopg_pool import ConnectionPool, PoolTimeout

from backend.config import DATA, DATABASE_URL, ROOT, object_url

pool = ConnectionPool(DATABASE_URL, min_size=0, max_size=4, open=False,
                      check=ConnectionPool.check_connection,
                      kwargs={"row_factory": dict_row})


@asynccontextmanager
async def lifespan(app):
    pool.open()
    try:
        yield
    finally:
        pool.close()


app = FastAPI(title="WalkEarth API", lifespan=lifespan)
API = "/api/v1"


def connection():
    try:
        with pool.connection(timeout=4) as conn:
            yield conn
    except (PoolTimeout, OperationalError) as error:
        raise HTTPException(503, "路线数据库暂不可用") from error


def cached(request, payload, media_type="application/json"):
    body = json.dumps(payload, ensure_ascii=False, separators=(",", ":")).encode()
    tag = '"' + sha256(body).hexdigest() + '"'
    headers = {"ETag": tag, "Cache-Control": "public, max-age=0, must-revalidate"}
    tags = request.headers.get("if-none-match", "").split(",")
    if any(value.strip().removeprefix("W/") in (tag, "*") for value in tags):
        return Response(status_code=304, headers=headers)
    return Response(body, media_type=media_type, headers=headers)


def published_route(conn, public_id):
    row = conn.execute("""
        SELECT id, public_id, source, name, city, difficulty, details FROM wg_route
        WHERE public_id = %s AND published
    """, (public_id,)).fetchone()
    if row is None:
        raise HTTPException(404, "路线不存在")
    return row


def latest_track(conn, route_id):
    row = conn.execute("""
        SELECT point_count, download_keys, ST_AsGeoJSON(preview)::json AS geometry
        FROM wg_route_track WHERE route_id = %s ORDER BY version DESC LIMIT 1
    """, (route_id,)).fetchone()
    if row is None:
        raise HTTPException(404, "轨迹不存在")
    return row


def photos(conn, route_id):
    rows = conn.execute("""
        SELECT a.id, a.author, a.source_url, a.license_url, a.changes,
               m.alt, m.caption, m.location_match, v.width, v.height, v.object_key
        FROM wg_route_media m
        JOIN wg_media_asset a ON a.id = m.media_asset_id AND a.approved
        JOIN wg_media_variant v ON v.media_asset_id = a.id
        WHERE m.route_id = %s AND m.published ORDER BY m.sort_order, a.id, v.width
    """, (route_id,)).fetchall()
    result = {}
    for row in rows:
        item = result.setdefault(row["id"], {
            "id": str(row["id"]), "author": row["author"], "alt": row["alt"],
            "caption": row["caption"], "locationMatch": row["location_match"],
            "sourceUrl": row["source_url"], "licenseUrl": row["license_url"],
            "changes": row["changes"], "variants": []
        })
        item["variants"].append({"width": row["width"], "height": row["height"],
                                 "url": object_url(row["object_key"])})
    return list(result.values())


@app.get(API + "/routes")
def list_routes(request: Request, q: str = Query("", max_length=100), city: str = Query("", max_length=80),
                difficulty: str = Query("", max_length=32), cursor: str = Query("", max_length=100),
                limit: int = Query(24, ge=1, le=100), conn=Depends(connection)):
    rows = conn.execute("""
        SELECT r.public_id AS id, r.name, r.city, r.difficulty, r.source,
               r.details->'distance' AS distance,
               (SELECT v.object_key FROM wg_route_media m
                JOIN wg_media_asset a ON a.id = m.media_asset_id AND a.approved
                JOIN wg_media_variant v ON v.media_asset_id = a.id
                WHERE m.route_id = r.id AND m.published
                ORDER BY m.sort_order, a.id, v.width LIMIT 1) AS cover
        FROM wg_route r WHERE r.published AND r.public_id > %s
          AND (%s = '' OR r.city = %s)
          AND (%s = '' OR r.difficulty = %s)
          AND strpos(lower(r.search_text), lower(%s)) > 0
        ORDER BY r.public_id LIMIT %s
    """, (cursor, city, city, difficulty, difficulty, q.strip(), limit + 1)).fetchall()
    items = rows[:limit]
    for item in items:
        item["cover"] = object_url(item["cover"]) if item["cover"] else None
    return cached(request, {"items": items, "nextCursor": items[-1]["id"] if len(rows) > limit else None})


@app.get(API + "/routes/{route_id}")
def detail(route_id: str, request: Request, conn=Depends(connection)):
    route = published_route(conn, route_id)
    track = latest_track(conn, route["id"])
    base = f"{API}/routes/{route['public_id']}"
    data = {**route["details"], "id": route["public_id"], "source": route["source"],
            "name": route["name"], "city": route["city"], "difficulty": route["difficulty"],
            "trackUrl": f"{base}/track?detail=preview", "pointCount": track["point_count"],
            "downloads": {fmt: f"{base}/downloads/{fmt}" for fmt in track["download_keys"]},
            "bannerPhotos": photos(conn, route["id"])}
    return cached(request, data)


@app.get(API + "/routes/{route_id}/track")
def track(route_id: str, request: Request, detail: str = Query("preview", pattern="^(preview|full)$"),
          conn=Depends(connection)):
    route = published_route(conn, route_id)
    track_data = latest_track(conn, route["id"])
    if detail == "full":
        key = track_data["download_keys"]["geojson"]
        if not os.environ.get("PUBLIC_OBJECT_BASE_URL"):
            return FileResponse(DATA / "public" / key, media_type="application/geo+json")
        return RedirectResponse(object_url(key))
    return cached(request, {"type": "Feature", "geometry": track_data["geometry"],
                            "properties": {"name": route["name"], "credit": route["details"].get("credit")}},
                  "application/geo+json")


@app.get(API + "/routes/{route_id}/downloads/{fmt}")
def download(route_id: str, fmt: str, conn=Depends(connection)):
    route = published_route(conn, route_id)
    key = latest_track(conn, route["id"])["download_keys"].get(fmt)
    if key is None:
        raise HTTPException(404, "下载格式不存在")
    if not os.environ.get("PUBLIC_OBJECT_BASE_URL"):
        return FileResponse(DATA / "public" / key, filename=f"{route_id}.{fmt}")
    return RedirectResponse(object_url(key))


if not os.environ.get("PUBLIC_OBJECT_BASE_URL"):
    (DATA / "public").mkdir(parents=True, exist_ok=True)
    app.mount("/route-files", StaticFiles(directory=DATA / "public"), name="route-files")

# Local preview serves only release assets; it never exposes the repository or private objects.
app.mount("/assets", StaticFiles(directory=ROOT / "dist" / "assets"), name="assets")


@app.get("/", include_in_schema=False)
def frontend(request: Request):
    index = ROOT / "dist" / "index.html"
    loopback = {"127.0.0.1", "localhost", "::1"}
    if request.url.hostname in loopback and request.client and request.client.host in loopback:
        try:
            key = (DATA / "tencent-map-preview.key").read_text(encoding="utf-8").strip()
        except FileNotFoundError:
            key = ""
        if key:
            query = urlencode({"v": "1.exp", "key": key}).replace("&", "&amp;")
            html = index.read_text(encoding="utf-8").replace(
                'src="https://map.qq.com/api/gljs?v=1.exp"',
                f'src="https://map.qq.com/api/gljs?{query}"',
                1,
            )
            return HTMLResponse(html, headers={"Cache-Control": "no-store"})
    return FileResponse(index, headers={"Cache-Control": "no-cache"})
