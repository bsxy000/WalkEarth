"""FastAPI + PostGIS Phase 2 & 3 spatial, taxonomy, and catalog contract tests."""
from fastapi.testclient import TestClient

from backend.app import app


def test_healthz_covers_all_34_china_regions():
    with TestClient(app) as client:
        res = client.get("/api/v1/healthz")
        assert res.status_code == 200
        body = res.json()
        assert body["status"] == "ok"
        assert body["engine"] == "postgis"
        assert body["sources"]["afcd"] == 157
        assert body["sources"]["osm"] >= 45
        assert body["countryCount"] >= 1
        assert body["regionCount"] == 34


def test_regions_taxonomy_endpoint():
    with TestClient(app) as client:
        res = client.get("/api/v1/regions")
        assert res.status_code == 200
        body = res.json()
        assert any(c["code"] == "CN" and c["regionCount"] == 34 for c in body["countries"])
        regions = {r["region"]: r["count"] for r in body["regions"]}
        # 4 Municipalities + HK/MO/TW peer-level with all provinces
        for peer in ("北京", "天津", "上海", "重庆", "香港", "澳门", "台湾", "云南", "四川", "西藏", "新疆", "黑龙江", "海南", "宁夏", "贵州"):
            assert regions.get(peer, 0) >= 1, f"Missing routes in region: {peer}"
        assert regions["香港"] == 157


def test_country_region_city_filtering_and_balanced_diversity():
    with TestClient(app) as client:
        # Balanced recommend order on page 1 must showcase >= 25 distinct regions, not 40 HK trails
        top = client.get("/api/v1/routes", params={"sort": "recommend", "limit": 34})
        assert top.status_code == 200
        top_body = top.json()
        distinct_regions = {item["adminRegion"] for item in top_body["items"]}
        assert len(distinct_regions) >= 28, f"Expected diverse regions on page 1, got {len(distinct_regions)}"

        # Filter Hong Kong -> drill down into sub-district 港岛
        hk = client.get("/api/v1/routes", params={"country": "CN", "region": "香港", "city": "港岛", "limit": 50})
        assert hk.status_code == 200
        hk_body = hk.json()
        assert hk_body["total"] >= 25
        assert all(item["adminRegion"] == "香港" and item["city"] == "港岛" for item in hk_body["items"])

        # Filter Taiwan (peer-level with provinces & municipalities)
        tw = client.get("/api/v1/routes", params={"region": "台湾"})
        assert tw.status_code == 200
        assert tw.json()["total"] >= 3
        assert all(item["adminRegion"] == "台湾" for item in tw.json()["items"])

        # Filter Macau
        mo = client.get("/api/v1/routes", params={"region": "澳门"})
        assert mo.status_code == 200
        assert mo.json()["total"] >= 2


def test_list_routes_trigram_simplified_and_traditional():
    with TestClient(app) as client:
        r1 = client.get("/api/v1/routes", params={"q": "大潭郊游径"})
        assert r1.status_code == 200
        assert "hk-cty_1" in [item["id"] for item in r1.json()["items"]]

        r2 = client.get("/api/v1/routes", params={"q": "大潭郊遊徑"})
        assert r2.status_code == 200
        assert "hk-cty_1" in [item["id"] for item in r2.json()["items"]]


def test_list_routes_spatial_bbox_gist():
    with TestClient(app) as client:
        res = client.get("/api/v1/routes", params={"bbox": "114.18,22.24,114.22,22.27"})
        assert res.status_code == 200
        body = res.json()
        assert body["total"] >= 1
        assert any(item["id"] == "hk-cty_1" for item in body["items"])
        assert all(item["adminRegion"] == "香港" for item in body["items"])


def test_list_routes_filters_and_sorting():
    with TestClient(app) as client:
        res = client.get("/api/v1/routes", params={"source": "osm", "sort": "gain", "limit": 20})
        assert res.status_code == 200
        items = res.json()["items"]
        assert len(items) == 20
        gains = [item["gain"] for item in items if item["gain"] is not None]
        assert gains == sorted(gains, reverse=True)
        assert all(item["elevationSource"] for item in items)


def test_nearby_postgis_geography():
    with TestClient(app) as client:
        res = client.get("/api/v1/routes/nearby", params={"lng": 114.1975, "lat": 22.2577, "radius_km": 5, "limit": 10})
        assert res.status_code == 200
        items = res.json()["items"]
        assert len(items) >= 2
        assert any(item["id"] == "hk-cty_1" and item["distanceFromPointKm"] < 0.5 for item in items)
        dists = [item["distanceFromPointKm"] for item in items]
        assert dists == sorted(dists)


def test_osm_route_detail_and_3d_track():
    with TestClient(app) as client:
        detail = client.get("/api/v1/routes/wugongshan")
        assert detail.status_code == 200
        body = detail.json()
        assert body["source"] == "osm"
        assert body["country"] == "中国"
        assert body["adminRegion"] == "江西"
        assert body["gain"] > 1000
        assert len(body["bannerPhotos"]) >= 1

        track = client.get("/api/v1/routes/wugongshan/track", params={"detail": "full"})
        assert track.status_code == 200
        geom = track.json()["geometry"]
        assert geom["type"] == "MultiLineString"
        assert len(geom["coordinates"]) >= 1
        assert len(geom["coordinates"][0][0]) == 3
