"""Build WalkEarth's GPX/KML downloads and catalog from an AFCD GeoJSON snapshot.

Download the Hiking Trails in Country Parks MapServer layer 0 with the query
where=1=1, outFields=*, outSR=4326, geometryPrecision=6, f=geojson.
Run python tools/import_afcd.py downloaded.geojson from any directory.
This writes assets/js/afcd-catalog.js (metadata + preview points only) and
assets/tracks/afcd/*.gpx+*.kml. Full geometry is loaded on demand from those files.
To split an existing assets/js/afcd-trails.js: python tools/import_afcd.py --from-js
"""

import argparse
import json
import math
import re
from pathlib import Path
from xml.sax.saxutils import escape


ASSETS = Path(__file__).resolve().parents[1] / "assets"
PORTAL = "https://portal.csdi.gov.hk/geoportal/?datasetId=afcd_rcd_1665568199103_4360"
TERMS = "https://portal.csdi.gov.hk/csdi-webpage/doc/TNC"
CREDIT = f"© 香港特别行政区政府（渔农自然护理署），来源：空间数据共享平台 CSDI。{PORTAL} 使用条款 {TERMS}"
DIFFICULTY = {"Easy": "easy", "Moderate": "moderate", "Demanding": "hard",
              "Difficult": "hard", "Very Difficult": "hard", None: "unknown"}


# Search aliases for traditional characters occurring in this collection.
SEARCH_CHARS = str.maketrans({
    "龍": "龙", "門": "门", "遊": "游", "徑": "径", "鶴": "鹤", "藪": "薮",
    "圓": "圆", "響": "响", "灘": "滩", "蝦": "虾", "灣": "湾", "釣": "钓",
    "魚": "鱼", "馬": "马", "鞍": "鞍", "黃": "黄", "嶼": "屿", "羗": "羌",
    "烏": "乌", "蛟": "蛟", "騰": "腾", "環": "环", "島": "岛", "欖": "榄",
    "湧": "涌", "頭": "头", "淡": "淡", "舊": "旧", "橋": "桥", "紅": "红",
    "嶺": "岭", "蓮": "莲", "鳳": "凤", "坑": "坑", "家": "家", "樂": "乐",
    "壩": "坝", "瀝": "沥", "區": "区", "樹": "树", "麥": "麦", "後": "后",
    "東": "东", "長": "长", "圍": "围", "荔": "荔", "衞": "卫", "衛": "卫",
    "灣": "湾", "島": "岛", "徑": "径"
})


def simplify_points(points, max_points=32):
    if len(points) <= max_points:
        return points
    last = len(points) - 1
    out = [points[round(i * last / (max_points - 1))] for i in range(max_points - 1)]
    out.append(points[last])
    return out


def bbox_of(points):
    xs = [p[0] for p in points]
    ys = [p[1] for p in points]
    return [min(xs), min(ys), max(xs), max(ys)]


def catalog_row(trail):
    points = trail["points"]
    row = {k: trail[k] for k in ("key", "alias", "name", "en", "start", "end", "region",
                                 "kind", "grade", "difficulty", "distance") if k in trail}
    row["preview"] = simplify_points(points, 32)
    row["pointCount"] = len(points)
    row["bbox"] = bbox_of(points)
    return row


def write_catalog_js(catalog, dest=None):
    dest = dest or (ASSETS / "js" / "afcd-catalog.js")
    rows = ",\n".join(json.dumps(catalog_row(trail), ensure_ascii=False, separators=(",", ":"))
                      for trail in catalog)
    dest.write_text(f"/* {CREDIT} */\nWE.data.addAfcdTrails([\n{rows}\n]);\n", encoding="utf-8")
    stale = dest.with_name("afcd-trails.js")
    if stale.exists() and stale.resolve() != dest.resolve():
        stale.unlink()
    return dest


def load_catalog_from_js(path):
    text = path.read_text(encoding="utf-8")
    marker = "WE.data.addAfcdTrails("
    start = text.find(marker)
    end = text.rfind(");")
    if start < 0 or end < 0:
        raise ValueError(f"Cannot parse AFCD catalog from {path}")
    return json.loads(text[start + len(marker):end])


