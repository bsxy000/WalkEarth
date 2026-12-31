"""Enrich all 157 Hong Kong AFCD trails with real AWS Terrarium 30m DEM elevations.

Updates:
  - assets/tracks/afcd/<key>.gpx (adds <ele> to every <trkpt> + honest DEM provenance in metadata)
  - assets/tracks/afcd/<key>.kml (adds elevation to coordinates)
  - assets/js/afcd-catalog.js (adds gain, duration, elevationRange, elevationSource)

All elevation values are explicitly labeled as AWS Terrarium DEM 30m estimates,
never claiming to be field-measured barometric GPS altitudes.
"""
import json
import sys
import xml.etree.ElementTree as ET
from pathlib import Path
from xml.sax.saxutils import escape

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from tools.dem_utils import ELEVATION_SOURCE, enrich_segments_with_dem

GPX_NS = "{http://www.topografix.com/GPX/1/1}"
PORTAL = "https://portal.csdi.gov.hk/geoportal/?datasetId=afcd_rcd_1665568199103_4360"
TERMS = "https://portal.csdi.gov.hk/csdi-webpage/doc/TNC"
CREDIT = f"© 香港特别行政区政府（渔农自然护理署），来源：空间数据共享平台 CSDI。{PORTAL} 使用条款 {TERMS}"
DEM_NOTE = f"海拔数据由 {ELEVATION_SOURCE} 采样生成，仅供参考。"


def parse_gpx_segments(path: Path) -> tuple[str, list[list[list[float]]]]:
    root = ET.fromstring(path.read_bytes())
    name_el = root.find(f".//{GPX_NS}name")
    name = name_el.text if name_el is not None and name_el.text else path.stem
    segs = []
    for seg in root.iter(GPX_NS + "trkseg"):
        pts = []
        for pt in seg.findall(GPX_NS + "trkpt"):
            pts.append([float(pt.attrib["lon"]), float(pt.attrib["lat"])])
        if len(pts) >= 2:
            segs.append(pts)
    return name, segs


def write_track_files(folder: Path, key: str, name_text: str, segs: list[list[list[float]]]):
    name = escape(name_text)
    desc = escape(f"{CREDIT} {DEM_NOTE}")
    gpx_segs = []
    for seg in segs:
        pts_xml = "\n".join(
            f'<trkpt lat="{p[1]}" lon="{p[0]}"><ele>{p[2]}</ele></trkpt>' for p in seg
        )
        gpx_segs.append(f"<trkseg>\n{pts_xml}\n</trkseg>")
    gpx = (
        '<?xml version="1.0" encoding="UTF-8"?>\n'
        '<gpx xmlns="http://www.topografix.com/GPX/1/1" version="1.1" creator="WalkEarth">'
        f"<metadata><name>{name}</name><desc>{desc}</desc></metadata>"
        f"<trk><name>{name}</name>{''.join(gpx_segs)}</trk></gpx>\n"
    )
    if len(segs) == 1:
        coords = "\n".join(f"{p[0]},{p[1]},{p[2]}" for p in segs[0])
        geom = f"<LineString><coordinates>\n{coords}\n</coordinates></LineString>"
    else:
        lines = "".join(
            "<LineString><coordinates>\n"
            + "\n".join(f"{p[0]},{p[1]},{p[2]}" for p in seg)
            + "\n</coordinates></LineString>"
            for seg in segs
        )
        geom = f"<MultiGeometry>{lines}</MultiGeometry>"
    kml = (
        '<?xml version="1.0" encoding="UTF-8"?>\n'
        '<kml xmlns="http://www.opengis.net/kml/2.2">'
        f"<Document><name>{name}</name><Placemark><name>{name}</name>"
        f"<description>{desc}</description>{geom}</Placemark></Document></kml>\n"
    )
    (folder / f"{key}.gpx").write_text(gpx, encoding="utf-8")
    (folder / f"{key}.kml").write_text(kml, encoding="utf-8")


def main():
    catalog_path = ROOT / "assets" / "js" / "afcd-catalog.js"
    folder = ROOT / "assets" / "tracks" / "afcd"
    text = catalog_path.read_text(encoding="utf-8")
    marker = "WE.data.addAfcdTrails("
    catalog = json.loads(text.split(marker, 1)[1].rsplit(");", 1)[0])

    enriched_rows = []
    for i, row in enumerate(catalog, 1):
        key = row["key"]
        gpx_path = folder / f"{key}.gpx"
        name_text, segs = parse_gpx_segments(gpx_path)
        segs_3d, metrics = enrich_segments_with_dem(segs)
        write_track_files(folder, key, name_text, segs_3d)
        row["gain"] = metrics["gain"]
        row["duration"] = metrics["duration"]
        row["elevationRange"] = metrics["elevationRange"]
        row["elevationSource"] = metrics["elevationSource"]
        enriched_rows.append(row)
        if i % 25 == 0 or i == len(catalog):
            print(f"Enriched {i}/{len(catalog)} trails (latest: {key} +{metrics['gain']}m, {metrics['elevationRange']})")

    rows_js = ",\n".join(json.dumps(r, ensure_ascii=False, separators=(",", ":")) for r in enriched_rows)
    catalog_path.write_text(f"/* {CREDIT} */\nWE.data.addAfcdTrails([\n{rows_js}\n]);\n", encoding="utf-8")
    print(f"DONE: Enriched {len(enriched_rows)} AFCD trails with 30m DEM elevations.")


if __name__ == "__main__":
    main()
