#!/usr/bin/env bash
# 行迹 WalkEarth — 上传 Vite 生产构建产物到自有阿里云服务器
# 用法：
#   ALIYUN_HOST=1.2.3.4 ALIYUN_USER=root ALIYUN_PATH=/var/www/walkearth \
#     TMAP_KEY=你的腾讯位置服务Key bash deploy-to-aliyun.sh
#
# TMAP_KEY 可选：设置后会在临时构建目录里把 SDK 地址改为
# https://map.qq.com/api/gljs?v=1.exp&key=<TMAP_KEY>。
# 仓库内源码与 dist/index.html 始终保持无 Key。
# 腾讯位置服务开放平台需为 Key 配置 Referer 白名单（如 yueyaogu.top、*.yueyaogu.top）。

set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

: "${ALIYUN_HOST:?请设置 ALIYUN_HOST，例如 1.2.3.4}"
: "${ALIYUN_USER:?请设置 ALIYUN_USER，例如 deploy（不推荐长期使用 root）}"
: "${ALIYUN_PATH:?请设置 ALIYUN_PATH，例如 /var/www/walkearth}"
ALIYUN_PORT="${ALIYUN_PORT:-22}"

if command -v npm >/dev/null 2>&1 && [ -f "$HERE/package.json" ]; then
  echo "==> 执行 Vite 生产构建 (npm run build)"
  (cd "$HERE" && npm run build)
fi

echo "==> 校验 dist/ 构建产物"
test -f "$HERE/dist/index.html" || { echo "缺少 dist/index.html，请先运行 npm run build"; exit 1; }
test -d "$HERE/dist/assets" || { echo "缺少 dist/assets 目录"; exit 1; }

BUILD_DIR="$(mktemp -d)"
trap 'rm -rf "$BUILD_DIR"' EXIT
cp "$HERE/dist/index.html" "$BUILD_DIR/index.html"
cp -r "$HERE/dist/assets" "$BUILD_DIR/assets"

if [ -n "${TMAP_KEY:-}" ]; then
  echo "==> 注入生产腾讯地图 Key"
  python3 - "$BUILD_DIR/index.html" "$TMAP_KEY" <<'PY'
import re, sys
from urllib.parse import urlencode
path, key = sys.argv[1], sys.argv[2]
s = open(path, encoding='utf-8').read()
s = re.sub(r'\s*<script type="text/javascript">\s*window\._TMapSecurityConfig[\s\S]*?</script>', '', s, count=1)
query = urlencode({"v": "1.exp", "key": key}).replace("&", "&amp;")
s = s.replace('src="https://map.qq.com/api/gljs?v=1.exp"', f'src="https://map.qq.com/api/gljs?{query}"', 1)
open(path, 'w', encoding='utf-8').write(s)
PY
else
  echo "==> 未提供 TMAP_KEY：上线后地图将降级为 SVG 示意图"
fi

if command -v rsync >/dev/null 2>&1; then
  echo "==> 使用 rsync 上传"
  rsync -avz --delete -e "ssh -p ${ALIYUN_PORT}" \
    "$BUILD_DIR/index.html" "$BUILD_DIR/assets" \
    "${ALIYUN_USER}@${ALIYUN_HOST}:${ALIYUN_PATH}/"
else
  echo "==> rsync 不可用，改用 scp"
  ssh -p "${ALIYUN_PORT}" "${ALIYUN_USER}@${ALIYUN_HOST}" "mkdir -p '${ALIYUN_PATH}'"
  scp -P "${ALIYUN_PORT}" -r "$BUILD_DIR/index.html" "$BUILD_DIR/assets" \
    "${ALIYUN_USER}@${ALIYUN_HOST}:${ALIYUN_PATH}/"
fi

echo "==> 上传完成"
echo "    访问地址示例：https://yueyaogu.top/walkearth/"
