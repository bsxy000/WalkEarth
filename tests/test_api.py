"""FastAPI + PostGIS global & China 34-region spatial, taxonomy, and catalog contract tests."""
from fastapi.testclient import TestClient

from backend.app import app


def test_healthz_covers_global_countries_and_all_34_china_regions():
    with TestClient(app) as client:
        res = client.get("/api/v1/healthz")
        assert res.status_code == 200
        body = res.json()
        assert body["status"] == "ok"
        assert body["engine"] == "postgis"
        assert body["sources"]["afcd"] == 157
        assert body["sources"]["osm"] >= 110
        assert body["countryCount"] >= 8
        assert body["regionCount"] >= 45


def test_regions_taxonomy_all_34_china_regions_at_least_3_and_overseas():
    with TestClient(app) as client:
        res = client.get("/api/v1/regions")
        assert res.status_code == 200
        body = res.json()
        countries = {c["code"]: c for c in body["countries"]}
        for code in ("CN", "JP", "NP", "CH", "FR", "NZ", "US", "NO"):
            assert code in countries, f"Missing country: {code}"
        assert countries["CN"]["regionCount"] == 34

        cn_regions = {r["region"]: r["count"] for r in body["regions"] if r["countryCode"] == "CN"}
        assert len(cn_regions) == 34
        sparse = {reg: cnt for reg, cnt in cn_regions.items() if cnt < 3}
        assert not sparse, f"Found Chinese provinces/regions with < 3 routes: {sparse}"


def test_country_region_city_filtering_and_balanced_diversity():
    with TestClient(app) as client:
        # Global balanced recommend order must showcase diverse regions/countries on page 1
        top = client.get("/api/v1/routes", params={"sort": "recommend", "limit": 48})
        assert top.status_code == 200
        top_body = top.json()
        distinct_regions = {item["adminRegion"] for item in top_body["items"]}
        distinct_countries = {item["countryCode"] for item in top_body["items"]}
        assert len(distinct_regions) >= 35
        assert len(distinct_countries) >= 5

        # Filter Japan -> verifies international routing
        jp = client.get("/api/v1/routes", params={"country": "JP"})
        assert jp.status_code == 200
        assert jp.json()["total"] >= 4
        assert all(item["countryCode"] == "JP" for item in jp.json()["items"])

        # Filter Hong Kong -> drill down into sub-district 港岛
        hk = client.get("/api/v1/routes", params={"country": "CN", "region": "香港", "city": "港岛", "limit": 50})
        assert hk.status_code == 200
        hk_body = hk.json()
        assert hk_body["total"] >= 25
        assert all(item["adminRegion"] == "香港" and item["city"] == "港岛" for item in hk_body["items"])

        # Filter Taiwan & Macau (peer-level with provinces & municipalities)
        for peer, min_cnt in (("台湾", 3), ("澳门", 3), ("北京", 3), ("天津", 3), ("上海", 3), ("重庆", 3)):
            r = client.get("/api/v1/routes", params={"country": "CN", "region": peer})
            assert r.status_code == 200
            assert r.json()["total"] >= min_cnt, f"{peer} total={r.json()['total']}"


def test_list_routes_trigram_simplified_and_traditional():
    with TestClient(app) as client:
        r1 = client.get("/api/v1/routes", params={"q": "大潭郊游径"})
        assert r1.status_code == 200
        assert "hk-cty_1" in [item["id"] for item in r1.json()["items"]]

        r2 = client.get("/api/v1/routes", params={"q": "富士山"})
        assert r2.status_code == 200
        assert "jp-fuji-yoshida" in [item["id"] for item in r2.json()["items"]]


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


def test_overseas_and_domestic_osm_route_detail_3d_track():
    with TestClient(app) as client:
        for route_id, expected_cc in (("wugongshan", "CN"), ("jp-fuji-yoshida", "JP"), ("ch-matterhorn-glacier", "CH")):
            detail = client.get(f"/api/v1/routes/{route_id}")
            assert detail.status_code == 200
            body = detail.json()
            assert body["source"] == "osm"
            assert body["countryCode"] == expected_cc
            assert body["elevationSource"]

            track = client.get(f"/api/v1/routes/{route_id}/track", params={"detail": "full"})
            assert track.status_code == 200
            geom = track.json()["geometry"]
            assert geom["type"] == "MultiLineString"
            assert len(geom["coordinates"][0][0]) == 3
