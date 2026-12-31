#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Build and validate the Vite production dist/ snapshot.

The publish source of truth is root index.html + src/ + assets/ (built via Vite).
The generated production dist/index.html keeps the keyless Tencent Map SDK tag
(https://map.qq.com/api/gljs?v=1.exp) and relative ./assets/ paths, and strips
the WorkBuddy local proxy block. A map key must never be written into tracked
files; inject it only in a temporary deploy build (tools/build-deploy.py or
deploy-to-aliyun.sh).
"""

import os
import subprocess
import sys
from html.parser import HTMLParser
from pathlib import Path
from urllib.parse import parse_qsl, urlsplit

ROOT = Path(__file__).resolve().parents[1]
DIST = ROOT / "dist"
DIST_INDEX = DIST / "index.html"
SDK_URL = "https://map.qq.com/api/gljs?v=1.exp"


class TencentSDKCheck(HTMLParser):
    found_keyless_sdk = False

    def handle_starttag(self, tag, attrs):
        if tag != "script":
            return
        for name, value in attrs:
            if name != "src" or not value:
                continue
            src = urlsplit(value)
            if src.hostname != "map.qq.com" or src.path.rstrip("/") != "/api/gljs":
                continue
            if any(key.lower() == "key" for key, _ in parse_qsl(src.query, keep_blank_values=True)):
                raise SystemExit("refusing to publish a Tencent Map SDK script with a key parameter")
            if value == SDK_URL:
                self.found_keyless_sdk = True


def validate_dist_index(text: str) -> str:
    if "_TMapSecurityConfig" in text:
        raise SystemExit("dist/index.html must not contain WorkBuddy _TMapSecurityConfig")
    sdk = TencentSDKCheck()
    sdk.feed(text)
    sdk.close()
    if not sdk.found_keyless_sdk:
        raise SystemExit("dist/index.html is missing the keyless Tencent Map SDK script")
    if 'href="./assets/' not in text or 'src="./assets/' not in text:
        raise SystemExit("dist/index.html must use relative ./assets/ paths")
    note = (
        "  <!-- 由 Vite + tools/publish-static.py 生成：无 WorkBuddy 代理，"
        "SDK 不含 Key。上线如需 Key，请用临时构建注入，不要把 Key 写入本文件。 -->\n"
    )
    if "<!-- 由 Vite + tools/publish-static.py" not in text:
        text = text.replace("<head>", "<head>\n" + note, 1)
    return text


def run_vite_build():
    npm_cmd = "npm.cmd" if os.name == "nt" else "npm"
    res = subprocess.run([npm_cmd, "run", "build"], cwd=str(ROOT), check=False)
    if res.returncode != 0:
        raise SystemExit(f"Vite build failed with exit code {res.returncode}")


def main():
    if "--skip-build" not in sys.argv:
        run_vite_build()
    if not DIST_INDEX.is_file():
        raise SystemExit("missing dist/index.html after build")
    validated = validate_dist_index(DIST_INDEX.read_text(encoding="utf-8"))
    DIST_INDEX.write_text(validated, encoding="utf-8")
    for required in ("scenery/catalog.json", "data/afcd-catalog.json", "data/osm-catalog.json"):
        if not (DIST / "assets" / required).is_file():
            raise SystemExit(f"missing expected dist asset: dist/assets/{required}")
    print(f"OK: built & validated Vite snapshot at {DIST}", file=sys.stderr)


if __name__ == "__main__":
    main()