def build(snapshot):
    folder = ASSETS / "tracks" / "afcd"
    folder.mkdir(parents=True, exist_ok=True)
    catalog = []
    ids = set()
    for feature in snapshot["features"]:
        p, geometry = feature["properties"], feature["geometry"]
        if geometry["type"] != "LineString":
            continue
        key = p["TRAIL_ID"]
        if not re.fullmatch(r"[A-Za-z0-9_-]+", key) or key in ids:
            raise ValueError(f"Invalid or duplicate trail ID {key}")
        ids.add(key)
        points = geometry["coordinates"]
        if len(points) < 2 or not all(len(q) == 2 and all(map(math.isfinite, q))
                                      and 113 < q[0] < 115 and 22 < q[1] < 23 for q in points):
            raise ValueError(f"Unexpected coordinates in {key}")
        name_text = p["TRAIL_NAME_TC"]
        section = str(p.get("SECTION_NO") or "").strip()
        if section and section != "0":
            name_text += f" · 第{section}段"
        name = escape(name_text)
        credit = escape(CREDIT)
        gpx_points = "\n".join(f'<trkpt lat="{y}" lon="{x}"/>' for x, y in points)
        kml_points = "\n".join(f"{x},{y}" for x, y in points)
        gpx = (f'<gpx xmlns="http://www.topografix.com/GPX/1/1" version="1.1" creator="WalkEarth">'
               f'<metadata><name>{name}</name><desc>{credit}</desc></metadata><trk><name>{name}</name>'
               f'<trkseg>\n{gpx_points}\n</trkseg></trk></gpx>')
        kml = (f'<kml xmlns="http://www.opengis.net/kml/2.2"><Document><name>{name}</name>'
               f'<Placemark><name>{name}</name><description>{credit}</description><LineString>'
               f'<coordinates>\n{kml_points}\n</coordinates></LineString></Placemark></Document></kml>')
        for ext, content in [("gpx", gpx), ("kml", kml)]:
            (folder / f"{key}.{ext}").write_text('<?xml version="1.0" encoding="UTF-8"?>\n' + content + "\n", encoding="utf-8")
        alias = " ".join(str(p[k] or "") for k in ("TRAIL_NAME_TC", "STARTpt_TC", "FINISHpt_TC", "REGION_TC")).translate(SEARCH_CHARS)
        catalog.append(dict(key=key, alias=alias, name=name_text, en=p["TRAIL_NAME_EN"],
                            start=p["STARTpt_TC"], end=p["FINISHpt_TC"], region=p["REGION_TC"],
                            kind=p["TYPE_TC"], grade=p["DIFFICULTY_TC"] or "未提供",
                            difficulty=DIFFICULTY.get(p["DIFFICULTY_EN"], "unknown"),
                            distance=float(p["MEASURE_LEN"]) / 1000, points=points))
    if not catalog:
        raise ValueError("No matching single-part trails")
    catalog.sort(key=lambda trail: trail["key"])
    dest = write_catalog_js(catalog)
    print(f"{len(catalog)} trails, {sum(len(t['points']) for t in catalog)} points -> {dest}")


def split_from_js(path):
    trails = load_catalog_from_js(path)
    if not trails or "points" not in trails[0]:
        raise ValueError("JS catalog does not contain full track points to split")
    catalog = []
    for trail in trails:
        if "key" not in trail or "points" not in trail:
            raise ValueError("Each trail needs key and points")
        catalog.append(trail)
    catalog.sort(key=lambda trail: trail["key"])
    dest = write_catalog_js(catalog)
    print(f"Split {len(catalog)} trails, {sum(len(t['points']) for t in catalog)} points -> {dest}")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("snapshot", type=Path, nargs="?", help="AFCD GeoJSON snapshot")
    parser.add_argument("--from-js", type=Path, nargs="?", const=ASSETS / "js" / "afcd-trails.js",
                        help="Rebuild the metadata catalog from an existing full-geometry JS file")
    args = parser.parse_args()
    if args.from_js:
        split_from_js(args.from_js)
    elif args.snapshot:
        build(json.loads(args.snapshot.read_bytes()))
    else:
        parser.error("Provide a GeoJSON snapshot or --from-js")
