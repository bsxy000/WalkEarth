/* ============================================================
   core.js — 坐标转换 / GPX / KML / 多段轨迹 / 图形工具 / 通用 UI
   全局命名空间 WE（保持 Node VM 安全，不在顶层访问 document）
   ============================================================ */
(function (global) {
  'use strict';

  const WE = global.WE = global.WE || {};

  /* ---------------- 基础工具 ---------------- */
  const util = WE.util = {
    $: (sel, root) => (root || document).querySelector(sel),
    $$: (sel, root) => Array.prototype.slice.call((root || document).querySelectorAll(sel)),
    esc(s) {
      return String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
    },
    clamp: (v, a, b) => Math.max(a, Math.min(b, v)),
    fmtKm(v) { return v >= 100 ? v.toFixed(0) : v.toFixed(1); },
    fmtH(v) { const h = Math.floor(v), m = Math.round((v - h) * 60); return m ? `${h}h${m}m` : `${h}h`; },
    fmtDate(ts) {
      const d = new Date(ts);
      return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    },
    debounce(fn, ms) { let t; return function () { clearTimeout(t); const a = arguments; t = setTimeout(() => fn.apply(this, a), ms); }; },
    safeUrl(value) {
      if (!value) return '';
      try {
        const base = typeof location !== 'undefined' ? location.href : 'https://walkearth.local/';
        const url = new URL(value, base);
        if ((typeof location !== 'undefined' && url.origin === location.origin) ||
            (url.protocol === 'https:' && !url.username && !url.password)) {
          return url.href;
        }
      } catch (e) { /* 无效链接 */ }
      return '';
    },
    download(content, filename, mime) {
      const blob = content instanceof Blob ? content : new Blob([content], { type: mime || 'text/plain;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url; a.download = filename; document.body.appendChild(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1200);
    },
    prefersReducedMotion() {
      return typeof global.matchMedia === 'function' && global.matchMedia('(prefers-reduced-motion: reduce)').matches;
    }
  };

  /* ---------------- 坐标转换：WGS-84 <-> GCJ-02 ----------------
     存储层统一 WGS-84；腾讯地图（GCJ-02）展示前做转换。
     这是国内轨迹产品的底线：不转换会整体偏移数百米。            */
  const geo = WE.geo = {};
  const PI = Math.PI, A = 6378245.0, EE = 0.00669342162296594323;

  function outOfChina(lng, lat) {
    return lng < 72.004 || lng > 137.8347 || lat < 0.8293 || lat > 55.8271;
  }
  function tLat(x, y) {
    let r = -100 + 2 * x + 3 * y + 0.2 * y * y + 0.1 * x * y + 0.2 * Math.sqrt(Math.abs(x));
    r += (20 * Math.sin(6 * x * PI) + 20 * Math.sin(2 * x * PI)) * 2 / 3;
    r += (20 * Math.sin(y * PI) + 40 * Math.sin(y / 3 * PI)) * 2 / 3;
    r += (160 * Math.sin(y / 12 * PI) + 320 * Math.sin(y * PI / 30)) * 2 / 3;
    return r;
  }
  function tLng(x, y) {
    let r = 300 + x + 2 * y + 0.1 * x * x + 0.1 * x * y + 0.1 * Math.sqrt(Math.abs(x));
    r += (20 * Math.sin(6 * x * PI) + 20 * Math.sin(2 * x * PI)) * 2 / 3;
    r += (20 * Math.sin(x * PI) + 40 * Math.sin(x / 3 * PI)) * 2 / 3;
    r += (150 * Math.sin(x / 12 * PI) + 300 * Math.sin(x / 30 * PI)) * 2 / 3;
    return r;
  }
  function delta(lng, lat) {
    let dLat = tLat(lng - 105, lat - 35), dLng = tLng(lng - 105, lat - 35);
    const radLat = lat / 180 * PI;
    let magic = 1 - EE * Math.sin(radLat) * Math.sin(radLat);
    const sqrtMagic = Math.sqrt(magic);
    dLat = (dLat * 180) / ((A * (1 - EE)) / (magic * sqrtMagic) * PI);
    dLng = (dLng * 180) / (A / sqrtMagic * Math.cos(radLat) * PI);
    return { dLat, dLng };
  }
  /** WGS-84 ([lng,lat]) → GCJ-02 ([lng,lat]) */
  geo.wgs2gcj = function (lng, lat) {
    if (outOfChina(lng, lat)) return [lng, lat];
    const d = delta(lng, lat);
    return [lng + d.dLng, lat + d.dLat];
  };
  /** GCJ-02 → WGS-84（迭代反解，精度约 1e-9 度） */
  geo.gcj2wgs = function (lng, lat) {
    if (outOfChina(lng, lat)) return [lng, lat];
    let wLng = lng, wLat = lat;
    for (let i = 0; i < 6; i++) {
      const d = delta(wLng, wLat);
      wLng = lng - d.dLng; wLat = lat - d.dLat;
    }
    return [wLng, wLat];
  };
  /** 整条轨迹转换：[[lng,lat,elevation?], ...] */
  geo.convertTrack = function (points, to) {
    const fn = to === 'wgs' ? geo.gcj2wgs : geo.wgs2gcj;
    return points.map(p => { const c = fn(p[0], p[1]); return p.length > 2 ? [c[0], c[1], p[2]] : c; });
  };
  /** 多段轨迹统一归一化为 Point[][]（兼容 Point[] / Point[][] / {segments, points}） */
  geo.normalizeSegments = function (input) {
    if (!input) return [];
    if (Array.isArray(input)) {
      if (!input.length) return [];
      // Point[] -> [[lng, lat, ...], ...] vs Point[][] -> [[[lng, lat], ...], ...]
      if (Array.isArray(input[0]) && typeof input[0][0] === 'number') {
        return input.length >= 2 ? [input] : [];
      }
      return input.filter(seg => Array.isArray(seg) && seg.length >= 2);
    }
    if (Array.isArray(input.segments) && input.segments.length) {
      return geo.normalizeSegments(input.segments);
    }
    if (Array.isArray(input.points) && input.points.length >= 2) {
      return [input.points];
    }
    return [];
  };
  geo.flattenSegments = function (input) {
    const segs = geo.normalizeSegments(input);
    if (segs.length === 1) return segs[0];
    return segs.reduce((acc, seg) => acc.concat(seg), []);
  };
  geo.convertSegments = function (segments, to) {
    return geo.normalizeSegments(segments).map(seg => geo.convertTrack(seg, to));
  };

  /* ---------------- GPX ---------------- */
  geo.buildGPX = function (input, name, desc) {
    const esc = util.esc;
    const segs = geo.normalizeSegments(input);
    const segXml = segs.map(seg => {
      const pts = seg.map(p => `      <trkpt lat="${p[1].toFixed(7)}" lon="${p[0].toFixed(7)}">${p.length > 2 && Number.isFinite(p[2]) ? `\n        <ele>${p[2].toFixed(1)}</ele>` : ''}\n      </trkpt>`).join('\n');
      return `    <trkseg>\n${pts}\n    </trkseg>`;
    }).join('\n');
    return `<?xml version="1.0" encoding="UTF-8"?>
<gpx version="1.1" creator="WalkEarth 行迹" xmlns="http://www.topografix.com/GPX/1/1">
  <metadata>
    <name>${esc(name || 'WalkEarth Track')}</name>
    <desc>${esc(desc || '从行迹 WalkEarth 导出，坐标系统 WGS-84')}</desc>
  </metadata>
  <trk>
    <name>${esc(name || 'Track')}</name>
${segXml}
  </trk>
</gpx>`;
  };
  geo.buildKML = function (input, name, desc) {
    const esc = util.esc;
    const segs = geo.normalizeSegments(input);
    const lineOf = seg => {
      const coords = seg.map(p => `${p[0].toFixed(7)},${p[1].toFixed(7)}${p.length > 2 && Number.isFinite(p[2]) ? `,${p[2].toFixed(1)}` : ''}`).join(' ');
      return `<LineString><tessellate>1</tessellate><coordinates>${coords}</coordinates></LineString>`;
    };
    const geom = segs.length > 1
      ? `<MultiGeometry>${segs.map(lineOf).join('')}</MultiGeometry>`
      : (segs[0] ? lineOf(segs[0]) : '');
    return `<?xml version="1.0" encoding="UTF-8"?>
<kml xmlns="http://www.opengis.net/kml/2.2">
  <Document>
    <name>${esc(name || 'WalkEarth Track')}</name>
    <description>${esc(desc || '从行迹 WalkEarth 导出，坐标系统 WGS-84')}</description>
    <Placemark>
      <name>${esc(name || 'Track')}</name>
      ${geom}
    </Placemark>
  </Document>
</kml>`;
  };
  geo.parseGPX = function (text, coordSystem) {
    const doc = new DOMParser().parseFromString(text, 'application/xml');
    if (doc.querySelector('parsererror')) throw new Error('GPX 文件解析失败');
    const parsePointNode = n => {
      const lng = parseFloat(n.getAttribute('lon')), lat = parseFloat(n.getAttribute('lat'));
      const eleEl = n.getElementsByTagName('ele')[0];
      const ele = eleEl ? parseFloat(eleEl.textContent) : NaN;
      if (!geo.validPoint(lng, lat)) return null;
      return Number.isFinite(ele) ? [lng, lat, ele] : [lng, lat];
    };
    const segNodes = Array.prototype.slice.call(doc.getElementsByTagName('trkseg'));
    let segments = [];
    if (segNodes.length) {
      segNodes.forEach(seg => {
        const pts = Array.prototype.slice.call(seg.getElementsByTagName('trkpt')).map(parsePointNode).filter(Boolean);
        if (pts.length >= 2) segments.push(pts);
      });
    }
    if (!segments.length) {
      const nodes = Array.prototype.slice.call(doc.getElementsByTagName('trkpt'))
        .concat(Array.prototype.slice.call(doc.getElementsByTagName('rtept')));
      const pts = nodes.map(parsePointNode).filter(Boolean);
      if (pts.length >= 2) segments.push(pts);
    }
    if (!segments.length) throw new Error('GPX 中至少需要两个有效轨迹点');
    const nameEl = doc.getElementsByTagName('name')[0];
    const credit = doc.querySelector('metadata > desc')?.textContent;
    const system = coordSystem || 'wgs84';
    const outSegments = system === 'gcj02' ? geo.convertSegments(segments, 'wgs') : segments;
    return {
      credit,
      name: nameEl ? nameEl.textContent : '导入的轨迹',
      segments: outSegments,
      points: geo.flattenSegments(outSegments),
      coordSystem: system
    };
  };

  /* ---------------- KML / KMZ ----------------
     支持标准 LineString/coordinates，以及 Google KML 扩展 gx:Track/gx:coord；
     保留多段几何，避免跨段连直线。 */
  geo.parseKML = function (text, coordSystem) {
    const doc = new DOMParser().parseFromString(text, 'application/xml');
    if (doc.querySelector('parsererror')) throw new Error('KML 文件解析失败');
    const elements = Array.from(doc.getElementsByTagName('*'));
    const localName = el => (el.localName || el.nodeName.split(':').pop()).toLowerCase();
    const descendants = (el, name) => Array.from(el.getElementsByTagName('*')).filter(node => localName(node) === name);
    const lineStrings = elements.filter(el => localName(el) === 'linestring');
    const trackNodes = elements.filter(el => localName(el) === 'track');
    if (!lineStrings.length && !trackNodes.length) throw new Error('KML 中未找到可识别的轨迹坐标（LineString 或 gx:Track）');

    const parseCoordParts = parts => {
      if (parts.length < 2) return null;
      const lng = parseFloat(parts[0]), lat = parseFloat(parts[1]);
      const ele = parseFloat(parts[2]);
      if (!geo.validPoint(lng, lat)) return null;
      return Number.isFinite(ele) ? [lng, lat, ele] : [lng, lat];
    };

    const segments = [];
    lineStrings.forEach(line => {
      const pts = [];
      descendants(line, 'coordinates').forEach(node => {
        (node.textContent || '').trim().split(/\s+/).forEach(token => {
          const pt = parseCoordParts(token.split(','));
          if (pt) pts.push(pt);
        });
      });
      if (pts.length >= 2) segments.push(pts);
    });
    if (!segments.length) {
      trackNodes.forEach(track => {
        const pts = [];
        descendants(track, 'coord').forEach(node => {
          const pt = parseCoordParts((node.textContent || '').trim().split(/[\s,]+/));
          if (pt) pts.push(pt);
        });
        if (pts.length >= 2) segments.push(pts);
      });
    }
    if (!segments.length) throw new Error('至少需要两个有效轨迹点');
    const outSegments = coordSystem === 'wgs84' ? segments : geo.convertSegments(segments, 'wgs');
    const nameEl = elements.find(el => localName(el) === 'name' && (el.textContent || '').trim());
    let name = nameEl ? nameEl.textContent : '导入的轨迹';
    try { name = decodeURIComponent(name); } catch (e) { /* 保留原样 */ }
    const description = elements.find(el => localName(el) === 'description');
    return {
      credit: description ? description.textContent : null,
      name: name || '导入的轨迹',
      segments: outSegments,
      points: geo.flattenSegments(outSegments),
      coordSystem: coordSystem || 'gcj02'
    };
  };

  /** 自动识别 GPX / KML，统一返回 { name, points, segments } */
  geo.parseTrack = function (text, filename, coordSystem) {
    const lower = String(filename || '').toLowerCase();
    const head = (text || '').replace(/^\s+/, '').slice(0, 400).toLowerCase();
    let kind = '';
    if (/\.kmz$/.test(lower) || /^pk/.test(text || '')) kind = 'kmz';
    else if (/\.kml$/.test(lower) || head.indexOf('<kml') >= 0) kind = 'kml';
    else if (/\.gpx$/.test(lower) || head.indexOf('<gpx') >= 0) kind = 'gpx';
    else if (head.indexOf('<coordinates') >= 0) kind = 'kml';
    else if (head.indexOf('<trkpt') >= 0 || head.indexOf('<gpx') >= 0) kind = 'gpx';
    if (kind === 'kmz') throw new Error('KMZ 是压缩包，请先用解压工具取出其中的 doc.kml 后导入');
    if (kind === 'kml') return geo.parseKML(text, coordSystem || 'gcj02');
    if (kind === 'gpx') return geo.parseGPX(text, coordSystem || 'wgs84');
    throw new Error('无法识别文件格式，请导入 .gpx 或 .kml 文件');
  };

  /* ---------------- 轨迹几何 ---------------- */
  geo.validPoint = (lng, lat) => Number.isFinite(lng) && Number.isFinite(lat)
    && Math.abs(lng) <= 180 && Math.abs(lat) <= 90;
  geo.gainOf = function (input) {
    const segs = geo.normalizeSegments(input);
    if (!segs.length) return null;
    let total = 0;
    for (const pts of segs) {
      if (!pts.every(p => Number.isFinite(p[2]))) return null;
      for (let i = 1; i < pts.length; i++) total += Math.max(0, pts[i][2] - pts[i - 1][2]);
    }
    return Math.round(total);
  };
  /** 抽稀轨迹点，供缩略图等轻量展示，避免投影完整航点数组。 */
  geo.samplePoints = function (points, max) {
    if (!points || points.length <= 1) return points || [];
    const limit = Math.max(2, max || 48);
    if (points.length <= limit) return points;
    const out = [];
    const last = points.length - 1;
    for (let i = 0; i < limit - 1; i++) out.push(points[Math.round(i * last / (limit - 1))]);
    out.push(points[last]);
    return out;
  };
  geo.boundsOf = function (input) {
    const points = geo.flattenSegments(input);
    if (!points.length) return null;
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    points.forEach(p => {
      minX = Math.min(minX, p[0]); maxX = Math.max(maxX, p[0]);
      minY = Math.min(minY, p[1]); maxY = Math.max(maxY, p[1]);
    });
    return [minX, minY, maxX, maxY];
  };
  geo.bboxIntersects = function (bbox, view) {
    if (!bbox || !view) return false;
    return bbox[0] <= view[2] && bbox[2] >= view[0] && bbox[1] <= view[3] && bbox[3] >= view[1];
  };
  geo.distanceOf = function (input) {
    const segs = geo.normalizeSegments(input);
    let d = 0;
    for (const pts of segs) {
      for (let i = 1; i < pts.length; i++) d += geo.haversine(pts[i - 1], pts[i]);
    }
    return d;
  };
  geo.haversine = function (a, b) {
    const R = 6371000, rad = PI / 180;
    const dLat = (b[1] - a[1]) * rad, dLng = (b[0] - a[0]) * rad;
    const s = Math.sin(dLat / 2) ** 2 + Math.cos(a[1] * rad) * Math.cos(b[1] * rad) * Math.sin(dLng / 2) ** 2;
    return 2 * R * Math.atan2(Math.sqrt(s), Math.sqrt(1 - s));
  };
  geo.bounds = function (input) {
    const points = geo.flattenSegments(input);
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    points.forEach(p => { minX = Math.min(minX, p[0]); maxX = Math.max(maxX, p[0]); minY = Math.min(minY, p[1]); maxY = Math.max(maxY, p[1]); });
    return { minX, minY, maxX, maxY };
  };
  /** 将轨迹投影到 SVG 视口（按纬度余弦修正宽高比，避免中高纬度被压扁） */
  geo.project = function (points, w, h, pad, bounds) {
    pad = pad == null ? 16 : pad;
    const b = bounds || geo.bounds(points);
    const midLat = ((b.minY + b.maxY) / 2) || 30;
    const cosLat = Math.max(0.25, Math.cos(midLat * PI / 180));
    const spanX = Math.max((b.maxX - b.minX) * cosLat, 1e-6);
    const spanY = Math.max(b.maxY - b.minY, 1e-6);
    const scale = Math.min((w - 2 * pad) / spanX, (h - 2 * pad) / spanY);
    const ox = (w - spanX * scale) / 2, oy = (h - spanY * scale) / 2;
    return points.map(p => [ox + (p[0] - b.minX) * cosLat * scale, h - oy - (p[1] - b.minY) * scale]);
  };

  /* ---------------- 可控随机 & 轨迹生成 ---------------- */
  function mulberry32(seed) {
    return function () {
      seed |= 0; seed = seed + 0x6D2B79F5 | 0;
      let t = Math.imul(seed ^ seed >>> 15, 1 | seed);
      t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t;
      return ((t ^ t >>> 14) >>> 0) / 4294967296;
    };
  }
  geo.mulberry32 = mulberry32;

  /**
   * 生成一条拟真轨迹（WGS-84），含海拔与路面分段。
   * 真实产品里这里应替换为服务端返回的原始 GPX 数据。
   */
  geo.generateTrack = function (opts) {
    const o = Object.assign({ center: [120.13, 30.24], distance: 15, gain: 800, shape: 'loop', seed: 1, n: 200, baseEle: 120 }, opts);
    const rnd = mulberry32(o.seed * 9973 + 17);
    const n = o.n, lat0 = o.center[1], lng0 = o.center[0];
    const kmPerLat = 111.32, kmPerLng = 111.32 * Math.cos(lat0 * PI / 180);
    const phase = rnd() * PI * 2;
    const dir = phase + (rnd() - .5) * .35;
    const xy = [];
    const radius = o.shape === 'loop' ? o.distance / (2 * PI) : o.distance * (o.shape === 'point' ? 0.5 : 0.46);

    for (let i = 0; i < n; i++) {
      const t = i / (n - 1);
      let x, y;
      if (o.shape === 'loop') {
        const a = phase + t * PI * 2;
        const r = radius * (1 + 0.14 * Math.sin(3 * a + o.seed) + 0.08 * Math.sin(7 * a + o.seed * 1.7));
        x = r * Math.cos(a); y = r * Math.sin(a) * 0.86;
      } else if (o.shape === 'outback') {
        const u = t < .5 ? t * 2 : (1 - t) * 2;
        const wob = Math.sin(t * PI * 4 + phase) * radius * .1;
        x = Math.cos(dir) * radius * u - Math.sin(dir) * wob;
        y = Math.sin(dir) * radius * u + Math.cos(dir) * wob;
      } else {
        const u = t;
        x = radius * 2 * u + Math.sin(u * PI * 3 + phase) * radius * .12;
        y = Math.sin(u * PI) * radius * .5;
      }
      x += Math.sin(t * PI * 37 + phase) * radius * .018;
      y += Math.cos(t * PI * 29 + phase * 2) * radius * .018;
      xy.push([x, y]);
    }
    let planar = 0;
    for (let i = 1; i < n; i++) planar += Math.hypot(xy[i][0] - xy[i - 1][0], xy[i][1] - xy[i - 1][1]);
    const k = planar > 0 ? o.distance / planar : 1;
    const pts = xy.map(q => [+(lng0 + q[0] * k / kmPerLng).toFixed(6), +(lat0 + q[1] * k / kmPerLat).toFixed(6), 0]);

    const peaks = [];
    const pc = 2 + (o.seed % 3);
    for (let i = 0; i < pc; i++) peaks.push({
      p: 0.12 + (i + rnd() * .6) / (pc + .4) * .76,
      w: 0.07 + rnd() * .1,
      h: 0.5 + rnd()
    });
    const raw = pts.map((_, i) => {
      const t = i / (n - 1);
      let v = 0;
      peaks.forEach(pk => { v += pk.h * Math.exp(-Math.pow((t - pk.p) / pk.w, 2)); });
      return v + (rnd() - .5) * .12 + Math.sin(t * PI * 12 + phase) * .06;
    });
    let ascent = 0;
    for (let i = 1; i < n; i++) ascent += Math.max(0, raw[i] - raw[i - 1]);
    const scale = ascent > 0 ? o.gain / ascent : 1;
    pts.forEach((p, i) => { p[2] = +(o.baseEle + raw[i] * scale).toFixed(1); });

    const types = ['石阶', '土路', '碎石路', '水泥路', '高山草甸', '木栈道'];
    const cuts = [0, .14 + rnd() * .08, .34 + rnd() * .08, .56 + rnd() * .08, .76 + rnd() * .06, 1];
    const surfaces = [];
    for (let i = 0; i < 6; i++) {
      const start = Math.round(cuts[i] * (n - 1)), end = Math.round(cuts[i + 1] * (n - 1));
      surfaces.push({ from: start, to: end, type: types[(i + o.seed) % types.length] });
    }
    return { points: pts, surfaces: surfaces };
  };

  /* 路面类型 → 颜色（komoot 风格分层） */
  WE.SURFACES = {
    '石阶':     '#7F8E9B',
    '土路':     '#A67247',
    '碎石路':   '#C5A263',
    '水泥路':   '#ABB5BC',
    '高山草甸': '#6D9E56',
    '木栈道':   '#AA7244',
    '铺装步道': '#5F96BA'
  };

  /* ---------------- 等高线与轨迹 SVG 工具 ---------------- */
  const art = WE.art = {};

  function contourBg(W, H, bg) {
    return `<rect width="${W}" height="${H}" fill="${bg || '#EFECE4'}"/>
    <g fill="none" stroke="#154C3E" stroke-opacity=".07" stroke-width="1">
      <path d="M-20 ${H * .22} Q${W * .25} ${H * .05} ${W * .52} ${H * .26} T${W + 20} ${H * .18}"/>
      <path d="M-20 ${H * .44} Q${W * .32} ${H * .24} ${W * .62} ${H * .48} T${W + 20} ${H * .40}"/>
      <path d="M-20 ${H * .68} Q${W * .36} ${H * .50} ${W * .68} ${H * .72} T${W + 20} ${H * .66}"/>
      <path d="M-20 ${H * .90} Q${W * .28} ${H * .74} ${W * .58} ${H * .94} T${W + 20} ${H * .86}"/>
    </g>`;
  }

  /** 单色轨迹缩略图 SVG（带微淡等高线底纹，支持多段） */
  art.trackThumb = function (input, w, h, color, bg) {
    const W = w || 400, H = h || 300;
    const segs = geo.normalizeSegments(input).map(s => geo.samplePoints(s, 48));
    if (!segs.length) {
      return `<svg viewBox="0 0 ${W} ${H}" xmlns="http://www.w3.org/2000/svg">${contourBg(W, H, bg)}</svg>`;
    }
    const allPts = geo.flattenSegments(segs);
    const bounds = geo.bounds(allPts);
    const c = color || '#1C6F59';
    const paths = segs.map(seg => {
      const proj = geo.project(seg, W, H, Math.round(Math.min(W, H) * 0.14), bounds);
      let d = '';
      for (let i = 0; i < proj.length; i++) d += (d ? ' L' : 'M') + proj[i][0].toFixed(1) + ' ' + proj[i][1].toFixed(1);
      return `<path d="${d}" fill="none" stroke="#fff" stroke-width="6.5" stroke-linecap="round" stroke-linejoin="round" opacity=".75"/>` +
             `<path d="${d}" fill="none" stroke="${c}" stroke-width="3.6" stroke-linecap="round" stroke-linejoin="round" opacity=".95"/>`;
    }).join('');
    const firstProj = geo.project(segs[0], W, H, Math.round(Math.min(W, H) * 0.14), bounds);
    const lastProj = geo.project(segs[segs.length - 1], W, H, Math.round(Math.min(W, H) * 0.14), bounds);
    const s = firstProj[0], e = lastProj[lastProj.length - 1];
    return `<svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="xMidYMid slice" xmlns="http://www.w3.org/2000/svg">
  ${contourBg(W, H, bg)}
  ${paths}
  <circle cx="${s[0].toFixed(1)}" cy="${s[1].toFixed(1)}" r="5.5" fill="#fff" stroke="${c}" stroke-width="2.8"/>
  <circle cx="${e[0].toFixed(1)}" cy="${e[1].toFixed(1)}" r="5.5" fill="#D96B27" stroke="#fff" stroke-width="2.2"/>
</svg>`;
  };

  /** 极简透明轨迹剪影徽章（叠加在实景摄影缩略图角落） */
  art.trackSilhouette = function (input, w, h, color) {
    const W = w || 52, H = h || 52;
    const segs = geo.normalizeSegments(input).map(s => geo.samplePoints(s, 36));
    if (!segs.length) return '';
    const bounds = geo.bounds(geo.flattenSegments(segs));
    const paths = segs.map(seg => {
      const proj = geo.project(seg, W, H, 7, bounds);
      let d = '';
      for (let i = 0; i < proj.length; i++) d += (d ? ' L' : 'M') + proj[i][0].toFixed(1) + ' ' + proj[i][1].toFixed(1);
      return `<path d="${d}" fill="none" stroke="${color || '#ffffff'}" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/>`;
    }).join('');
    return `<svg viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" aria-hidden="true">${paths}</svg>`;
  };

  /** 按路面类型分段的彩色轨迹 SVG（支持多段，无路面分段时回退单色） */
  art.trackColored = function (input, surfaces, w, h, fallbackColor, bg) {
    const W = w || 900, H = h || 500;
    let out = contourBg(W, H, bg || '#EFECE4');
    const segs = geo.normalizeSegments(input);
    if (!segs.length) {
      return `<svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="xMidYMid meet" xmlns="http://www.w3.org/2000/svg">${out}</svg>`;
    }
    const allPts = geo.flattenSegments(segs);
    const bounds = geo.bounds(allPts);
    const color = fallbackColor || '#1C6F59';

    if (segs.length === 1 && surfaces && surfaces.length) {
      const pts = segs[0];
      const proj = geo.project(pts, W, H, 34, bounds);
      const step = Math.max(1, Math.ceil(pts.length / 1200));
      const buildPath = (from, to) => {
        let d = '';
        for (let i = from; i <= to; i += step) {
          const q = proj[i]; if (!q) continue;
          d += (d ? ' L' : 'M') + q[0].toFixed(1) + ' ' + q[1].toFixed(1);
        }
        const last = proj[to];
        if (last && (to - from) % step) d += ' L' + last[0].toFixed(1) + ' ' + last[1].toFixed(1);
        return d;
      };
      surfaces.forEach(sg => {
        const from = Math.max(0, Math.min(Number(sg.from) || 0, pts.length - 1));
        const to = Math.max(from, Math.min(Number(sg.to) || 0, pts.length - 1));
        const d = buildPath(from, to);
        if (d) {
          out += `<path d="${d}" fill="none" stroke="#fff" stroke-width="8" stroke-linecap="round" stroke-linejoin="round" opacity=".7"/>`;
          out += `<path d="${d}" fill="none" stroke="${WE.SURFACES[sg.type] || color}" stroke-width="4.8" stroke-linecap="round" stroke-linejoin="round"/>`;
        }
      });
      const s = proj[0], e = proj[proj.length - 1];
      out += `<circle cx="${s[0].toFixed(1)}" cy="${s[1].toFixed(1)}" r="7" fill="#fff" stroke="${color}" stroke-width="3.5"/>`;
      out += `<circle cx="${e[0].toFixed(1)}" cy="${e[1].toFixed(1)}" r="7" fill="#D96B27" stroke="#fff" stroke-width="2.5"/>`;
    } else {
      segs.forEach(seg => {
        const proj = geo.project(seg, W, H, 34, bounds);
        const step = Math.max(1, Math.ceil(seg.length / 1200));
        let d = '';
        for (let i = 0; i < proj.length; i += step) d += (d ? ' L' : 'M') + proj[i][0].toFixed(1) + ' ' + proj[i][1].toFixed(1);
        if ((proj.length - 1) % step) d += ' L' + proj[proj.length - 1][0].toFixed(1) + ' ' + proj[proj.length - 1][1].toFixed(1);
        out += `<path d="${d}" fill="none" stroke="#fff" stroke-width="8" stroke-linecap="round" stroke-linejoin="round" opacity=".72"/>`;
        out += `<path d="${d}" fill="none" stroke="${color}" stroke-width="4.8" stroke-linecap="round" stroke-linejoin="round"/>`;
      });
      const firstProj = geo.project(segs[0], W, H, 34, bounds);
      const lastProj = geo.project(segs[segs.length - 1], W, H, 34, bounds);
      const s = firstProj[0], e = lastProj[lastProj.length - 1];
      out += `<circle cx="${s[0].toFixed(1)}" cy="${s[1].toFixed(1)}" r="7" fill="#fff" stroke="${color}" stroke-width="3.5"/>`;
      out += `<circle cx="${e[0].toFixed(1)}" cy="${e[1].toFixed(1)}" r="7" fill="#D96B27" stroke="#fff" stroke-width="2.5"/>`;
    }
    return `<svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="xMidYMid meet" xmlns="http://www.w3.org/2000/svg">${out}</svg>`;
  };

  /** 兼容旧调用的风景插画占位 */
  const palettes = [
    { sky: ['#9CC4D1', '#EFE4CE'], far: '#9FB6AC', mid: '#688F7F', near: '#355E4E', sun: '#FFF3D4' },
    { sky: ['#E9B58C', '#F9E6CD'], far: '#AE9896', mid: '#867177', near: '#48495B', sun: '#FFF4DC' },
    { sky: ['#A9C1DE', '#E7EFEF'], far: '#A8BCBF', mid: '#709094', near: '#3A5E60', sun: '#FFFFFF' },
    { sky: ['#C1D8BE', '#F7EFD6'], far: '#A0BCA0', mid: '#689171', near: '#355E48', sun: '#FFF7DC' }
  ];
  art.scene = function (seed, w, h, label) {
    const rnd = mulberry32(seed * 7919 + 3);
    const p = palettes[Math.abs(seed) % palettes.length];
    const W = w || 400, H = h || 300;
    const ridge = (baseY, amp, step, color, op) => {
      let d = `M0 ${H} L0 ${baseY}`;
      for (let x = 0; x <= W; x += step) {
        const y = baseY - Math.abs(Math.sin(x / step * 1.7 + seed) * amp) - rnd() * amp * .35;
        d += ` L${x} ${y.toFixed(1)}`;
      }
      return `<path d="${d} L${W} ${H} Z" fill="${color}" opacity="${op}"/>`;
    };
    return `<svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="xMidYMid slice" xmlns="http://www.w3.org/2000/svg" role="img" aria-label="${util.esc(label || '山野风景')}">
  <defs><linearGradient id="sk${seed}" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${p.sky[0]}"/><stop offset="1" stop-color="${p.sky[1]}"/></linearGradient></defs>
  <rect width="${W}" height="${H}" fill="url(#sk${seed})"/>
  <circle cx="${W * (.62 + rnd() * .2)}" cy="${H * .25}" r="${H * .09}" fill="${p.sun}" opacity=".85"/>
  ${ridge(H * .58, H * .2, W / 9, p.far, .75)}
  ${ridge(H * .72, H * .24, W / 7, p.mid, .9)}
  ${ridge(H * .88, H * .18, W / 5, p.near, 1)}
</svg>`;
  };

  /* ---------------- 图标 ---------------- */
  const icons = {
    pin: '<path d="M12 21s-7-5.7-7-11a7 7 0 1114 0c0 5.3-7 11-7 11z" fill="none" stroke="currentColor" stroke-width="1.8"/><circle cx="12" cy="10" r="2.5" fill="none" stroke="currentColor" stroke-width="1.8"/>',
    clock: '<circle cx="12" cy="12" r="9" fill="none" stroke="currentColor" stroke-width="1.8"/><path d="M12 7v5l3.5 2" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/>',
    up: '<path d="M12 19V5m0 0l-5 5m5-5l5 5" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"/>',
    down: '<path d="M12 5v14m0 0l-5-5m5 5l5-5" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"/>',
    star: '<path d="M12 3l2.8 5.7 6.2.9-4.5 4.4 1.1 6.2L12 17.3 6.4 20.2l1.1-6.2L3 9.6l6.2-.9z" fill="currentColor"/>',
    route: '<circle cx="6" cy="18" r="3" fill="none" stroke="currentColor" stroke-width="1.8"/><circle cx="18" cy="6" r="3" fill="none" stroke="currentColor" stroke-width="1.8"/><path d="M9 18h4a3 3 0 000-6h-2a3 3 0 010-6h4" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/>',
    download: '<path d="M12 3v12m0 0l-4-4m4 4l4-4M4 19h16" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"/>',
    upload: '<path d="M12 17V5m0 0L8 9m4-4l4 4M4 19h16" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"/>',
    navigate: '<path d="M3 11l18-8-8 18-2-8z" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linejoin="round"/>',
    heart: '<path d="M12 20s-7-4.6-7-10a4 4 0 017-2.6A4 4 0 0119 10c0 5.4-7 10-7 10z" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"/>',
    heartFill: '<path d="M12 20s-7-4.6-7-10a4 4 0 017-2.6A4 4 0 0119 10c0 5.4-7 10-7 10z" fill="currentColor" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round"/>',
    share: '<circle cx="18" cy="5" r="3" fill="none" stroke="currentColor" stroke-width="1.8"/><circle cx="6" cy="12" r="3" fill="none" stroke="currentColor" stroke-width="1.8"/><circle cx="18" cy="19" r="3" fill="none" stroke="currentColor" stroke-width="1.8"/><path d="M8.7 10.6l6.6-4M8.7 13.4l6.6 4" stroke="currentColor" stroke-width="1.7"/>',
    layers: '<path d="M12 3l9 5-9 5-9-5z" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"/><path d="M3 13l9 5 9-5M3 17l9 5 9-5" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round"/>',
    plus: '<path d="M12 5v14M5 12h14" stroke="currentColor" stroke-width="2" stroke-linecap="round"/>',
    check: '<path d="M4 12l5 5L20 6" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/>',
    close: '<path d="M5 5l14 14M19 5L5 19" stroke="currentColor" stroke-width="2" stroke-linecap="round"/>',
    chevron: '<path d="M9 6l6 6-6 6" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>',
    camera: '<rect x="3" y="7" width="18" height="13" rx="2.5" fill="none" stroke="currentColor" stroke-width="1.8"/><circle cx="12" cy="13.5" r="3.5" fill="none" stroke="currentColor" stroke-width="1.8"/><path d="M8 7l1.5-2h5L16 7" fill="none" stroke="currentColor" stroke-width="1.7"/>',
    info: '<circle cx="12" cy="12" r="9" fill="none" stroke="currentColor" stroke-width="1.8"/><path d="M12 11v5m0-8v.5" stroke="currentColor" stroke-width="2" stroke-linecap="round"/>',
    crosshair: '<circle cx="12" cy="12" r="7" fill="none" stroke="currentColor" stroke-width="1.8"/><path d="M12 2v4m0 12v4M2 12h4m12 0h4" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/>',
    flag: '<path d="M5 21V4m0 0h11l-2 4 2 4H5" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/>',
    mountain: '<path d="M3 19l6.5-11 4.5 7 3-4.5L21 19H3z" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"/>',
    sliders: '<path d="M4 6h16M4 12h16M4 18h16" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/><circle cx="9" cy="6" r="2.2" fill="#fff" stroke="currentColor" stroke-width="1.8"/><circle cx="16" cy="12" r="2.2" fill="#fff" stroke="currentColor" stroke-width="1.8"/><circle cx="11" cy="18" r="2.2" fill="#fff" stroke="currentColor" stroke-width="1.8"/>',
    edit: '<path d="M14.5 5.5l4 4L8 20H4v-4L14.5 5.5z" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"/>',
    search: '<circle cx="11" cy="11" r="6.5" fill="none" stroke="currentColor" stroke-width="1.9"/><path d="M16 16l4.5 4.5" stroke="currentColor" stroke-width="1.9" stroke-linecap="round"/>',
    map: '<path d="M3 6l6-2 6 2 6-2v14l-6 2-6-2-6 2z" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"/><path d="M9 4v14M15 6v14" stroke="currentColor" stroke-width="1.6"/>',
    list: '<path d="M8 6h12M8 12h12M8 18h12M4 6h.01M4 12h.01M4 18h.01" stroke="currentColor" stroke-width="2" stroke-linecap="round"/>',
    image: '<rect x="3" y="5" width="18" height="14" rx="2.2" fill="none" stroke="currentColor" stroke-width="1.8"/><circle cx="8.5" cy="10" r="1.5" fill="currentColor"/><path d="M4 17l5-5 4 4 3-3 4 4" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round"/>'
  };
  WE.icon = function (name, size) {
    return `<svg viewBox="0 0 24 24" width="${size || 18}" height="${size || 18}" aria-hidden="true">${icons[name] || ''}</svg>`;
  };

  /* ---------------- 通用 UI：toast / modal / lightbox ---------------- */
  let toastTimer;
  WE.toast = function (msg) {
    const stack = util.$('#toastStack');
    if (!stack) return;
    stack.innerHTML = `<div class="toast">${WE.icon('check', 15)}<span>${util.esc(msg)}</span></div>`;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { stack.innerHTML = ''; }, 2600);
  };

  let activeModalCleanup = null;
  WE.modal = function (opts) {
    const root = util.$('#modalRoot');
    if (!root) return () => {};
    if (activeModalCleanup) { activeModalCleanup(); activeModalCleanup = null; }
    const prevFocus = document.activeElement;
    root.hidden = false;
    root.className = 'modal-root' + (opts.variant ? ' modal-root-' + opts.variant : '');
    const sizeClass = opts.size ? ' modal-' + opts.size : '';
    root.innerHTML = `<div class="modal${sizeClass}" role="dialog" aria-modal="true" aria-label="${util.esc(opts.title || '对话框')}">
      ${opts.hideHeader ? '' : `<div class="modal-head"><h3 class="h3">${util.esc(opts.title || '')}</h3><button class="icon-btn" type="button" data-close aria-label="关闭">${WE.icon('close', 18)}</button></div>`}
      <div class="modal-body">${opts.body || ''}</div>
      ${opts.foot === null ? '' : `<div class="modal-foot">${opts.foot || `<button class="btn btn-ghost" type="button" data-close>关闭</button>`}</div>`}
    </div>`;

    let closed = false;
    const onBackdrop = e => { if (e.target === root) close(); };
    const onKey = e => { if (e.key === 'Escape') { e.preventDefault(); close(); } };
    const close = () => {
      if (closed) return;
      closed = true;
      root.removeEventListener('click', onBackdrop);
      document.removeEventListener('keydown', onKey);
      document.body.style.overflow = '';
      root.hidden = true;
      root.innerHTML = '';
      root.className = 'modal-root';
      activeModalCleanup = null;
      if (opts.onClose) opts.onClose();
      if (prevFocus && typeof prevFocus.focus === 'function' && prevFocus.isConnected) {
        try { prevFocus.focus(); } catch (e) {}
      }
    };
    activeModalCleanup = close;
    document.body.style.overflow = 'hidden';
    util.$$('[data-close]', root).forEach(b => b.addEventListener('click', close));
    root.addEventListener('click', onBackdrop);
    document.addEventListener('keydown', onKey);
    if (opts.onMount) opts.onMount(root, close);
    const focusable = root.querySelector('input:not([type="hidden"]), button, a[href], select, textarea');
    if (focusable && !opts.skipAutoFocus) focusable.focus();
    return close;
  };

  /** 全屏实景图灯箱（支持键盘左右切图、完整版权署名） */
  WE.lightbox = function (photos, startIndex) {
    const valid = (photos || []).filter(p => p && p.variants && p.variants.length);
    if (!valid.length) return;
    let idx = util.clamp(Number(startIndex) || 0, 0, valid.length - 1);
    const renderBody = () => {
      const photo = valid[idx];
      const largest = photo.variants.reduce((best, v) => (!best || v.width > best.width ? v : best), null);
      const src = util.safeUrl(largest.url);
      const sourceUrl = util.safeUrl(photo.sourceUrl);
      const licenseUrl = util.safeUrl(photo.licenseUrl);
      const creditParts = [`摄影 ${util.esc(photo.author || '作者见原图页')}`];
      if (sourceUrl) creditParts.push(`<a href="${util.esc(sourceUrl)}" target="_blank" rel="noopener noreferrer">原图与来源</a>`);
      if (licenseUrl) creditParts.push(`<a href="${util.esc(licenseUrl)}" target="_blank" rel="noopener noreferrer">${util.esc(photo.licenseName || '许可')}</a>`);
      if (photo.changes) creditParts.push(util.esc(photo.changes));
      return `<div class="lightbox-stage">
        <button class="lightbox-close" type="button" data-close aria-label="关闭大图">${WE.icon('close', 20)}</button>
        ${valid.length > 1 ? `<button class="lightbox-nav prev" type="button" data-lb-step="-1" aria-label="上一张">${WE.icon('chevron', 22)}</button>
          <button class="lightbox-nav next" type="button" data-lb-step="1" aria-label="下一张">${WE.icon('chevron', 22)}</button>` : ''}
        <div class="lightbox-img-wrap">
          <img src="${util.esc(src)}" alt="${util.esc(photo.alt || photo.place || '')}" />
        </div>
        <div class="lightbox-meta">
          <div class="lightbox-meta-main">
            <strong>${util.esc(photo.caption || photo.place || '')}</strong>
            <span>${creditParts.join(' · ')}</span>
          </div>
          ${valid.length > 1 ? `<span class="lightbox-counter mono-num">${idx + 1} / ${valid.length}</span>` : ''}
        </div>
      </div>`;
    };
    let onNavKey = null;
    WE.modal({
      title: '照片查看器',
      variant: 'lightbox',
      size: 'lightbox',
      hideHeader: true,
      foot: null,
      body: renderBody(),
      onMount(root, close) {
        const update = () => {
          const body = util.$('.modal-body', root);
          if (!body) return;
          body.innerHTML = renderBody();
          util.$$('[data-close]', body).forEach(b => b.addEventListener('click', close));
          util.$$('[data-lb-step]', body).forEach(b => b.addEventListener('click', () => {
            idx = (idx + Number(b.dataset.lbStep) + valid.length) % valid.length;
            update();
          }));
        };
        update();
        onNavKey = e => {
          if (valid.length <= 1) return;
          if (e.key === 'ArrowLeft') { idx = (idx - 1 + valid.length) % valid.length; update(); }
          else if (e.key === 'ArrowRight') { idx = (idx + 1) % valid.length; update(); }
        };
        document.addEventListener('keydown', onNavKey);
      },
      onClose() {
        if (onNavKey) document.removeEventListener('keydown', onNavKey);
      }
    });
  };

  /* ---------------- 本地存储 ---------------- */
  function storageQuotaError(err) {
    return !!(err && (err.name === 'QuotaExceededError' || err.name === 'NS_ERROR_DOM_QUOTA_REACHED' || err.code === 22));
  }
  function storageWrite(key, value) {
    try {
      localStorage.setItem(key, value);
      return true;
    } catch (err) {
      const message = storageQuotaError(err)
        ? '本地存储空间不足，无法保存。请删除部分轨迹后重试。'
        : '保存失败：浏览器存储不可用';
      if (typeof WE.toast === 'function') WE.toast(message);
      else console.warn(message);
      return false;
    }
  }
  WE.storage = {
    key: 'walkearth_tracks_v1',
    favoriteIds() {
      try {
        const ids = JSON.parse(localStorage.getItem('walkearth_favorites') || '[]');
        return Array.isArray(ids) ? ids : [];
      } catch { return []; }
    },
    toggleFavorite(id) {
      const ids = new Set(this.favoriteIds());
      if (ids.has(id)) ids.delete(id); else ids.add(id);
      return storageWrite('walkearth_favorites', JSON.stringify([...ids])) ? ids.has(id) : null;
    },
    isUninitialized() {
      try { return localStorage.getItem(this.key) === null; } catch { return false; }
    },
    read() {
      try {
        const tracks = JSON.parse(localStorage.getItem(this.key));
        return Array.isArray(tracks) ? tracks.filter(t => t && typeof t === 'object') : [];
      } catch { return []; }
    },
    write(list) { return storageWrite(this.key, JSON.stringify(list)); },
    add(track) { const l = this.read(); l.unshift(track); return this.write(l); },
    update(id, patch) {
      const l = this.read();
      const idx = l.findIndex(t => t.id === id);
      if (idx < 0) return false;
      l[idx] = Object.assign({}, l[idx], patch);
      return this.write(l);
    },
    remove(id) { return this.write(this.read().filter(t => t.id !== id)); }
  };

})(window);
