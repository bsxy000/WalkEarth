#!/usr/bin/env bash
# ============================================================
# WalkEarth Phase 2 平滑升级脚本（Debian VPS + Cloudflare + Nginx）
# 用法（将 3 个文件上传到服务器 /tmp/walkearth-release/ 后以 root 运行）：
#   bash /tmp/walkearth-release/upgrade-vps-phase2.sh
# ============================================================
set -euo pipefail
export PYTHONUTF8=1
export PYTHONIOENCODING=utf-8

STAGE="${1:-/tmp/walkearth-release}"
WEB_DIR="/var/www/walkearth"
API_DIR="/opt/walkearth-api"
DATA_DIR="/var/lib/walkearth-api"
BACKUP_DIR="/root/walkearth-backup-$(date +%Y%m%d-%H%M%S)"

echo "==> [1/6] 校验上传文件 ($STAGE)"
test -f "$STAGE/walkearth-web.tar.gz" || { echo "缺少 $STAGE/walkearth-web.tar.gz"; exit 1; }
test -f "$STAGE/walkearth-api.tar.gz" || { echo "缺少 $STAGE/walkearth-api.tar.gz"; exit 1; }

echo "==> [2/6] 自动备份现有线上文件 -> $BACKUP_DIR"
mkdir -p "$BACKUP_DIR"
[ -d "$WEB_DIR" ] && cp -a "$WEB_DIR" "$BACKUP_DIR/web"
[ -d "$API_DIR/backend" ] && cp -a "$API_DIR/backend" "$BACKUP_DIR/backend"

echo "==> [3/6] 原子替换前端静态站点 -> ${WEB_DIR} (自动保留线上现有腾讯地图 Key)"
WEB_TMP="$(mktemp -d)"
trap 'rm -rf "$WEB_TMP"' EXIT
tar -xzf "$STAGE/walkearth-web.tar.gz" -C "$WEB_TMP"
test -f "$WEB_TMP/index.html" && test -d "$WEB_TMP/assets"

# 若新包 index.html 为无 Key 占位，则自动继承线上现有 /var/www/walkearth/index.html 中已生效的生产 Key
python3 - "$WEB_TMP/index.html" "$WEB_DIR/index.html" <<'PY'
import re, sys
from pathlib import Path

new_p, old_p = Path(sys.argv[1]), Path(sys.argv[2])
new_html = new_p.read_text(encoding="utf-8")
placeholder = 'src="https://map.qq.com/api/gljs?v=1.exp"'
if placeholder in new_html and old_p.is_file():
    old_html = old_p.read_text(encoding="utf-8", errors="ignore")
    m = re.search(r'https://map\.qq\.com/api/gljs\?v=1\.exp(?:&amp;|&)key=([A-Za-z0-9-]{20,})', old_html)
    if m:
        key = m.group(1)
        new_html = new_html.replace(placeholder, f'src="https://map.qq.com/api/gljs?v=1.exp&amp;key={key}"', 1)
        new_p.write_text(new_html, encoding="utf-8")
        print(f"==> 已自动继承线上现有腾讯地图生产 Key（长度 {len(key)} 位）")
    else:
        print("WARN: 线上旧 index.html 中未检测到有效腾讯地图 Key，国内底图将回退地形图")
elif re.search(r'https://map\.qq\.com/api/gljs\?v=1\.exp(?:&amp;|&)key=[A-Za-z0-9-]{20,}', new_html):
    print("==> 新发布包已内置有效腾讯地图生产 Key")
else:
    print("WARN: 当前 index.html 未检测到有效腾讯地图 Key，请确认是否需要注入")
PY

mkdir -p "$WEB_DIR"
rm -rf "$WEB_DIR/assets"
cp -a "$WEB_TMP/index.html" "$WEB_DIR/index.html"
cp -a "$WEB_TMP/assets" "$WEB_DIR/assets"
chown -R www-data:www-data "$WEB_DIR" 2>/dev/null || chmod -R a+rX "$WEB_DIR"

echo "==> [4/6] 更新后端代码与路线数据 -> ${API_DIR} (保留 .venv)"
mkdir -p "$API_DIR"
rm -rf "$API_DIR/backend" "$API_DIR/dist" "$API_DIR/assets" "$API_DIR/tools"
tar -xzf "$STAGE/walkearth-api.tar.gz" -C "$API_DIR"
chmod -R a+rX "$API_DIR"

