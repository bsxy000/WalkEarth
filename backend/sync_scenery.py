"""Fetch curated Commons files and publish small, credited WebP variants."""
import html
import json
from hashlib import sha256
from io import BytesIO
from pathlib import Path
import re
from urllib.parse import urlencode, urlsplit
from urllib.request import Request, urlopen

from PIL import Image, ImageOps

from backend.config import DATA, ROOT

USER_AGENT = "WalkEarth/1.0 (https://github.com/bsxy000/WalkEarth)"
COMMONS = "https://commons.wikimedia.org/w/api.php"
LIMIT = 24 * 1024 * 1024


def fetch(url):
    with urlopen(Request(url, headers={"User-Agent": USER_AGENT}), timeout=22) as response:
        data = response.read(LIMIT + 1)
    if len(data) > LIMIT:
        raise ValueError("download exceeds 24 MiB")
    return data


def plain(value):
    return html.unescape(re.sub(r"<[^>]+>", "", value)).strip()


def license_link(metadata, source):
    short = metadata.get("LicenseShortName", {}).get("value", "").strip()
    match = re.fullmatch(r"CC (BY-SA|BY) (\d\.\d)(?: [A-Z]+)?", short)
    if match:
        url = metadata.get("LicenseUrl", {}).get("value", "")
        parsed = urlsplit(url)
        if parsed.hostname == "creativecommons.org" and parsed.path.startswith("/licenses/"):
            return short, url.replace("http://", "https://", 1)
    if short in ("CC0", "CC0 1.0"):
        return short, "https://creativecommons.org/publicdomain/zero/1.0/"
    if short in ("Public domain", "PDM"):
        return "公有领域", source
    raise ValueError(f"unsupported or missing reuse license: {short}")


def main():
    declarations = json.loads((ROOT / "backend/scenery_sources.json").read_text(encoding="utf-8"))
    params = {"action": "query", "titles": "|".join("File:" + x["file"] for x in declarations),
              "prop": "imageinfo", "iiprop": "url|extmetadata", "redirects": "1", "format": "json"}
    pages = json.loads(fetch(COMMONS + "?" + urlencode(params)))["query"]["pages"].values()
    by_title = {x["title"]: x["imageinfo"][0] for x in pages if x.get("imageinfo")}
    result = []
    cache = DATA / "scenery-originals"
    cache.mkdir(parents=True, exist_ok=True)
    outputs = [ROOT / "assets/scenery", ROOT / "dist/assets/scenery"]
    for directory in outputs:
        directory.mkdir(parents=True, exist_ok=True)
    for entry in declarations:
        try:
            info = by_title["File:" + entry["file"]]
            source = info["descriptionurl"]
            metadata = info["extmetadata"]
            license_name, license_url = license_link(metadata, source)
            author = plain(metadata.get("Artist", {}).get("value", ""))
            if not author or len(author) > 180:
                raise ValueError("missing or ambiguous author")
            if entry["id"] == "tai-tam-aerial":
                author = "Wikipedia user - Wpcpey"
            url = info["url"]
            if urlsplit(url).hostname != "upload.wikimedia.org":
                raise ValueError("unexpected download host")
            cached = cache / (entry["id"] + "-" + sha256(url.encode()).hexdigest()[:12])
            if not cached.exists():
                cached.write_bytes(fetch(url))
            with Image.open(cached) as original:
                if original.width * original.height > 45_000_000:
                    raise ValueError("image exceeds pixel limit")
                image = ImageOps.exif_transpose(original).convert("RGB")
            photo = {key: value for key, value in entry.items() if key != "file"}
            photo.update(author=author, sourceUrl=source, licenseUrl=license_url, licenseName=license_name,
                         changes="已缩放并转换为 WebP", variants=[])
            for width in sorted({min(image.width, target) for target in (640, 1280)}):
                height = round(image.height * width / image.width)
                data = BytesIO()
                image.resize((width, height), Image.Resampling.LANCZOS).save(data, "WEBP", quality=80)
                body = data.getvalue()
                name = f'{entry["id"]}-{sha256(body).hexdigest()[:10]}-{width}.webp'
                for directory in outputs:
                    (directory / name).write_bytes(body)
                photo["variants"].append({"width": width, "height": height, "file": name})
            result.append(photo)
            print("OK", entry["id"], license_name, author)
        except (KeyError, OSError, ValueError) as error:
            print("SKIP", entry["id"], error)
    groups = {entry["group"] for entry in declarations}
    missing = groups - {entry["group"] for entry in result}
    if missing:
        raise SystemExit("Groups without licensed photos: " + ", ".join(sorted(missing)))
    for directory in outputs:
        (directory / "catalog.json").write_text(json.dumps(result, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")


if __name__ == "__main__":
    main()
