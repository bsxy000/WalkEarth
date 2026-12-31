#!/usr/bin/env bash
# Run as root on the Debian origin from an unpacked API release.
set -euo pipefail

app=/opt/walkearth-api
data=/var/lib/walkearth-api
reader=walkearth-api
release=$PWD

getent passwd "$reader" >/dev/null ||
    useradd --system --user-group --home-dir "$app" --no-create-home --shell /usr/sbin/nologin "$reader"
install -d -m 0755 "$app"
cp -a backend dist assets tools launch-seed.json "$app/"
python3 -m venv "$app/.venv"
"$app/.venv/bin/pip" install --disable-pip-version-check -r "$app/backend/requirements.txt"

systemctl start postgresql
install -d -o postgres -g postgres -m 0755 "$data" "$data/public"
install -d -o postgres -g postgres -m 0700 "$data/private"
if ! runuser -u postgres -- psql -XAtc "SELECT 1 FROM pg_database WHERE datname = 'walkearth'" | grep -qx 1; then
    runuser -u postgres -- createdb --encoding=UTF8 --template=template0 --locale=C walkearth
fi
if ! runuser -u postgres -- psql -XAt -d walkearth -c "SHOW server_encoding" | grep -qx UTF8; then
    echo "The WalkEarth database must use UTF8." >&2
    exit 1
fi

cd "$app"
runuser -u postgres -- env WALKEARTH_DATA="$data" DATABASE_URL="dbname=walkearth host=/var/run/postgresql" \
    "$app/.venv/bin/python" -m backend.import_lanzhou launch-seed.json
runuser -u postgres -- env WALKEARTH_DATA="$data" DATABASE_URL="dbname=walkearth host=/var/run/postgresql" \
    "$app/.venv/bin/python" -m backend.import_catalog --all-afcd
if [ -f "$app/assets/tracks/osm/catalog.json" ]; then
    runuser -u postgres -- env WALKEARTH_DATA="$data" DATABASE_URL="dbname=walkearth host=/var/run/postgresql" \
        "$app/.venv/bin/python" "$app/tools/import_osm_routes.py" --from-local
fi

runuser -u postgres -- psql -X -v ON_ERROR_STOP=1 -d walkearth <<'SQL'
DO $$
BEGIN
    IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'walkearth-api') THEN
        CREATE ROLE "walkearth-api" LOGIN;
    END IF;
END
$$;
GRANT CONNECT ON DATABASE walkearth TO "walkearth-api";
GRANT USAGE ON SCHEMA public TO "walkearth-api";
GRANT SELECT ON wg_route, wg_route_track, wg_media_asset, wg_media_variant, wg_route_media TO "walkearth-api";
SQL

install -m 0644 "$release/tools/walkearth-api.service" /etc/systemd/system/walkearth-api.service
systemctl daemon-reload
systemctl enable walkearth-api
systemctl restart walkearth-api
curl --retry 8 --retry-connrefused --retry-delay 1 -fsS \
    http://127.0.0.1:8011/api/v1/routes/lanzhou-easy | python3 -c '
import json, sys
route = json.load(sys.stdin)
assert route["id"] == "lanzhou-easy" and len(route["bannerPhotos"]) >= 3
print("WALKEARTH_API_READY", route["pointCount"], len(route["bannerPhotos"]))
'
