#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Generate Netcatty / SFTP-ready production archives under backend/.data/deploy-bundle/.

Usage (PowerShell):
  $env:TMAP_KEY="你的生产腾讯地图Key"
  python tools/build-deploy.py

Outputs (all under backend/.data/deploy-bundle/, gitignored):
  1. walkearth-web.tar.gz       -> Extract to /var/www/walkearth/ (Vite dist + production TMAP_KEY)
  2. walkearth-api.tar.gz       -> Extract to /opt/walkearth-api/ (FastAPI v2 + DEM/OSM data + migrations)
  3. upgrade-vps-phase2.sh      -> Upload alongside the two tarballs to /tmp/ and run as root via SSH
  4. index.html & assets/       -> Unfolded web files (for quick inspection)
"""

import json
import os
import shutil
import subprocess
import sys
import tarfile
from pathlib import Path
from urllib.parse import urlencode

ROOT = Path(__file__).resolve().parents[1]
DIST = ROOT / "dist"
OUT = ROOT / "backend" / ".data" / "deploy-bundle"

API_EXCLUDE_DIRS = {".venv", ".data", "__pycache__", ".pytest_cache", "kml-output", "node_modules"}


def tar_filter_unix(tarinfo: tarfile.TarInfo) -> tarfile.TarInfo:
    """Normalize tar permissions cleanly for Linux VPS extraction."""
    tarinfo.uid = 0
    tarinfo.gid = 0
    tarinfo.uname = "root"
    tarinfo.gname = "root"
    if tarinfo.isdir():
        tarinfo.mode = 0o755
    elif tarinfo.name.endswith(".sh"):
        tarinfo.mode = 0o755
    else:
        tarinfo.mode = 0o644
    return tarinfo


def add_path_filtered(tf: tarfile.TarFile, src: Path, arc_prefix: str):
    if src.is_file():
        tf.add(src, arcname=arc_prefix, filter=tar_filter_unix)
        return
    for root, dirs, files in os.walk(src):
        root_p = Path(root)
        # Prune ignored directories
        dirs[:] = [
            d for d in sorted(dirs)
            if d not in API_EXCLUDE_DIRS and not (root_p.name == "kml-input" and d != "")
        ]
        rel_dir = root_p.relative_to(src)
        for fname in sorted(files):
            if fname.endswith((".pyc", ".pyo", ".key", ".pem", ".log")):
                continue
            if root_p.name == "kml-input" and fname != "README.md":
                continue
            fpath = root_p / fname
            arcname = f"{arc_prefix}/{(rel_dir / fname).as_posix()}" if str(rel_dir) != "." else f"{arc_prefix}/{fname}"
            tf.add(fpath, arcname=arcname, filter=tar_filter_unix)


def build_api_tarball(dest_path: Path):
    with tarfile.open(dest_path, "w:gz", compresslevel=6) as tf:
        for folder in ("backend", "dist", "assets", "tools"):
            src = ROOT / folder
            if src.exists():
                add_path_filtered(tf, src, folder)
        seed = ROOT / "launch-seed.json"
        if seed.is_file():
            tf.add(seed, arcname="launch-seed.json", filter=tar_filter_unix)


def main():
    keep_server_key = "--keep-server-key" in sys.argv
    key = os.environ.get("TMAP_KEY", "").strip()
    if not keep_server_key and (not key or not key.isascii() or ("Key" in key and len(key) < 20)):
        raise SystemExit(
            "请先通过环境变量提供真实的生产 Key（形如 XXXXX-XXXXX-XXXXX-XXXXX-XXXXX-XXXXX），或传入 --keep-server-key 自动沿用服务器现有线上 Key。\n"
            '  PowerShell 示例：$env:TMAP_KEY="你的真实生产Key"; python tools/build-deploy.py\n'
            "  或自动继承线上 Key：python tools/build-deploy.py --keep-server-key"
        )

    if "--skip-build" not in sys.argv:
        npm_cmd = "npm.cmd" if os.name == "nt" else "npm"
        res = subprocess.run([npm_cmd, "run", "build"], cwd=str(ROOT), check=False)
        if res.returncode != 0:
            raise SystemExit(f"Vite 构建失败（exit {res.returncode}）")

    src_index = DIST / "index.html"
    src_assets = DIST / "assets"
    if not src_index.is_file() or not src_assets.is_dir():
        raise SystemExit("缺少 dist/index.html 或 dist/assets/，请先执行 npm run build")

    html = src_index.read_text(encoding="utf-8")
    target = 'src="https://map.qq.com/api/gljs?v=1.exp"'
    if target not in html:
        raise SystemExit("dist/index.html 中未找到标准的腾讯地图 SDK 占位标签")
    if key and not keep_server_key:
        query = urlencode({"v": "1.exp", "key": key}).replace("&", "&amp;")
        html = html.replace(target, f'src="https://map.qq.com/api/gljs?{query}"', 1)

    if OUT.exists():
        shutil.rmtree(OUT)
    OUT.mkdir(parents=True, exist_ok=True)
    (OUT / "index.html").write_text(html, encoding="utf-8")
    shutil.copytree(src_assets, OUT / "assets")

    # 1. Build walkearth-web.tar.gz (production frontend; carries TMAP_KEY or inherits server live key)
    web_tar = OUT / "walkearth-web.tar.gz"
    with tarfile.open(web_tar, "w:gz", compresslevel=6) as tf:
        tf.add(OUT / "index.html", arcname="index.html", filter=tar_filter_unix)
        add_path_filtered(tf, OUT / "assets", "assets")

    # 2. Build walkearth-api.tar.gz (PostGIS v2/v3 backend + DEM/OSM routes + migrations)
    api_tar = OUT / "walkearth-api.tar.gz"
    build_api_tarball(api_tar)

    # 3. Copy LF-normalized upgrade script right into the deploy bundle
    upgrade_src = ROOT / "tools" / "upgrade-vps-phase2.sh"
    if upgrade_src.is_file():
        script_text = upgrade_src.read_text(encoding="utf-8").replace("\r\n", "\n")
        (OUT / "upgrade-vps-phase2.sh").write_bytes(script_text.encode("utf-8"))

    osm_count = 0
    osm_cat = ROOT / "assets" / "tracks" / "osm" / "catalog.json"
    if osm_cat.is_file():
        try:
            osm_count = len(json.loads(osm_cat.read_text(encoding="utf-8")))
        except Exception:
            osm_count = 0

    web_mb = web_tar.stat().st_size / (1024 * 1024)
    api_mb = api_tar.stat().st_size / (1024 * 1024)
    key_desc = "保留无 Key 占位，升级脚本自动继承线上现有生产 Key" if keep_server_key else "已注入线上 TMAP_KEY"
    print(f"OK: Netcatty 线上发布包已生成至：\n  {OUT}")
    print(f"  - walkearth-web.tar.gz    ({web_mb:.2f} MB) -> 前端 Vite 产物（{key_desc}）")
    print(f"  - walkearth-api.tar.gz    ({api_mb:.2f} MB) -> 后端 PostGIS + 157 AFCD DEM + {osm_count} 全球/国内 OSM 路线")
    print(f"  - upgrade-vps-phase2.sh   -> VPS 一键平滑升级脚本（LF 换行，含自动备份、Key 继承与全链路自检）")


if __name__ == "__main__":
    main()
