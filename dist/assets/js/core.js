/* ============================================================
   core.js — 坐标转换 / GPX / 轨迹生成 / 图形工具 / 通用 UI
   全局命名空间 WE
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
    download(content, filename, mime) {
      const blob = new Blob([content], { type: mime || 'text/plain;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url; a.download = filename; document.body.appendChild(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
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

  /* ---------------- GPX ---------------- */
  geo.buildGPX = function (points, name, desc) {
    const esc = util.esc;
    const pts = points.map(p => `      <trkpt lat="${p[1].toFixed(7)}" lon="${p[0].toFixed(7)}">${p.length > 2 ? `\n        <ele>${p[2].toFixed(1)}</ele>` : ''}\n      </trkpt>`).join('\n');
    return `<?xml version="1.0" encoding="UTF-8"?>
<gpx version="1.1" creator="WalkEarth 行迹" xmlns="http://www.topografix.com/GPX/1/1">
  <metadata>
    <name>${esc(name || 'WalkEarth Track')}</name>
    <desc>${esc(desc || '从行迹 WalkEarth 导出，坐标系统 WGS-84')}</desc>
  </metadata>
  <trk>
    <name>${esc(name || 'Track')}</name>
    <trkseg>
${pts}
    </trkseg>
  </trk>
</gpx>`;
  };
  geo.buildKML = function (points, name, desc) {
    const esc = util.esc;
    const coords = points.map(p => `${p[0].toFixed(7)},${p[1].toFixed(7)}${p.length > 2 && Number.isFinite(p[2]) ? `,${p[2].toFixed(1)}` : ''}`).join(' ');
    return `<?xml version="1.0" encoding="UTF-8"?>
<kml xmlns="http://www.opengis.net/kml/2.2">
  <Document>
    <name>${esc(name || 'WalkEarth Track')}</name>
    <description>${esc(desc || '从行迹 WalkEarth 导出，坐标系统 WGS-84')}</description>
    <Placemark>
      <name>${esc(name || 'Track')}</name>
      <LineString><tessellate>1</tessellate><coordinates>${coords}</coordinates></LineString>
    </Placemark>
  </Document>
</kml>`;
  };
  geo.parseGPX = function (text, coordSystem) {
    const doc = new DOMParser().parseFromString(text, 'application/xml');
    if (doc.querySelector('parsererror')) throw new Error('GPX 文件解析失败');
    const nodes = Array.prototype.slice.call(doc.getElementsByTagName('trkpt')).concat(Array.prototype.slice.call(doc.getElementsByTagName('rtept')));
    if (!nodes.length) throw new Error('文件中未找到轨迹点');
    const pts = nodes.map(n => {
      const lng = parseFloat(n.getAttribute('lon')), lat = parseFloat(n.getAttribute('lat'));
      const eleEl = n.getElementsByTagName('ele')[0];
      const ele = eleEl ? parseFloat(eleEl.textContent) : NaN;
      if (!geo.validPoint(lng, lat)) return null;
      return Number.isFinite(ele) ? [lng, lat, ele] : [lng, lat];
    }).filter(Boolean);
    if (pts.length < 2) throw new Error('GPX 中至少需要两个有效轨迹点');
    const nameEl = doc.getElementsByTagName('name')[0];
    const credit = doc.querySelector('metadata > desc')?.textContent;
    const system = coordSystem || 'wgs84';
    const out = system === 'gcj02' ? geo.convertTrack(pts, 'wgs') : pts;
    return { credit, name: nameEl ? nameEl.textContent : '导入的轨迹', points: out, coordSystem: system };
  };

  /* ---------------- KML / KMZ ----------------
     支持标准 LineString/coordinates，以及 Google KML 扩展 gx:Track/gx:coord；
     两步路等轨迹导出常用后者。默认坐标系 GCJ-02。
     KMZ 是 zip 包（内含 doc.kml），需先解压，见 parseTrack 提示。 */
  geo.parseKML = function (text, coordSystem) {
    const doc = new DOMParser().parseFromString(text, 'application/xml');
    if (doc.querySelector('parsererror')) throw new Error('KML 文件解析失败');
    const elements = Array.from(doc.getElementsByTagName('*'));
    const localName = el => (el.localName || el.nodeName.split(':').pop()).toLowerCase();
    const descendants = (el, name) => Array.from(el.getElementsByTagName('*')).filter(node => localName(node) === name);
    const lineStrings = elements.filter(el => localName(el) === 'linestring');
    const coordNodes = lineStrings.flatMap(line => descendants(line, 'coordinates'));
    const trackNodes = elements.filter(el => localName(el) === 'track');
    const trackCoordNodes = trackNodes.flatMap(track => descendants(track, 'coord'));
    if (!coordNodes.length && !trackCoordNodes.length) throw new Error('KML 中未找到可识别的轨迹坐标（LineString 或 gx:Track）');

    const pts = [];
    const appendPoint = parts => {
      if (parts.length < 2) return;
      const lng = parseFloat(parts[0]), lat = parseFloat(parts[1]);
      const ele = parseFloat(parts[2]);
      if (!geo.validPoint(lng, lat)) return;
      pts.push(Number.isFinite(ele) ? [lng, lat, ele] : [lng, lat]);
    };
    coordNodes.forEach(node => {
      (node.textContent || '').trim().split(/\s+/).forEach(token => appendPoint(token.split(',')));
    });
    // gx:Track 中每个 gx:coord 是一组以空格分隔的经度、纬度和海拔。
    if (pts.length < 2) {
      trackCoordNodes.forEach(node => appendPoint((node.textContent || '').trim().split(/[\s,]+/)));
    }
    if (pts.length < 2) throw new Error('至少需要两个有效轨迹点');
    // 两步路默认导出 GCJ-02；项目存储层统一 WGS-84，故默认反解。
    const out = coordSystem === 'wgs84' ? pts : geo.convertTrack(pts, 'wgs');
    const nameEl = elements.find(el => localName(el) === 'name' && (el.textContent || '').trim());
    let name = nameEl ? nameEl.textContent : '导入的轨迹';
    try { name = decodeURIComponent(name); } catch (e) { /* 保留原样 */ }
    const description = elements.find(el => localName(el) === 'description');
    return { credit: description ? description.textContent : null, name: name || '导入的轨迹', points: out, coordSystem: coordSystem || 'gcj02' };
  };

  /** 自动识别 GPX / KML，统一返回 { name, points } */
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
  geo.gainOf = function (points) {
    if (!points.every(p => Number.isFinite(p[2]))) return null;
    return Math.round(points.reduce((sum, p, i) => i ? sum + Math.max(0, p[2] - points[i - 1][2]) : 0, 0));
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
  geo.boundsOf = function (points) {
    if (!points || !points.length) return null;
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
  geo.distanceOf = function (points) {
    let d = 0;
    for (let i = 1; i < points.length; i++) d += geo.haversine(points[i - 1], points[i]);
    return d;
  };
  geo.haversine = function (a, b) {
    const R = 6371000, rad = PI / 180;
    const dLat = (b[1] - a[1]) * rad, dLng = (b[0] - a[0]) * rad;
    const s = Math.sin(dLat / 2) ** 2 + Math.cos(a[1] * rad) * Math.cos(b[1] * rad) * Math.sin(dLng / 2) ** 2;
    return 2 * R * Math.atan2(Math.sqrt(s), Math.sqrt(1 - s));
  };
  geo.bounds = function (points) {
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    points.forEach(p => { minX = Math.min(minX, p[0]); maxX = Math.max(maxX, p[0]); minY = Math.min(minY, p[1]); maxY = Math.max(maxY, p[1]); });
    return { minX, minY, maxX, maxY };
  };
  /** 将轨迹投影到 SVG 视口 */
  geo.project = function (points, w, h, pad, bounds) {
    pad = pad == null ? 16 : pad;
    const b = bounds || geo.bounds(points);
    const spanX = Math.max(b.maxX - b.minX, 1e-6), spanY = Math.max(b.maxY - b.minY, 1e-6);
    const scale = Math.min((w - 2 * pad) / spanX, (h - 2 * pad) / spanY);
    const ox = (w - spanX * scale) / 2, oy = (h - spanY * scale) / 2;
    return points.map(p => [ox + (p[0] - b.minX) * scale, h - oy - (p[1] - b.minY) * scale]);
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

    /* 先在公里平面生成平滑路径，再整体缩放到目标里程：
       逐点白噪声会让路径长度失控（折线来回抖动），这里只用低频摆动。 */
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

    /* 海拔：多峰高斯 + 噪声，然后按目标累计爬升缩放 */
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

    /* 路面分段：komoot 式分层着色依据 */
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
    '石阶':     '#8D9AA6',
    '土路':     '#A9764B',
    '碎石路':   '#C9A86C',
    '水泥路':   '#B9C2C7',
    '高山草甸': '#79A85F',
    '木栈道':   '#B07B4D',
    '铺装步道': '#6FA8C9'
  };

  /* ---------------- SVG 插画工具（无外部图片依赖） ---------------- */
  const art = WE.art = {};
  const palettes = [
    { sky: ['#8FC7D9', '#F2E4C9'], far: '#9FB8AE', mid: '#6D9785', near: '#3F6D5B', sun: '#FFF1C9' },
    { sky: ['#F6B98A', '#FFE8C9'], far: '#B39A9A', mid: '#8E777E', near: '#4F4F63', sun: '#FFF3D6' },
    { sky: ['#A9C5E8', '#E8F1F5'], far: '#AFC4C8', mid: '#77989C', near: '#41686A', sun: '#FFFFFF' },
    { sky: ['#C7E0C2', '#FBF3D8'], far: '#A6C3A2', mid: '#6E9A76', near: '#3D6B51', sun: '#FFF6D8' },
    { sky: ['#B7B6D8', '#F2DCE3'], far: '#AAA6C4', mid: '#79759C', near: '#444167', sun: '#FFF0E4' }
  ];
  /** 生成山地风景 SVG（用作封面/照片/缩略图） */
  art.scene = function (seed, w, h, label) {
    const rnd = mulberry32(seed * 7919 + 3);
    const p = palettes[seed % palettes.length];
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

  /** 单色轨迹缩略图 SVG */
  art.trackThumb = function (points, w, h, color, bg) {
    const W = w || 400, H = h || 300;
    const sampled = geo.samplePoints(points, 48);
    if (!sampled || sampled.length < 2) {
      return `<svg viewBox="0 0 ${W} ${H}" xmlns="http://www.w3.org/2000/svg"><rect width="${W}" height="${H}" fill="${bg || '#e9f1ea'}"/></svg>`;
    }
    const proj = geo.project(sampled, W, H, 22);
    const step = Math.max(1, Math.ceil(proj.length / 1200));
    let d = '';
    for (let i = 0; i < proj.length; i += step) d += (d ? ' L' : 'M') + proj[i][0].toFixed(1) + ' ' + proj[i][1].toFixed(1);
    if ((proj.length - 1) % step) d += ' L' + proj[proj.length - 1][0].toFixed(1) + ' ' + proj[proj.length - 1][1].toFixed(1);
    const s = proj[0], e = proj[proj.length - 1];
    return `<svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="xMidYMid slice" xmlns="http://www.w3.org/2000/svg">
  <rect width="${W}" height="${H}" fill="${bg || '#e9f1ea'}"/>
  <path d="${d}" fill="none" stroke="${color || '#2e9e7b'}" stroke-width="4" stroke-linecap="round" stroke-linejoin="round" opacity=".92"/>
  <circle cx="${s[0].toFixed(1)}" cy="${s[1].toFixed(1)}" r="6" fill="#fff" stroke="${color || '#2e9e7b'}" stroke-width="3"/>
  <circle cx="${e[0].toFixed(1)}" cy="${e[1].toFixed(1)}" r="6" fill="${color || '#2e9e7b'}" stroke="#fff" stroke-width="2.5"/>
</svg>`;
  };

  /**
   * 按路面类型分段的彩色轨迹 SVG（工作台图例对应）。
   * 导入的 GPX 没有路面分段信息：此时回退为单色完整轨迹，
   * 否则只会绘制背景矩形，弹窗里看起来就是一片空白。
   */
  art.trackColored = function (points, surfaces, w, h, fallbackColor) {
    const W = w || 900, H = h || 500;
    let out = `<rect width="${W}" height="${H}" fill="#e9f1ea"/>`;
    if (!points || !points.length) {
      return `<svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="xMidYMid meet" xmlns="http://www.w3.org/2000/svg">${out}</svg>`;
    }
    const proj = geo.project(points, W, H, 30);
    const color = fallbackColor || '#2e9e7b';
    const step = Math.max(1, Math.ceil(points.length / 1200)); // 长轨迹抽稀，避免生成超大 path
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
    const segments = [];
    (surfaces || []).forEach(sg => {
      const from = Math.max(0, Math.min(Number(sg.from) || 0, points.length - 1));
      const to = Math.max(from, Math.min(Number(sg.to) || 0, points.length - 1));
      const d = buildPath(from, to);
      if (d) segments.push(`<path d="${d}" fill="none" stroke="${WE.SURFACES[sg.type] || color}" stroke-width="5" stroke-linecap="round" stroke-linejoin="round"/>`);
    });
    out += segments.length ? segments.join('')
      : `<path d="${buildPath(0, points.length - 1)}" fill="none" stroke="${color}" stroke-width="5" stroke-linecap="round" stroke-linejoin="round"/>`;
    const s = proj[0], e = proj[proj.length - 1];
    out += `<circle cx="${s[0].toFixed(1)}" cy="${s[1].toFixed(1)}" r="7" fill="#fff" stroke="${color}" stroke-width="3.5"/>`;
    out += `<circle cx="${e[0].toFixed(1)}" cy="${e[1].toFixed(1)}" r="7" fill="#ed8b3c" stroke="#fff" stroke-width="2.5"/>`;
    return `<svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="xMidYMid meet" xmlns="http://www.w3.org/2000/svg">${out}</svg>`;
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
    share: '<circle cx="18" cy="5" r="3" fill="none" stroke="currentColor" stroke-width="1.8"/><circle cx="6" cy="12" r="3" fill="none" stroke="currentColor" stroke-width="1.8"/><circle cx="18" cy="19" r="3" fill="none" stroke="currentColor" stroke-width="1.8"/><path d="M8.7 10.6l6.6-4M8.7 13.4l6.6 4" stroke="currentColor" stroke-width="1.7"/>',
    layers: '<path d="M12 3l9 5-9 5-9-5z" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"/><path d="M3 13l9 5 9-5M3 17l9 5 9-5" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round"/>',
    plus: '<path d="M12 5v14M5 12h14" stroke="currentColor" stroke-width="2" stroke-linecap="round"/>',
    check: '<path d="M4 12l5 5L20 6" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/>',
    close: '<path d="M5 5l14 14M19 5L5 19" stroke="currentColor" stroke-width="2" stroke-linecap="round"/>',
    chevron: '<path d="M9 6l6 6-6 6" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>',
    camera: '<rect x="3" y="7" width="18" height="13" rx="2.5" fill="none" stroke="currentColor" stroke-width="1.8"/><circle cx="12" cy="13.5" r="3.5" fill="none" stroke="currentColor" stroke-width="1.8"/><path d="M8 7l1.5-2h5L16 7" fill="none" stroke="currentColor" stroke-width="1.7"/>',
    info: '<circle cx="12" cy="12" r="9" fill="none" stroke="currentColor" stroke-width="1.8"/><path d="M12 11v5m0-8v.5" stroke="currentColor" stroke-width="2" stroke-linecap="round"/>',
    crosshair: '<circle cx="12" cy="12" r="7" fill="none" stroke="currentColor" stroke-width="1.8"/><path d="M12 2v4m0 12v4M2 12h4m12 0h4" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/>',
    flag: '<path d="M5 21V4m0 0h11l-2 4 2 4H5" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/>'
  };
  WE.icon = function (name, size) {
    return `<svg viewBox="0 0 24 24" width="${size || 18}" height="${size || 18}" aria-hidden="true">${icons[name] || ''}</svg>`;
  };

  /* ---------------- 通用 UI：toast / modal ---------------- */
  let toastTimer;
  WE.toast = function (msg) {
    const stack = util.$('#toastStack');
    if (!stack) return;
    stack.innerHTML = `<div class="toast">${WE.icon('check', 16)}<span>${util.esc(msg)}</span></div>`;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { stack.innerHTML = ''; }, 2600);
  };
  WE.modal = function (opts) {
    const root = util.$('#modalRoot');
    root.hidden = false;
    root.innerHTML = `<div class="modal" role="dialog" aria-modal="true">
      <div class="modal-head"><h3 class="h3">${util.esc(opts.title || '')}</h3><button class="icon-btn" data-close>${WE.icon('close', 18)}</button></div>
      <div class="modal-body">${opts.body || ''}</div>
      <div class="modal-foot">${opts.foot || `<button class="btn btn-ghost" data-close>关闭</button>`}</div>
    </div>`;
    const close = () => { root.hidden = true; root.innerHTML = ''; };
    util.$$('[data-close]', root).forEach(b => b.addEventListener('click', close));
    root.addEventListener('click', e => { if (e.target === root) close(); });
    if (opts.onMount) opts.onMount(root, close);
    return close;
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
    remove(id) { return this.write(this.read().filter(t => t.id !== id)); }
  };

})(window);
