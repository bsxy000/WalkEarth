from contextlib import asynccontextmanager
from hashlib import sha256
import json
import math
import os
from urllib.parse import urlencode

from fastapi import Depends, FastAPI, HTTPException, Query, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, HTMLResponse, RedirectResponse, Response
from fastapi.staticfiles import StaticFiles
from psycopg import OperationalError
from psycopg.rows import dict_row
from psycopg_pool import ConnectionPool, PoolTimeout

from backend.config import DATA, DATABASE_URL, ROOT, object_url

# 与 tools/import_afcd.py 保持一致的繁简检索归一化表，确保繁简体互相命中 pg_trgm 索引
TRAD_TO_SIMP = str.maketrans({
    "龍": "龙", "門": "门", "遊": "游", "徑": "径", "鶴": "鹤", "藪": "薮",
    "圓": "圆", "響": "响", "灘": "滩", "蝦": "虾", "灣": "湾", "釣": "钓",
    "魚": "鱼", "馬": "马", "鞍": "鞍", "黃": "黄", "嶼": "屿", "羗": "羌",
    "烏": "乌", "蛟": "蛟", "騰": "腾", "環": "环", "島": "岛", "欖": "榄",
    "湧": "涌", "頭": "头", "舊": "旧", "橋": "桥", "紅": "红", "嶺": "岭",
    "蓮": "莲", "鳳": "凤", "樂": "乐", "壩": "坝", "瀝": "沥", "區": "区",
    "樹": "树", "麥": "麦", "後": "后", "東": "东", "長": "长", "圍": "围",
    "衞": "卫", "衛": "卫", "臺": "台", "灣": "湾", "徑": "径",
})

pool: ConnectionPool | None = None


def _make_pool() -> ConnectionPool:
    return ConnectionPool(
        DATABASE_URL,
        min_size=0,
        max_size=4,
        open=False,
        check=ConnectionPool.check_connection,
        kwargs={"row_factory": dict_row},
    )


@asynccontextmanager
async def lifespan(app):
    global pool
    pool = _make_pool()
    pool.open()
    try:
        yield
    finally:
        pool.close()
        pool = None


app = FastAPI(title="WalkEarth Spatial Route API", version="2.0.0", lifespan=lifespan)
app.add_middleware(
    CORSMiddleware,
    allow_origins=[
        "http://127.0.0.1:8000",
        "http://localhost:8000",
        "http://127.0.0.1:8011",
        "http://localhost:8011",
        "http://127.0.0.1:5173",
        "http://localhost:5173",
        "https://yueyaogu.top",
        "https://www.yueyaogu.top",
    ],
    allow_methods=["GET", "HEAD", "OPTIONS"],
    allow_headers=["*"],
)

API = "/api/v1"


def connection():
    try:
        with pool.connection(timeout=4) as conn:
            yield conn
    except (PoolTimeout, OperationalError) as error:
        raise HTTPException(503, "路线数据库暂不可用") from error


def cached(request, payload, media_type="application/json", cache_control="public, max-age=15, s-maxage=300, stale-while-revalidate=600"):
    body = json.dumps(payload, ensure_ascii=False, separators=(",", ":")).encode()
    tag = '"' + sha256(body).hexdigest() + '"'
    headers = {"ETag": tag, "Cache-Control": cache_control}
    tags = request.headers.get("if-none-match", "").split(",")
    if any(value.strip().removeprefix("W/") in (tag, "*") for value in tags):
        return Response(status_code=304, headers=headers)
    return Response(body, media_type=media_type, headers=headers)


def escape_like(term: str) -> str:
    return term.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")


def parse_bbox(raw: str):
    if not raw:
        return None
    parts = raw.split(",")
    if len(parts) != 4:
        raise HTTPException(400, "bbox 格式须为 minLng,minLat,maxLng,maxLat")
    try:
        min_x, min_y, max_x, max_y = (float(p) for p in parts)
    except ValueError as err:
        raise HTTPException(400, "bbox 坐标须为合法数字") from err
    if not all(map(math.isfinite, (min_x, min_y, max_x, max_y))):
        raise HTTPException(400, "bbox 包含非法数值")
    if not (-180 <= min_x <= max_x <= 180 and -90 <= min_y <= max_y <= 90):
        raise HTTPException(400, "bbox 范围超出经纬度界限")
    return min_x, min_y, max_x, max_y


