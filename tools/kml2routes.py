#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
kml2routes.py — 把你从两步路自行下载的 KML / KMZ 轨迹批量转换为「行迹 WalkEarth」网站数据。

用法：
  1. 把 .kml / .kmz 文件放进 tools/kml-input/ 目录
  2. （可选）在同目录放一个 heat.csv 提供热度/元数据，格式见下方说明
  3. 运行： python tools/kml2routes.py
  4. 生成 tools/kml-output/routes-extra.js → 按脚本末尾提示接入网站

heat.csv 格式（可选，UTF-8，首行为表头）：
  filename,name,city,province,heat,tags,desc
  track123.kml,武功山反穿,萍乡,江西,2380,"高山草甸,日出,露营",经典反穿线路...
  - filename: 对应的 KML/KMZ 文件名（必填，用于匹配）
  - name: 线路显示名称（缺省用 KML 内的 <name>）
  - city/province: 城市/省份（缺省留空）
  - heat: 热度数值，如浏览量/收藏数（缺省为 0）
  - tags: 逗号分隔标签（需用英文双引号包裹含逗号的值）
  - desc: 简介

坐标系：
  两步路 KML 默认 GCJ-02，脚本会转换为项目存储层要求的 WGS-84。
  如果你的 KML 已经是 WGS-84，用 --coord wgs84 参数跳过转换。
