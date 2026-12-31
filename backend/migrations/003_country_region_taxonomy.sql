-- Phase 3: Global Country -> First-Level Admin Region (4 Municipalities & HK/MO/TW peer-level with Provinces) -> City Taxonomy
ALTER TABLE wg_route
    ADD COLUMN IF NOT EXISTS country_code text NOT NULL DEFAULT 'CN',
    ADD COLUMN IF NOT EXISTS country text NOT NULL DEFAULT '中国',
    ADD COLUMN IF NOT EXISTS admin_region text NOT NULL DEFAULT '';

-- Backfill Hong Kong AFCD trails cleanly under country='中国', admin_region='香港', city=sub-district
UPDATE wg_route
SET
    country_code = 'CN',
    country = '中国',
    admin_region = '香港',
    city = CASE
        WHEN details->>'location' LIKE '%香港島%' OR details->>'location' LIKE '%港岛%' THEN '港岛'
        WHEN details->>'location' LIKE '%西貢%' OR details->>'location' LIKE '%西贡%' THEN '西贡'
        WHEN details->>'location' LIKE '%大嶼山%' OR details->>'location' LIKE '%大屿山%' THEN '大屿山'
        WHEN details->>'location' LIKE '%新界北%' THEN '新界北'
        WHEN details->>'location' LIKE '%新界中%' THEN '新界中'
        WHEN details->>'location' LIKE '%新界西%' THEN '新界西'
        ELSE '香港'
    END
WHERE source = 'afcd';

-- Backfill all non-AFCD routes (OSM, demo, custom)
UPDATE wg_route
SET
    country_code = COALESCE(NULLIF(details->>'countryCode', ''), 'CN'),
    country = COALESCE(NULLIF(details->>'country', ''), '中国'),
    admin_region = CASE
        WHEN COALESCE(NULLIF(details->>'adminRegion', ''), NULLIF(details->>'province', ''), city) IN ('中国香港', '香港特别行政区', '香港') THEN '香港'
        WHEN COALESCE(NULLIF(details->>'adminRegion', ''), NULLIF(details->>'province', ''), city) IN ('中国澳门', '澳门特别行政区', '澳门') THEN '澳门'
        WHEN COALESCE(NULLIF(details->>'adminRegion', ''), NULLIF(details->>'province', ''), city) IN ('中国台湾', '台湾省', '台湾') THEN '台湾'
        WHEN COALESCE(NULLIF(details->>'adminRegion', ''), NULLIF(details->>'province', ''), city) IN ('北京市', '北京') THEN '北京'
        WHEN COALESCE(NULLIF(details->>'adminRegion', ''), NULLIF(details->>'province', ''), city) IN ('上海市', '上海') THEN '上海'
        WHEN COALESCE(NULLIF(details->>'adminRegion', ''), NULLIF(details->>'province', ''), city) IN ('天津市', '天津') THEN '天津'
        WHEN COALESCE(NULLIF(details->>'adminRegion', ''), NULLIF(details->>'province', ''), city) IN ('重庆市', '重庆') THEN '重庆'
        ELSE COALESCE(NULLIF(details->>'adminRegion', ''), NULLIF(details->>'province', ''), city)
    END
WHERE source <> 'afcd';

-- Composite indexes for fast hierarchical Country -> Admin Region -> City filtering and faceting
CREATE INDEX IF NOT EXISTS wg_route_pub_country_region
    ON wg_route (country_code, admin_region, city) WHERE published;

CREATE INDEX IF NOT EXISTS wg_route_pub_region
    ON wg_route (admin_region) WHERE published;
