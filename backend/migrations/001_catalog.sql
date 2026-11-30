CREATE EXTENSION IF NOT EXISTS postgis;

CREATE TABLE wg_route (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    public_id text UNIQUE NOT NULL,
    source text NOT NULL,
    source_route_id text NOT NULL,
    name text NOT NULL,
    city text NOT NULL,
    difficulty text NOT NULL,
    search_text text NOT NULL,
    details jsonb NOT NULL,
    published boolean NOT NULL DEFAULT false,
    UNIQUE (source, source_route_id)
);

CREATE TABLE wg_route_track (
    route_id bigint NOT NULL REFERENCES wg_route(id),
    version integer NOT NULL CHECK (version > 0),
    input_crs text NOT NULL,
    sha256 text NOT NULL,
    point_count integer NOT NULL CHECK (point_count >= 2),
    original_key text NOT NULL,
    download_keys jsonb NOT NULL,
    preview geometry(MultiLineString, 4326) NOT NULL,
    PRIMARY KEY (route_id, version),
    UNIQUE (route_id, sha256)
);

CREATE TABLE wg_media_asset (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    original_key text NOT NULL,
    sha256 text UNIQUE NOT NULL,
    author text NOT NULL,
    source_url text NOT NULL,
    license_url text NOT NULL,
    changes text NOT NULL,
    approved boolean NOT NULL DEFAULT false
);

CREATE TABLE wg_media_variant (
    media_asset_id bigint NOT NULL REFERENCES wg_media_asset(id),
    width integer NOT NULL CHECK (width > 0),
    height integer NOT NULL CHECK (height > 0),
    object_key text UNIQUE NOT NULL,
    PRIMARY KEY (media_asset_id, width)
);

CREATE TABLE wg_route_media (
    route_id bigint NOT NULL REFERENCES wg_route(id),
    media_asset_id bigint NOT NULL REFERENCES wg_media_asset(id),
    sort_order integer NOT NULL CHECK (sort_order >= 0),
    alt text NOT NULL,
    caption text NOT NULL,
    location_match text NOT NULL CHECK (location_match IN ('trailhead', 'along_route', 'nearby')),
    published boolean NOT NULL DEFAULT false,
    PRIMARY KEY (route_id, media_asset_id)
);

CREATE INDEX wg_route_city_cursor ON wg_route (city, public_id) WHERE published;
CREATE INDEX wg_route_cursor ON wg_route (public_id) WHERE published;
CREATE INDEX wg_route_media_order ON wg_route_media (route_id, sort_order) WHERE published;
CREATE INDEX wg_route_track_preview ON wg_route_track USING gist (preview);