if [ ! -x "$API_DIR/.venv/bin/python" ]; then
  echo "==> 未检测到虚拟环境，创建 $API_DIR/.venv"
  python3 -m venv "$API_DIR/.venv"
  "$API_DIR/.venv/bin/pip" install --disable-pip-version-check -r "$API_DIR/backend/requirements.txt"
fi

echo "==> [5/6] 执行 PostGIS 数据库迁移（002/003 全球三级行政区）与离线路线同步"
cd "$API_DIR"
if [ -f "$API_DIR/launch-seed.json" ]; then
  runuser -u postgres -- env PYTHONUTF8=1 PYTHONIOENCODING=utf-8 WALKEARTH_DATA="$DATA_DIR" DATABASE_URL="dbname=walkearth host=/var/run/postgresql" \
    "$API_DIR/.venv/bin/python" -m backend.import_lanzhou "$API_DIR/launch-seed.json"
fi
runuser -u postgres -- env PYTHONUTF8=1 PYTHONIOENCODING=utf-8 WALKEARTH_DATA="$DATA_DIR" DATABASE_URL="dbname=walkearth host=/var/run/postgresql" \
  "$API_DIR/.venv/bin/python" -m backend.import_catalog --all-afcd
runuser -u postgres -- env PYTHONUTF8=1 PYTHONIOENCODING=utf-8 WALKEARTH_DATA="$DATA_DIR" DATABASE_URL="dbname=walkearth host=/var/run/postgresql" \
  "$API_DIR/.venv/bin/python" "$API_DIR/tools/import_osm_routes.py" --from-local

# 确保 walkearth-api 账号拥有最新表权限与静态文件可读权限
runuser -u postgres -- psql -X -v ON_ERROR_STOP=1 -d walkearth <<'SQL'
GRANT CONNECT ON DATABASE walkearth TO "walkearth-api";
GRANT USAGE ON SCHEMA public TO "walkearth-api";
GRANT SELECT ON wg_route, wg_route_track, wg_media_asset, wg_media_variant, wg_route_media TO "walkearth-api";
SQL
chmod -R a+rX "$DATA_DIR/public"

echo "==> [6/6] 重启 walkearth-api 服务并执行线上接口自检"
systemctl restart walkearth-api
sleep 3
systemctl is-active --quiet walkearth-api

curl --retry 8 --retry-connrefused --retry-delay 1 -fsS \
  http://127.0.0.1:8011/api/v1/healthz | "$API_DIR/.venv/bin/python" -c '
import json, sys
h = json.load(sys.stdin)
assert h["status"] == "ok", h
assert h["sources"].get("afcd", 0) >= 157, h
assert h["sources"].get("osm", 0) >= 110, h
assert h.get("countryCount", 0) >= 8, h
assert h.get("regionCount", 0) >= 45, h
print("HEALTHZ OK:", h["sources"], "countries:", h.get("countryCount"), "regions:", h.get("regionCount"))
'

curl -fsS "http://127.0.0.1:8011/api/v1/routes/wugongshan" | "$API_DIR/.venv/bin/python" -c '
import json, sys
r = json.load(sys.stdin)
assert r["id"] == "wugongshan" and r["gain"] > 2000 and r["elevationSource"], r
print("DOMESTIC OSM+DEM OK:", r["name"], r["distance"], "km, +", r["gain"], "m")
'

curl -fsS "http://127.0.0.1:8011/api/v1/routes/jp-fuji-yoshida" | "$API_DIR/.venv/bin/python" -c '
import json, sys
r = json.load(sys.stdin)
assert r["id"] == "jp-fuji-yoshida" and r["countryCode"] == "JP" and r["gain"] > 1200, r
print("OVERSEAS OSM+DEM OK:", r["name"], r["distance"], "km, +", r["gain"], "m")
'

curl -fsS "http://127.0.0.1:8011/api/v1/routes/nearby?lng=114.1975&lat=22.2577&radius_km=30&limit=5" | "$API_DIR/.venv/bin/python" -c '
import json, sys
res = json.load(sys.stdin)
assert len(res["items"]) >= 5, res
print("POSTGIS NEARBY OK:", len(res["items"]), "items")
'

echo ""
echo "============================================================"
echo "SUCCESS! WalkEarth 全球版（8 国 · 49 地区 · 274 条路线）已成功部署并通过自检！"
echo "备份目录：$BACKUP_DIR"
echo "外网访问验证：https://yueyaogu.top/walkearth/index.html#/search"
echo "============================================================"
