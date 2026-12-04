#!/usr/bin/env bash
# 行迹 WalkEarth — 上传到自有阿里云服务器
# 用法：
#   ALIYUN_HOST=1.2.3.4 ALIYUN_USER=root ALIYUN_PATH=/var/www/walkearth \
#     TMAP_KEY=你的腾讯位置服务Key bash deploy-to-aliyun.sh
#
# TMAP_KEY 可选：设置后会在临时构建目录里自动删除 WorkBuddy 本地代理配置块，
# 并把 SDK 地址改为 https://map.qq.com/api/gljs?v=1.exp&key=<TMAP_KEY>。
# 源码 index.html 不会被修改，WorkBuddy 预览仍可用。
# 腾讯位置服务开放平台需为 Key 配置 Referer 白名单（如 yueyaogu.top、*.yueyaogu.top）。

set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

# ALIYUN_USER 需由调用方提供。示例里常见 root，但更推荐使用权限受限的部署账号，
# 不要为了改默认值而在未确认环境的情况下改掉现有调用方式。
: "${ALIYUN_HOST:?请设置 ALIYUN_HOST，例如 1.2.3.4}"
: "${ALIYUN_USER:?请设置 ALIYUN_USER，例如 deploy（不推荐长期使用 root）}"
: "${ALIYUN_PATH:?请设置 ALIYUN_PATH，例如 /var/www/walkearth}"
ALIYUN_PORT="${ALIYUN_PORT:-22}"

echo "==> 校验本地文件"
test -f "$HERE/index.html" || { echo "缺少 index.html"; exit 1; }
test -d "$HERE/assets" || { echo "缺少 assets 目录"; exit 1; }

# 在临时目录构建上线版本，避免改动本地预览用的 index.html
BUILD_DIR="$(mktemp -d)"
trap 'rm -rf "$BUILD_DIR"' EXIT
cp "$HERE/index.html" "$BUILD_DIR/index.html"
cp -r "$HERE/assets" "$BUILD_DIR/assets"

if [ -n "${TMAP_KEY:-}" ]; then
  echo "==> 注入腾讯地图 Key，移除 WorkBuddy 本地代理占位符"
  python3 - "$BUILD_DIR/index.html" "$TMAP_KEY" <<'PY'
import re, sys
path, key = sys.argv[1], sys.argv[2]
s = open(path, encoding='utf-8').read()
s = re.sub(r'\s*<script type="text/javascript">\s*window\._TMapSecurityConfig[\s\S]*?</script>', '', s, count=1)
s = re.sub(r'(<script src="https://map\.qq\.com/api/gljs\?v=1\.exp)(?=["\'])', lambda m: m.group(1) + '&key=' + key, s, count=1)
open(path, 'w', encoding='utf-8').write(s)
PY
else
  echo "==> 未提供 TMAP_KEY：上线后地图将降级为 SVG 示意图"
fi

if command -v rsync >/dev/null 2>&1; then
  echo "==> 使用 rsync 上传"
  rsync -avz -e "ssh -p ${ALIYUN_PORT}" \
    "$BUILD_DIR/index.html" "$BUILD_DIR/assets" \
    "${ALIYUN_USER}@${ALIYUN_HOST}:${ALIYUN_PATH}/"
else
  echo "==> rsync 不可用，改用 scp"
  ssh -p "${ALIYUN_PORT}" "${ALIYUN_USER}@${ALIYUN_HOST}" "mkdir -p '${ALIYUN_PATH}'"
  scp -P "${ALIYUN_PORT}" -r "$BUILD_DIR/index.html" "$BUILD_DIR/assets" \
    "${ALIYUN_USER}@${ALIYUN_HOST}:${ALIYUN_PATH}/"
fi

echo "==> 上传完成"
echo "    访问地址示例：http://${ALIYUN_HOST}/index.html"
echo "    若使用 Nginx 静态服务，请将 root 指向 ${ALIYUN_PATH}，并配置 try_files 回退到 /index.html。"