"""

import os
import sys
import csv
import re
import json
import math
import zipfile
import argparse
import xml.etree.ElementTree as ET

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT_DIR = os.path.dirname(HERE)
INPUT_DIR = os.path.join(HERE, "kml-input")
OUTPUT_DIR = os.path.join(HERE, "kml-output")
SITE_ROUTE_FILES = [
    os.path.join(ROOT_DIR, "assets", "js", "routes-extra.js"),
]

# ---------- GCJ-02 <-> WGS-84（与 core.js 同一套参数） ----------
PI = math.pi
A = 6378245.0
EE = 0.00669342162296594323


def _out_of_china(lng, lat):
    return lng < 72.004 or lng > 137.8347 or lat < 0.8293 or lat > 55.8271


def _tlat(x, y):
    r = -100 + 2 * x + 3 * y + 0.2 * y * y + 0.1 * x * y + 0.2 * math.sqrt(abs(x))
    r += (20 * math.sin(6 * x * PI) + 20 * math.sin(2 * x * PI)) * 2 / 3
    r += (20 * math.sin(y * PI) + 40 * math.sin(y / 3 * PI)) * 2 / 3
    r += (160 * math.sin(y / 12 * PI) + 320 * math.sin(y * PI / 30)) * 2 / 3
    return r


def _tlng(x, y):
    r = 300 + x + 2 * y + 0.1 * x * x + 0.1 * x * y + 0.1 * math.sqrt(abs(x))
    r += (20 * math.sin(6 * x * PI) + 20 * math.sin(2 * x * PI)) * 2 / 3
    r += (20 * math.sin(x * PI) + 40 * math.sin(x / 3 * PI)) * 2 / 3
    r += (150 * math.sin(x / 12 * PI) + 300 * math.sin(x / 30 * PI)) * 2 / 3
    return r


def _delta(lng, lat):
    dlat = _tlat(lng - 105, lat - 35)
    dlng = _tlng(lng - 105, lat - 35)
    radlat = lat / 180 * PI
    magic = 1 - EE * math.sin(radlat) ** 2
    sqrtmagic = math.sqrt(magic)
    dlat = (dlat * 180) / ((A * (1 - EE)) / (magic * sqrtmagic) * PI)
    dlng = (dlng * 180) / (A / sqrtmagic * math.cos(radlat) * PI)
    return dlat, dlng


def gcj2wgs(lng, lat):
    if _out_of_china(lng, lat):
        return lng, lat
    wlng, wlat = lng, lat
    for _ in range(6):
        dlat, dlng = _delta(wlng, wlat)
        wlng = lng - dlng
        wlat = lat - dlat
    return wlng, wlat


def haversine(a, b):
    r = 6371000
    rad = PI / 180
    dlat = (b[1] - a[1]) * rad
    dlng = (b[0] - a[0]) * rad
    s = math.sin(dlat / 2) ** 2 + math.cos(a[1] * rad) * math.cos(b[1] * rad) * math.sin(dlng / 2) ** 2
    return 2 * r * math.atan2(math.sqrt(s), math.sqrt(1 - s))


def local_ns(tag):
    return tag.split("}")[-1] if "}" in tag else tag


def extract_kml_text(raw):
    """从 KML 或 KMZ 字节中拿到 KML 文本。KMZ 是 zip，取其中的 .kml 文件。"""
    if raw[:2] == b"PK":
        with zipfile.ZipFile(__import__("io").BytesIO(raw)) as z:
            kmls = [n for n in z.namelist() if n.lower().endswith(".kml")]
            if not kmls:
                raise ValueError("KMZ 压缩包内未找到 .kml 文件")
            return z.read(kmls[0]).decode("utf-8", "ignore")
    return raw.decode("utf-8", "ignore")


def parse_kml(raw, coord_system="gcj02"):
    text = extract_kml_text(raw)
    # 去掉 XML 声明中可能存在的编码问题，交给 ElementTree
    text = re.sub(r"^\s*<\?xml[^>]*\?>", "", text).strip()
    root = ET.fromstring(text)
    # 名称：优先 Document/name，其次 Placemark/name
    name = ""
    for el in root.iter():
        if local_ns(el.tag) == "name" and (el.text or "").strip():
            name = (el.text or "").strip()
            break
    # 优先收集 LineString，忽略边界、面和标注点；同时支持两步路等导出的 gx:Track。
    line_coord_nodes = []
    track_coord_nodes = []
    for line in root.iter():
        tag = local_ns(line.tag).lower()
        if tag == "linestring":
            line_coord_nodes.extend(el for el in line.iter() if local_ns(el.tag).lower() == "coordinates")
        elif tag == "track":
            track_coord_nodes.extend(el for el in line.iter() if local_ns(el.tag).lower() == "coord")

    def append_point(parts, points):
        if len(parts) < 2:
            return
        try:
            lng = float(parts[0])
            lat = float(parts[1])
            ele = float(parts[2]) if len(parts) > 2 and parts[2] else None
        except ValueError:
            return
        if not (-180 <= lng <= 180 and -90 <= lat <= 90):
            return
        if coord_system == "gcj02":
            lng, lat = gcj2wgs(lng, lat)
        point = [round(lng, 7), round(lat, 7)]
        if ele is not None and math.isfinite(ele):
            point.append(round(ele, 1))
        points.append(point)

    coords = []
    for el in line_coord_nodes:
        for token in (el.text or "").strip().split():
            append_point(token.split(","), coords)
    if len(coords) < 2:
        coords = []
        for el in track_coord_nodes:
            append_point((el.text or "").replace(",", " ").split(), coords)
    if len(coords) < 2:
        raise ValueError("未解析到至少两个有效线路点（支持 LineString 或 gx:Track）")
    return name or "未命名轨迹", coords


def route_metrics(points):
    dist = 0.0
    gain = 0.0
    for i in range(1, len(points)):
        dist += haversine(points[i - 1], points[i])
        if len(points[i]) < 3 or len(points[i - 1]) < 3:
            gain = None
        elif gain is not None:
            gain += max(0, points[i][2] - points[i - 1][2])
    eles = [p[2] for p in points if len(p) > 2]
    ele_range = [round(min(eles), 1), round(max(eles), 1)] if len(eles) == len(points) else None
    return round(dist / 1000, 1), int(gain) if gain is not None else None, ele_range


def load_heat(path):
    table = {}
    if not os.path.exists(path):
        return table
    with open(path, encoding="utf-8-sig") as f:
        reader = csv.DictReader(f)
        for row in reader:
            fn = (row.get("filename") or "").strip()
            if fn:
                table[fn] = row
    return table


def slugify(name, idx):
    base = re.sub(r"[^a-zA-Z0-9\u4e00-\u9fff]+", "-", name).strip("-").lower()
    return (base or "route")[:24] + "-" + str(idx)


def difficulty_of(dist, gain):
    if gain is None:
        return "moderate"
    score = gain / max(dist, 1)
    if gain > 1500 or score > 90:
        return "hard"
    if gain > 700 or score > 45:
        return "moderate"
    return "easy"


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--coord", choices=["gcj02", "wgs84"], default="gcj02",
                    help="输入 KML 的坐标系，默认 gcj02（两步路默认），会自动转 WGS-84")
    args = ap.parse_args()

    os.makedirs(OUTPUT_DIR, exist_ok=True)
    os.makedirs(INPUT_DIR, exist_ok=True)
    files = []
    for fn in sorted(os.listdir(INPUT_DIR)):
        low = fn.lower()
        if low.endswith(".kml") or low.endswith(".kmz"):
            files.append(fn)
    if not files:
        print("[提示] kml-input 目录里还没有 .kml / .kmz 文件。")
        print("       请把从两步路自行下载的轨迹文件放进去后重新运行。")
        return

    heat_table = load_heat(os.path.join(INPUT_DIR, "heat.csv"))
    routes = []
    errors = []
    for idx, fn in enumerate(files, 1):
        path = os.path.join(INPUT_DIR, fn)
        try:
            with open(path, "rb") as f:
                raw = f.read()
            name, pts = parse_kml(raw, args.coord)
            dist, gain, ele_range = route_metrics(pts)
            meta = heat_table.get(fn, {})
            display_name = (meta.get("name") or "").strip() or name
            city = (meta.get("city") or "").strip() or "未分类"
            province = (meta.get("province") or "").strip() or city
            heat_raw = (meta.get("heat") or "").strip()
            try:
                heat = int(float(heat_raw)) if heat_raw else 0
            except ValueError:
                heat = 0
            tags_raw = (meta.get("tags") or "").strip()
            tags = [t.strip() for t in tags_raw.split(",") if t.strip()]
            if gain is None:
                default_desc = "导入的户外轨迹，共 %.1f 公里。" % dist
            else:
                default_desc = "导入的户外轨迹，共 %.1f 公里，累计爬升 %d 米。" % (dist, gain)
            desc = (meta.get("desc") or "").strip() or default_desc
            duration_raw = (meta.get("duration") or "").strip()
            try:
                duration = float(duration_raw) if duration_raw else None
            except ValueError:
                duration = None
            difficulty_raw = (meta.get("difficulty") or "").strip().lower()
            difficulty = difficulty_raw if difficulty_raw in ("easy", "moderate", "hard", "unknown") else "unknown"
            source = (meta.get("source") or "").strip() or "kml"
            routes.append({
                "id": slugify(display_name, idx),
                "name": display_name,
                "city": city,
                "province": province,
                "location": ("%s · %s" % (province, city)) if province != city else city,
                "distance": dist,
                "gain": gain,
                "duration": duration,
                "difficulty": difficulty,
                "rating": None,
                "reviews": None,
                "heat": heat,
                "surfaceTypes": [],
                "hasTrack": True,
                "source": source,
                "sourceUrl": (meta.get("source_url") or "").strip(),
                "credit": (meta.get("credit") or "").strip() or "轨迹文件由用户导入；请确认原始路线的使用与转载授权。",
                "desc": desc,
                "tags": tags,
                "points": pts,
                "elevation": [p[2] for p in pts if len(p) > 2],
                "elevationRange": ele_range,
                "surfaces": []
            })
            gain_text = "+%d m" % gain if gain is not None else "爬升未提供"
            print("[OK] %s -> %s (%.1f km, %s, %d 点)" % (fn, display_name, dist, gain_text, len(pts)))
        except Exception as e:
            errors.append((fn, str(e)))
            print("[跳过] %s : %s" % (fn, e))

    routes.sort(key=lambda r: r["heat"], reverse=True)
    out_path = os.path.join(OUTPUT_DIR, "routes-extra.js")
    payload = json.dumps(routes, ensure_ascii=False, separators=(",", ":"))
    script = "".join([
        "/* 由 tools/kml2routes.py 自动生成，请勿手工编辑。 */\n",
        "(function (global) {\n",
        "  'use strict';\n",
        "  var WE = global.WE = global.WE || {};\n",
        "  if (!WE.data || typeof WE.data.addRoutes !== 'function') return;\n",
        "  var extra = %s;\n" % payload,
        "  WE.data.addRoutes(extra);\n",
        "})(window);\n"
    ])
    with open(out_path, "w", encoding="utf-8") as f:
        f.write(script)
    for site_path in SITE_ROUTE_FILES:
        os.makedirs(os.path.dirname(site_path), exist_ok=True)
        with open(site_path, "w", encoding="utf-8") as f:
            f.write(script)

    print("\n[完成] 成功 %d 条，跳过 %d 条。" % (len(routes), len(errors)))
    print("[输出] %s" % out_path)
    print("[网站资源] 已写入 assets/js/routes-extra.js（发布目录请再运行 python tools/publish-static.py）")
    print("\n刷新页面后，路线会出现在发现列表和工作台，并可下载 GPX、KML 与 GeoJSON。未提供的用时与难度不会被估算写入。")


if __name__ == "__main__":
    main()
