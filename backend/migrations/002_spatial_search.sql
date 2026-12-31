-- Phase 2: Spatial search, trigram full-text indexing, and numeric filter columns
CREATE EXTENSION IF NOT EXISTS pg_trgm;

ALTER TABLE wg_route
    ADD COLUMN IF NOT EXISTS distance_km double precision,
    ADD COLUMN IF NOT EXISTS gain_m integer,
    ADD COLUMN IF NOT EXISTS duration_h double precision,
    ADD COLUMN IF NOT EXISTS elevation_source text,
    ADD COLUMN IF NOT EXISTS updated_at timestamptz NOT NULL DEFAULT now();

-- Backfill structured numeric columns from existing JSONB details
UPDATE wg_route
SET
    distance_km = COALESCE(distance_km, NULLIF(details->>'distance', '')::double precision),
    gain_m = COALESCE(gain_m, NULLIF(details->>'gain', '')::integer),
    duration_h = COALESCE(duration_h, NULLIF(details->>'duration', '')::double precision),
    elevation_source = COALESCE(elevation_source, NULLIF(details->>'elevationSource', ''))
WHERE distance_km IS NULL
   OR (gain_m IS NULL AND NULLIF(details->>'gain', '') IS NOT NULL)
   OR (duration_h IS NULL AND NULLIF(details->>'duration', '') IS NOT NULL);

-- Keep a fast lookup index on latest track version per route
CREATE INDEX IF NOT EXISTS wg_route_track_latest ON wg_route_track (route_id, version DESC);

-- Accelerate substring / fuzzy Chinese & English search with pg_trgm GIN
CREATE INDEX IF NOT EXISTS wg_route_search_trgm ON wg_route USING gin (lower(search_text) gin_trgm_ops);

-- Accelerate common filter & sort predicates
CREATE INDEX IF NOT EXISTS wg_route_pub_source ON wg_route (source, distance_km) WHERE published;
CREATE INDEX IF NOT EXISTS wg_route_pub_distance ON wg_route (distance_km) WHERE published;
CREATE INDEX IF NOT EXISTS wg_route_pub_gain ON wg_route (gain_m) WHERE published AND gain_m IS NOT NULL;
