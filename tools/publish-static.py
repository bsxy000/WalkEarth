#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Build the dist/ snapshot from the repository root.

The publish source of truth is root index.html + assets/.
The generated production index keeps the keyless Tencent Map SDK tag
(https://map.qq.com/api/gljs?v=1.exp) and relative ./assets/ paths.
It removes the WorkBuddy local proxy block. A map key must never be
written into tracked files; inject it only in a temporary deploy build.
"""

import re
import shutil
import sys
from html.parser import HTMLParser
from pathlib import Path
from urllib.parse import parse_qsl, urlsplit

ROOT = Path(__file__).resolve().parents[1]
DIST = ROOT / "dist"
ASSETS = ROOT / "assets"
INDEX = ROOT / "index.html"
STALE_JS = ("afcd-trails.js",)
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


def production_index(source: str) -> str:
    text = re.sub(
        r"\s*<script type=\"text/javascript\">\s*window\._TMapSecurityConfig[\s\S]*?</script>",
        "",
        source,
        count=1,
    )
    sdk = TencentSDKCheck()
    sdk.feed(text)
    sdk.close()
    if not sdk.found_keyless_sdk:
        raise SystemExit("source index.html is missing the keyless Tencent Map SDK script")
    if 'href="./assets/' not in text or 'src="./assets/' not in text:
        raise SystemExit("source index.html must use relative ./assets/ paths")
    note = (
        "  <!-- 由 tools/publish-static.py 从仓库根目录生成：无 WorkBuddy 代理，"
        "SDK 不含 Key。上线如需 Key，请用临时构建注入，不要把 Key 写入本文件。 -->\n"
    )
    if "<!-- 由 tools/publish-static.py" not in text:
        text = text.replace("<head>", "<head>\n" + note, 1)
    return text


def main():
    if not INDEX.is_file() or not ASSETS.is_dir():
        raise SystemExit("missing index.html or assets/")
    DIST.mkdir(parents=True, exist_ok=True)
    (DIST / "index.html").write_text(production_index(INDEX.read_text(encoding="utf-8")), encoding="utf-8")
    dest_assets = DIST / "assets"
    if dest_assets.exists():
        shutil.rmtree(dest_assets)
    shutil.copytree(ASSETS, dest_assets)
    for name in STALE_JS:
        stale = dest_assets / "js" / name
        if stale.exists():
            stale.unlink()
    print(f"wrote {DIST / 'index.html'} and copied assets/ -> dist/assets/", file=sys.stderr)


if __name__ == "__main__":
    main()