def published_route(conn, public_id):
    row = conn.execute("""
        SELECT id, public_id, source, name, city, difficulty, details,
               distance_km, gain_m, duration_h, elevation_source
        FROM wg_route
        WHERE public_id = %s AND published
    """, (public_id,)).fetchone()
    if row is None:
        raise HTTPException(404, "路线不存在")
    return row


def latest_track(conn, route_id):
    row = conn.execute("""
        SELECT point_count, download_keys,
               ST_AsGeoJSON(preview)::json AS geometry,
               ARRAY[ST_XMin(preview), ST_YMin(preview), ST_XMax(preview), ST_YMax(preview)] AS bbox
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


def serialize_summary_row(row, include_preview: bool):
    details = row["details"] or {}
    dist = row["distance_km"] if row["distance_km"] is not None else details.get("distance")
    gain = row["gain_m"] if row["gain_m"] is not None else details.get("gain")
    duration = row["duration_h"] if row["duration_h"] is not None else details.get("duration")
    elev_source = row["elevation_source"] or details.get("elevationSource")
    country_code = row.get("country_code") or details.get("countryCode") or "CN"
    country = row.get("country") or details.get("country") or "中国"
    admin_region = row.get("admin_region") or details.get("adminRegion") or details.get("province") or row["city"]
    city = row["city"]
    location = details.get("location") or f"{country} · {admin_region}" + (f" · {city}" if city and city != admin_region else "")
    preview_segments = []
    if include_preview and row.get("preview_geom"):
        geom = row["preview_geom"]
        if geom.get("type") == "MultiLineString":
            preview_segments = geom.get("coordinates") or []
        elif geom.get("type") == "LineString":
            preview_segments = [geom.get("coordinates") or []]
    item = {
        "id": row["public_id"],
        "name": row["name"],
        "countryCode": country_code,
        "country": country,
        "adminRegion": admin_region,
        "province": admin_region,
        "city": city,
        "location": location,
        "region": details.get("region") or (city if row["source"] == "afcd" else None),
        "difficulty": row["difficulty"],
        "grade": details.get("grade"),
        "source": row["source"],
        "sourceUrl": details.get("sourceUrl"),
        "credit": details.get("credit"),
        "distance": dist,
        "gain": gain,
        "duration": duration,
        "elevationRange": details.get("elevationRange"),
        "elevationSource": elev_source,
        "start": details.get("start"),
        "end": details.get("end"),
        "tags": details.get("tags") or [],
        "highlights": details.get("highlights") or [],
        "desc": details.get("desc") or "",
        "featured": bool(details.get("featured")),
        "rating": details.get("rating"),
        "reviews": details.get("reviews"),
        "heat": details.get("heat"),
        "pointCount": row.get("point_count"),
        "bbox": row.get("bbox"),
        "cover": object_url(row["cover_key"]) if row.get("cover_key") else None,
        "coverLocationMatch": row.get("cover_match"),
        "hasTrack": True,
    }
    if include_preview:
        item["previewSegments"] = preview_segments
        item["previewPoints"] = [pt for seg in preview_segments for pt in seg]
    if row.get("dist_from_pt_km") is not None:
        item["distanceFromPointKm"] = round(float(row["dist_from_pt_km"]), 2)
    return item


@app.get(API + "/healthz")
def healthz(conn=Depends(connection)):
    rows = conn.execute("""
        SELECT source, count(*)::int AS cnt
        FROM wg_route WHERE published GROUP BY source ORDER BY source
    """).fetchall()
    by_source = {r["source"]: r["cnt"] for r in rows}
    region_count = conn.execute(
        "SELECT count(DISTINCT admin_region)::int AS cnt FROM wg_route WHERE published AND admin_region <> ''"
    ).fetchone()["cnt"]
    country_count = conn.execute(
        "SELECT count(DISTINCT country_code)::int AS cnt FROM wg_route WHERE published"
    ).fetchone()["cnt"]
    return {
        "status": "ok",
        "engine": "postgis",
        "totalRoutes": sum(by_source.values()),
        "countryCount": country_count,
        "regionCount": region_count,
        "sources": by_source,
    }


@app.get(API + "/regions")
def list_regions(request: Request, conn=Depends(connection)):
    countries = conn.execute("""
        SELECT country_code AS code, country AS name,
               count(*)::int AS count,
               count(DISTINCT admin_region)::int AS "regionCount"
        FROM wg_route WHERE published
        GROUP BY country_code, country
        ORDER BY count DESC, code ASC
    """).fetchall()
    regions = conn.execute("""
        SELECT country_code AS "countryCode", country, admin_region AS region,
               count(*)::int AS count,
               count(*) FILTER (WHERE source IN ('afcd', 'osm'))::int AS "realCount"
        FROM wg_route WHERE published AND admin_region <> ''
        GROUP BY country_code, country, admin_region
        ORDER BY count DESC, admin_region ASC
    """).fetchall()
    return cached(request, {"countries": countries, "regions": regions})


@app.get(API + "/routes")
def list_routes(
    request: Request,
    q: str = Query("", max_length=100),
    country: str = Query("", max_length=40),
    region: str = Query("", max_length=60),
    city: str = Query("", max_length=80),
    difficulty: str = Query("", max_length=32),
    source: str = Query("", max_length=32),
    max_distance: float | None = Query(None, gt=0, le=500),
    max_gain: int | None = Query(None, ge=0, le=20000),
    max_duration: float | None = Query(None, gt=0, le=200),
    bbox: str = Query("", max_length=120),
    sort: str = Query("recommend", pattern="^(recommend|official|distance|gain|hot|rating|id)$"),
    include_preview: bool = Query(True),
    cursor: str = Query("", max_length=100),
    offset: int = Query(0, ge=0, le=5000),
    limit: int = Query(60, ge=1, le=500),
    conn=Depends(connection),
):
    where = ["r.published"]
    params = []

    if cursor:
        where.append("r.public_id > %s")
        params.append(cursor)
    if country:
        where.append("(r.country_code = %s OR r.country = %s)")
        params.extend([country, country])
    if region:
        where.append("r.admin_region = %s")
        params.append(region)
    if city:
        where.append("r.city = %s")
        params.append(city)
    if difficulty and difficulty != "all":
        where.append("r.difficulty = %s")
        params.append(difficulty)
    if source in ("afcd", "osm", "demo"):
        where.append("r.source = %s")
        params.append(source)
    elif source in ("real", "official"):
        where.append("r.source IN ('afcd', 'osm')")
    if max_distance is not None:
        where.append("COALESCE(r.distance_km, 0) <= %s")
        params.append(max_distance)
    if max_gain is not None:
        where.append("(r.gain_m IS NULL OR r.gain_m <= %s)")
        params.append(max_gain)
    if max_duration is not None:
        where.append("(r.duration_h IS NULL OR r.duration_h <= %s)")
        params.append(max_duration)

    clean_q = q.strip()
    if clean_q:
        norm_q = clean_q.translate(TRAD_TO_SIMP)
        like_raw = f"%{escape_like(clean_q.lower())}%"
        like_norm = f"%{escape_like(norm_q.lower())}%"
        if like_raw == like_norm:
            where.append("lower(r.search_text) LIKE %s ESCAPE '\\'")
            params.append(like_raw)
        else:
            where.append("(lower(r.search_text) LIKE %s ESCAPE '\\' OR lower(r.search_text) LIKE %s ESCAPE '\\')")
            params.extend([like_raw, like_norm])

    bbox_vals = parse_bbox(bbox)
    if bbox_vals:
        where.append(
            "t.preview && ST_MakeEnvelope(%s, %s, %s, %s, 4326) "
            "AND ST_Intersects(t.preview, ST_MakeEnvelope(%s, %s, %s, %s, 4326))"
        )
        params.extend([*bbox_vals, *bbox_vals])

    # Balanced diversity ordering in "recommend" mode prevents a single dense region (e.g. HK 157)
    # from drowning out the other 33 provinces/regions on page 1.
    order_map = {
        "recommend": """
            region_rank ASC,
            (CASE WHEN source = 'osm' THEN 3 WHEN source = 'afcd' THEN 2 ELSE 1 END) DESC,
            featured_flag DESC,
            COALESCE(gain_m, 0) DESC,
            public_id ASC
        """,
        "official": """
            (CASE WHEN source = 'afcd' THEN 3 WHEN source = 'osm' THEN 2 ELSE 0 END) DESC,
            COALESCE(distance_km, 9999) ASC,
            public_id ASC
        """,
        "distance": "COALESCE(distance_km, 9999) ASC, public_id ASC",
        "gain": "COALESCE(gain_m, -1) DESC, public_id ASC",
        "hot": "COALESCE((details->>'heat')::numeric, (details->>'reviews')::numeric, 0) DESC, public_id ASC",
        "rating": "COALESCE((details->>'rating')::numeric, -1) DESC, public_id ASC",
        "id": "public_id ASC",
    }
    order_sql = order_map[sort]
    where_sql = " AND ".join(where)
    preview_select = (
        "ST_AsGeoJSON(ST_Simplify(t.preview, 0.00025, true))::json AS preview_geom,"
        if include_preview else "NULL::json AS preview_geom,"
    )

    total = conn.execute(f"""
        SELECT count(*)::int AS total
        FROM wg_route r
        JOIN LATERAL (
            SELECT preview FROM wg_route_track WHERE route_id = r.id ORDER BY version DESC LIMIT 1
        ) t ON true
        WHERE {where_sql}
    """, params).fetchone()["total"]

    rows = conn.execute(f"""
        WITH base AS (
            SELECT r.public_id, r.name, r.country_code, r.country, r.admin_region, r.city,
                   r.difficulty, r.source, r.details,
                   r.distance_km, r.gain_m, r.duration_h, r.elevation_source,
                   COALESCE((r.details->>'featured')::boolean, false) AS featured_flag,
                   t.point_count,
                   ARRAY[ST_XMin(t.preview), ST_YMin(t.preview), ST_XMax(t.preview), ST_YMax(t.preview)] AS bbox,
                   {preview_select}
                   cov.object_key AS cover_key,
                   cov.location_match AS cover_match,
                   ROW_NUMBER() OVER (
                       PARTITION BY r.admin_region
                       ORDER BY COALESCE((r.details->>'featured')::boolean, false) DESC,
                                (CASE WHEN r.source = 'osm' THEN 3 WHEN r.source = 'afcd' THEN 2 ELSE 1 END) DESC,
                                COALESCE(r.gain_m, 0) DESC,
                                r.public_id ASC
                   ) AS region_rank
            FROM wg_route r
            JOIN LATERAL (
                SELECT point_count, preview FROM wg_route_track WHERE route_id = r.id ORDER BY version DESC LIMIT 1
            ) t ON true
            LEFT JOIN LATERAL (
                SELECT v.object_key, m.location_match
                FROM wg_route_media m
                JOIN wg_media_asset a ON a.id = m.media_asset_id AND a.approved
                JOIN wg_media_variant v ON v.media_asset_id = a.id
                WHERE m.route_id = r.id AND m.published
                ORDER BY m.sort_order, a.id, v.width ASC
                LIMIT 1
            ) cov ON true
            WHERE {where_sql}
        )
        SELECT * FROM base
        ORDER BY {order_sql}
        LIMIT %s OFFSET %s
    """, [*params, limit + 1, offset]).fetchall()

    sliced = rows[:limit]
    items = [serialize_summary_row(r, include_preview) for r in sliced]

    country_facets = conn.execute("""
        SELECT country_code AS code, country AS name,
               count(*)::int AS count,
               count(DISTINCT admin_region)::int AS "regionCount"
        FROM wg_route WHERE published
        GROUP BY country_code, country
        ORDER BY count DESC, code ASC
    """).fetchall()

    if country:
        region_facets = conn.execute("""
            SELECT country_code AS "countryCode", country, admin_region AS region,
                   count(*)::int AS count
            FROM wg_route WHERE published AND admin_region <> '' AND (country_code = %s OR country = %s)
            GROUP BY country_code, country, admin_region
            ORDER BY count DESC, admin_region ASC
        """, (country, country)).fetchall()
    else:
        region_facets = conn.execute("""
            SELECT country_code AS "countryCode", country, admin_region AS region,
                   count(*)::int AS count
            FROM wg_route WHERE published AND admin_region <> ''
            GROUP BY country_code, country, admin_region
            ORDER BY count DESC, admin_region ASC
        """).fetchall()

    if region:
        city_facets = conn.execute("""
            SELECT admin_region AS region, city, count(*)::int AS count
            FROM wg_route WHERE published AND admin_region = %s
            GROUP BY admin_region, city
            ORDER BY count DESC, city ASC
        """, (region,)).fetchall()
    else:
        city_facets = conn.execute("""
            SELECT admin_region AS region, city, count(*)::int AS count
            FROM wg_route WHERE published
            GROUP BY admin_region, city
            ORDER BY count DESC, city ASC
            LIMIT 24
        """).fetchall()

    source_facets = {
        r["source"]: r["count"]
        for r in conn.execute("SELECT source, count(*)::int AS count FROM wg_route WHERE published GROUP BY source").fetchall()
    }

    payload = {
        "items": items,
        "total": total,
        "nextCursor": items[-1]["id"] if len(rows) > limit else None,
        "hasMore": (offset + len(items)) < total,
        "facets": {
            "countries": country_facets,
            "regions": region_facets,
            "cities": city_facets,
            "sources": source_facets,
        },
    }
    return cached(request, payload)


@app.get(API + "/routes/nearby")
def nearby_routes(
    request: Request,
    lng: float = Query(..., ge=-180, le=180),
    lat: float = Query(..., ge=-90, le=90),
    radius_km: float = Query(25.0, gt=0.5, le=500.0),
    limit: int = Query(12, ge=1, le=50),
    conn=Depends(connection),
):
    radius_m = radius_km * 1000.0
    rows = conn.execute("""
        SELECT r.public_id, r.name, r.country_code, r.country, r.admin_region, r.city,
               r.difficulty, r.source, r.details,
               r.distance_km, r.gain_m, r.duration_h, r.elevation_source,
               t.point_count,
               ARRAY[ST_XMin(t.preview), ST_YMin(t.preview), ST_XMax(t.preview), ST_YMax(t.preview)] AS bbox,
               ST_AsGeoJSON(ST_Simplify(t.preview, 0.00025, true))::json AS preview_geom,
               ST_Distance(
                   t.preview::geography,
                   ST_SetSRID(ST_MakePoint(%s, %s), 4326)::geography
               ) / 1000.0 AS dist_from_pt_km,
               cov.object_key AS cover_key,
               cov.location_match AS cover_match
        FROM wg_route r
        JOIN LATERAL (
            SELECT point_count, preview FROM wg_route_track WHERE route_id = r.id ORDER BY version DESC LIMIT 1
        ) t ON true
        LEFT JOIN LATERAL (
            SELECT v.object_key, m.location_match
            FROM wg_route_media m
            JOIN wg_media_asset a ON a.id = m.media_asset_id AND a.approved
            JOIN wg_media_variant v ON v.media_asset_id = a.id
            WHERE m.route_id = r.id AND m.published
            ORDER BY m.sort_order, a.id, v.width ASC
            LIMIT 1
        ) cov ON true
        WHERE r.published
          AND ST_DWithin(
              t.preview::geography,
              ST_SetSRID(ST_MakePoint(%s, %s), 4326)::geography,
              %s
          )
        ORDER BY dist_from_pt_km ASC, r.public_id ASC
        LIMIT %s
    """, (lng, lat, lng, lat, radius_m, limit)).fetchall()

    items = [serialize_summary_row(r, include_preview=True) for r in rows]
    return cached(request, {"items": items, "center": [lng, lat], "radiusKm": radius_km})


@app.get(API + "/routes/{route_id}")
def detail(route_id: str, request: Request, conn=Depends(connection)):
    route = published_route(conn, route_id)
    track = latest_track(conn, route["id"])
    base = f"{API}/routes/{route['public_id']}"
    details = route["details"] or {}
    country_code = route.get("country_code") or details.get("countryCode") or "CN"
    country = route.get("country") or details.get("country") or "中国"
    admin_region = route.get("admin_region") or details.get("adminRegion") or details.get("province") or route["city"]
    data = {
        **details,
        "id": route["public_id"],
        "source": route["source"],
        "name": route["name"],
        "countryCode": country_code,
        "country": country,
        "adminRegion": admin_region,
        "province": admin_region,
        "city": route["city"],
        "difficulty": route["difficulty"],
        "distance": route["distance_km"] if route["distance_km"] is not None else details.get("distance"),
        "gain": route["gain_m"] if route["gain_m"] is not None else details.get("gain"),
        "duration": route["duration_h"] if route["duration_h"] is not None else details.get("duration"),
        "elevationSource": route["elevation_source"] or details.get("elevationSource"),
        "bbox": track["bbox"],
        "trackUrl": f"{base}/track?detail=preview",
        "pointCount": track["point_count"],
        "downloads": {fmt: f"{base}/downloads/{fmt}" for fmt in track["download_keys"]},
        "bannerPhotos": photos(conn, route["id"]),
    }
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
    return cached(
        request,
        {
            "type": "Feature",
            "geometry": track_data["geometry"],
            "properties": {"name": route["name"], "credit": route["details"].get("credit")},
        },
        "application/geo+json",
    )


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
