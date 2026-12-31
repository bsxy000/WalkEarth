/* ============================================================
   core.ts — 坐标转换 / GPX / KML / KMZ / 多段轨迹 / 图形工具 / 通用 UI
   ============================================================ */
import { extractKmlFromKmz, isZipBuffer } from './kmz';
import type { BBox, SceneryPhoto, SurfaceSegment, TrackPoint, TrackSegment } from './types';

/* ---------------- 基础工具 ---------------- */
export const util = {
  $<T extends Element = HTMLElement>(sel: string, root?: ParentNode | null): T | null {
    return (root || document).querySelector<T>(sel);
  },
  $$<T extends Element = HTMLElement>(sel: string, root?: ParentNode | null): T[] {
    return Array.prototype.slice.call((root || document).querySelectorAll<T>(sel));
  },
  esc(s: unknown): string {
    return String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c] || c));
  },
  clamp(v: number, a: number, b: number): number {
    return Math.max(a, Math.min(b, v));
  },
  fmtKm(v: number): string {
    return v >= 100 ? v.toFixed(0) : v.toFixed(1);
  },
  fmtH(v: number): string {
    const h = Math.floor(v);
    const m = Math.round((v - h) * 60);
    return m ? `${h}h${m}m` : `${h}h`;
  },
  fmtDate(ts: number): string {
    const d = new Date(ts);
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  },
  debounce<T extends (...args: never[]) => void>(fn: T, ms: number): (...args: Parameters<T>) => void {
    let t: ReturnType<typeof setTimeout> | undefined;
    return function (this: unknown, ...args: Parameters<T>) {
      if (t) clearTimeout(t);
      t = setTimeout(() => fn.apply(this, args), ms);
    };
  },
  safeUrl(value: string | null | undefined): string {
    if (!value) return '';
    try {
      const base = typeof location !== 'undefined' ? location.href : 'https://walkearth.local/';
      const url = new URL(value, base);
      if ((typeof location !== 'undefined' && url.origin === location.origin) ||
          (url.protocol === 'https:' && !url.username && !url.password)) {
        return url.href;
      }
    } catch { /* 无效链接 */ }
    return '';
  },
  download(content: string | Blob, filename: string, mime?: string): void {
    const blob = content instanceof Blob ? content : new Blob([content], { type: mime || 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url; a.download = filename; document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1200);
  },
  prefersReducedMotion(): boolean {
    return typeof window !== 'undefined' && typeof window.matchMedia === 'function'
      && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  },
};

/* ---------------- 坐标转换：WGS-84 <-> GCJ-02 ---------------- */
const PI = Math.PI;
const A = 6378245.0;
const EE = 0.00669342162296594323;

function outOfChina(lng: number, lat: number): boolean {
  return lng < 72.004 || lng > 137.8347 || lat < 0.8293 || lat > 55.8271;
}
function tLat(x: number, y: number): number {
  let r = -100 + 2 * x + 3 * y + 0.2 * y * y + 0.1 * x * y + 0.2 * Math.sqrt(Math.abs(x));
  r += (20 * Math.sin(6 * x * PI) + 20 * Math.sin(2 * x * PI)) * 2 / 3;
  r += (20 * Math.sin(y * PI) + 40 * Math.sin(y / 3 * PI)) * 2 / 3;
  r += (160 * Math.sin(y / 12 * PI) + 320 * Math.sin(y * PI / 30)) * 2 / 3;
  return r;
}
function tLng(x: number, y: number): number {
  let r = 300 + x + 2 * y + 0.1 * x * x + 0.1 * x * y + 0.1 * Math.sqrt(Math.abs(x));
  r += (20 * Math.sin(6 * x * PI) + 20 * Math.sin(2 * x * PI)) * 2 / 3;
  r += (20 * Math.sin(x * PI) + 40 * Math.sin(x / 3 * PI)) * 2 / 3;
  r += (150 * Math.sin(x / 12 * PI) + 300 * Math.sin(x / 30 * PI)) * 2 / 3;
  return r;
}
function delta(lng: number, lat: number): { dLat: number; dLng: number } {
  let dLat = tLat(lng - 105, lat - 35), dLng = tLng(lng - 105, lat - 35);
  const radLat = lat / 180 * PI;
  const magic = 1 - EE * Math.sin(radLat) * Math.sin(radLat);
  const sqrtMagic = Math.sqrt(magic);
  dLat = (dLat * 180) / ((A * (1 - EE)) / (magic * sqrtMagic) * PI);
  dLng = (dLng * 180) / (A / sqrtMagic * Math.cos(radLat) * PI);
  return { dLat, dLng };
}

export type TrackInput = TrackPoint[] | TrackSegment[] | { segments?: TrackSegment[]; points?: TrackPoint[] } | null | undefined;

export interface ParsedTrack {
  name: string;
  credit?: string | null;
  segments: TrackSegment[];
  points: TrackPoint[];
  coordSystem: 'wgs84' | 'gcj02';
  format: 'gpx' | 'kml' | 'kmz';
}

export const geo = {
  validPoint(lng: number, lat: number): boolean {
    return Number.isFinite(lng) && Number.isFinite(lat) && Math.abs(lng) <= 180 && Math.abs(lat) <= 90;
  },
  wgs2gcj(lng: number, lat: number): [number, number] {
    if (outOfChina(lng, lat)) return [lng, lat];
    const d = delta(lng, lat);
    return [lng + d.dLng, lat + d.dLat];
  },
  gcj2wgs(lng: number, lat: number): [number, number] {
    if (outOfChina(lng, lat)) return [lng, lat];
    let wLng = lng, wLat = lat;
    for (let i = 0; i < 6; i++) {
      const d = delta(wLng, wLat);
      wLng = lng - d.dLng; wLat = lat - d.dLat;
    }
    return [wLng, wLat];
  },
  convertTrack(points: TrackPoint[], to: 'wgs' | 'gcj'): TrackPoint[] {
    const fn = to === 'wgs' ? geo.gcj2wgs : geo.wgs2gcj;
    return points.map(p => {
      const c = fn(p[0], p[1]);
      return p.length > 2 && p[2] !== undefined ? [c[0], c[1], p[2]] : c;
    });
  },
  normalizeSegments(input: TrackInput): TrackSegment[] {
    if (!input) return [];
    if (Array.isArray(input)) {
      if (!input.length) return [];
      const first = input[0];
      if (Array.isArray(first) && typeof first[0] === 'number') {
        return input.length >= 2 ? [input as TrackSegment] : [];
      }
      return (input as TrackSegment[]).filter(seg => Array.isArray(seg) && seg.length >= 2);
    }
    if (Array.isArray(input.segments) && input.segments.length) return geo.normalizeSegments(input.segments);
    if (Array.isArray(input.points) && input.points.length >= 2) return [input.points];
    return [];
  },
  flattenSegments(input: TrackInput): TrackPoint[] {
    const segs = geo.normalizeSegments(input);
    if (segs.length === 1) return segs[0];
    return segs.reduce<TrackPoint[]>((acc, seg) => acc.concat(seg), []);
  },
  convertSegments(segments: TrackInput, to: 'wgs' | 'gcj'): TrackSegment[] {
    return geo.normalizeSegments(segments).map(seg => geo.convertTrack(seg, to));
  },
  haversine(a: TrackPoint | [number, number], b: TrackPoint | [number, number]): number {
    const R = 6371000, rad = PI / 180;
    const dLat = (b[1] - a[1]) * rad, dLng = (b[0] - a[0]) * rad;
    const s = Math.sin(dLat / 2) ** 2 + Math.cos(a[1] * rad) * Math.cos(b[1] * rad) * Math.sin(dLng / 2) ** 2;
    return 2 * R * Math.atan2(Math.sqrt(s), Math.sqrt(1 - s));
  },
  distanceOf(input: TrackInput): number {
    const segs = geo.normalizeSegments(input);
    let d = 0;
    for (const pts of segs) {
      for (let i = 1; i < pts.length; i++) d += geo.haversine(pts[i - 1], pts[i]);
    }
    return d;
  },
  gainOf(input: TrackInput, threshold = 0): number | null {
    const segs = geo.normalizeSegments(input);
    if (!segs.length) return null;
    let total = 0;
    for (const pts of segs) {
      if (!pts.every(p => p.length > 2 && Number.isFinite(p[2]))) return null;
      if (threshold > 0) {
        let ref = pts[0][2] as number;
        for (let i = 1; i < pts.length; i++) {
          const e = pts[i][2] as number;
          if (e - ref >= threshold) { total += e - ref; ref = e; }
          else if (ref - e >= threshold) { ref = e; }
        }
      } else {
        for (let i = 1; i < pts.length; i++) {
          total += Math.max(0, (pts[i][2] as number) - (pts[i - 1][2] as number));
        }
      }
    }
    return Math.round(total);
  },
  samplePoints(points: TrackPoint[], max = 48): TrackPoint[] {
    if (!points || points.length <= 1) return points || [];
    const limit = Math.max(2, max);
    if (points.length <= limit) return points;
    const out: TrackPoint[] = [];
    const last = points.length - 1;
    for (let i = 0; i < limit - 1; i++) out.push(points[Math.round(i * last / (limit - 1))]);
    out.push(points[last]);
    return out;
  },
  boundsOf(input: TrackInput): BBox | null {
    const points = geo.flattenSegments(input);
    if (!points.length) return null;
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const p of points) {
      if (p[0] < minX) minX = p[0];
      if (p[0] > maxX) maxX = p[0];
      if (p[1] < minY) minY = p[1];
      if (p[1] > maxY) maxY = p[1];
    }
    return [minX, minY, maxX, maxY];
  },
  bboxIntersects(bbox: BBox | null | undefined, view: BBox | null | undefined): boolean {
    if (!bbox || !view) return false;
    return bbox[0] <= view[2] && bbox[2] >= view[0] && bbox[1] <= view[3] && bbox[3] >= view[1];
  },
  bounds(input: TrackInput): { minX: number; minY: number; maxX: number; maxY: number } {
    const b = geo.boundsOf(input);
    if (!b) return { minX: 0, minY: 0, maxX: 0, maxY: 0 };
    return { minX: b[0], minY: b[1], maxX: b[2], maxY: b[3] };
  },
  project(
    points: TrackPoint[],
    w: number,
    h: number,
    pad = 16,
    bounds?: { minX: number; minY: number; maxX: number; maxY: number }
  ): [number, number][] {
    const b = bounds || geo.bounds(points);
    const midLat = ((b.minY + b.maxY) / 2) || 30;
    const cosLat = Math.max(0.25, Math.cos(midLat * PI / 180));
    const spanX = Math.max((b.maxX - b.minX) * cosLat, 1e-6);
    const spanY = Math.max(b.maxY - b.minY, 1e-6);
    const scale = Math.min((w - 2 * pad) / spanX, (h - 2 * pad) / spanY);
    const ox = (w - spanX * scale) / 2, oy = (h - spanY * scale) / 2;
    return points.map(p => [ox + (p[0] - b.minX) * cosLat * scale, h - oy - (p[1] - b.minY) * scale]);
  },
  buildGPX(input: TrackInput, name?: string, desc?: string): string {
    const esc = util.esc;
    const segs = geo.normalizeSegments(input);
    const segXml = segs.map(seg => {
      const pts = seg.map(p => `      <trkpt lat="${p[1].toFixed(7)}" lon="${p[0].toFixed(7)}">${p.length > 2 && Number.isFinite(p[2]) ? `\n        <ele>${(p[2] as number).toFixed(1)}</ele>` : ''}\n      </trkpt>`).join('\n');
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
  },
  buildKML(input: TrackInput, name?: string, desc?: string): string {
    const esc = util.esc;
    const segs = geo.normalizeSegments(input);
    const lineOf = (seg: TrackSegment) => {
      const coords = seg.map(p => `${p[0].toFixed(7)},${p[1].toFixed(7)}${p.length > 2 && Number.isFinite(p[2]) ? `,${(p[2] as number).toFixed(1)}` : ''}`).join(' ');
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
  },
  parseGPX(text: string, coordSystem: 'wgs84' | 'gcj02' = 'wgs84'): ParsedTrack {
    const doc = new DOMParser().parseFromString(text, 'application/xml');
    if (doc.querySelector('parsererror')) throw new Error('GPX 文件解析失败');
    const parsePointNode = (n: Element): TrackPoint | null => {
      const lng = parseFloat(n.getAttribute('lon') || ''), lat = parseFloat(n.getAttribute('lat') || '');
      const eleEl = n.getElementsByTagName('ele')[0];
      const ele = eleEl ? parseFloat(eleEl.textContent || '') : NaN;
      if (!geo.validPoint(lng, lat)) return null;
      return Number.isFinite(ele) ? [lng, lat, ele] : [lng, lat];
    };
    const segNodes = Array.from(doc.getElementsByTagName('trkseg'));
    const segments: TrackSegment[] = [];
    for (const seg of segNodes) {
      const pts = Array.from(seg.getElementsByTagName('trkpt')).map(parsePointNode).filter((p): p is TrackPoint => Boolean(p));
      if (pts.length >= 2) segments.push(pts);
    }
    if (!segments.length) {
      const nodes = Array.from(doc.getElementsByTagName('trkpt')).concat(Array.from(doc.getElementsByTagName('rtept')));
      const pts = nodes.map(parsePointNode).filter((p): p is TrackPoint => Boolean(p));
      if (pts.length >= 2) segments.push(pts);
    }
    if (!segments.length) throw new Error('GPX 中至少需要两个有效轨迹点');
    const nameEl = doc.getElementsByTagName('name')[0];
    const credit = doc.querySelector('metadata > desc')?.textContent || null;
    const outSegments = coordSystem === 'gcj02' ? geo.convertSegments(segments, 'wgs') : segments;
    return {
      credit,
      name: (nameEl?.textContent || '').trim() || '导入的轨迹',
      segments: outSegments,
      points: geo.flattenSegments(outSegments),
      coordSystem,
      format: 'gpx',
    };
  },
  parseKML(text: string, coordSystem: 'wgs84' | 'gcj02' = 'gcj02'): ParsedTrack {
    const doc = new DOMParser().parseFromString(text, 'application/xml');
    if (doc.querySelector('parsererror')) throw new Error('KML 文件解析失败');
    const elements = Array.from(doc.getElementsByTagName('*'));
    const localName = (el: Element) => (el.localName || el.nodeName.split(':').pop() || '').toLowerCase();
    const descendants = (el: Element, name: string) => Array.from(el.getElementsByTagName('*')).filter(node => localName(node) === name);
    const lineStrings = elements.filter(el => localName(el) === 'linestring');
    const trackNodes = elements.filter(el => localName(el) === 'track');
    if (!lineStrings.length && !trackNodes.length) throw new Error('KML 中未找到可识别的轨迹坐标（LineString 或 gx:Track）');

    const parseParts = (parts: string[]): TrackPoint | null => {
      if (parts.length < 2) return null;
      const lng = parseFloat(parts[0]), lat = parseFloat(parts[1]);
      const ele = parseFloat(parts[2]);
      if (!geo.validPoint(lng, lat)) return null;
      return Number.isFinite(ele) ? [lng, lat, ele] : [lng, lat];
    };

    const segments: TrackSegment[] = [];
    for (const line of lineStrings) {
      const pts: TrackPoint[] = [];
      for (const node of descendants(line, 'coordinates')) {
        for (const token of (node.textContent || '').trim().split(/\s+/)) {
          const pt = parseParts(token.split(','));
          if (pt) pts.push(pt);
        }
      }
      if (pts.length >= 2) segments.push(pts);
    }
    if (!segments.length) {
      for (const track of trackNodes) {
        const pts: TrackPoint[] = [];
        for (const node of descendants(track, 'coord')) {
          const pt = parseParts((node.textContent || '').trim().split(/[\s,]+/));
          if (pt) pts.push(pt);
        }
        if (pts.length >= 2) segments.push(pts);
      }
    }
    if (!segments.length) throw new Error('至少需要两个有效轨迹点');
    const outSegments = coordSystem === 'wgs84' ? segments : geo.convertSegments(segments, 'wgs');
    const nameEl = elements.find(el => localName(el) === 'name' && (el.textContent || '').trim());
    let name = (nameEl?.textContent || '').trim() || '导入的轨迹';
    try { name = decodeURIComponent(name); } catch { /* 保留原样 */ }
    const description = elements.find(el => localName(el) === 'description');
    return {
      credit: description ? description.textContent : null,
      name,
      segments: outSegments,
      points: geo.flattenSegments(outSegments),
      coordSystem,
      format: 'kml',
    };
  },
  /** 自动识别 GPX / KML / KMZ（支持纯浏览器端直解 KMZ 压缩包） */
  async parseFile(file: File, coordSystem: 'wgs84' | 'gcj02'): Promise<{ parsed: ParsedTrack; rawBuffer: ArrayBuffer }> {
    const rawBuffer = await file.arrayBuffer();
    const lower = file.name.toLowerCase();
    if (/\.kmz$/.test(lower) || isZipBuffer(rawBuffer)) {
      const kmlText = await extractKmlFromKmz(rawBuffer);
      const parsed = geo.parseKML(kmlText, coordSystem);
      return { parsed: { ...parsed, format: 'kmz' }, rawBuffer };
    }
    const text = new TextDecoder('utf-8').decode(rawBuffer);
    const head = text.replace(/^\s+/, '').slice(0, 400).toLowerCase();
    if (/\.kml$/.test(lower) || head.includes('<kml') || head.includes('<coordinates')) {
      return { parsed: geo.parseKML(text, coordSystem), rawBuffer };
    }
    if (/\.gpx$/.test(lower) || head.includes('<gpx') || head.includes('<trkpt')) {
      return { parsed: geo.parseGPX(text, coordSystem), rawBuffer };
    }
    throw new Error('无法识别文件格式，请导入 .gpx、.kml 或 .kmz 文件');
  },
  mulberry32(seed: number): () => number {
    return function () {
      seed |= 0; seed = seed + 0x6D2B79F5 | 0;
      let t = Math.imul(seed ^ seed >>> 15, 1 | seed);
      t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t;
      return ((t ^ t >>> 14) >>> 0) / 4294967296;
    };
  },
  generateTrack(opts: {
    center?: [number, number]; distance?: number; gain?: number;
    shape?: 'loop' | 'point' | 'outback'; seed?: number; n?: number; baseEle?: number;
  }): { points: TrackPoint[]; surfaces: SurfaceSegment[] } {
    const o = Object.assign({ center: [120.13, 30.24] as [number, number], distance: 15, gain: 800, shape: 'loop' as const, seed: 1, n: 200, baseEle: 120 }, opts);
    const rnd = geo.mulberry32(o.seed * 9973 + 17);
    const n = o.n, lat0 = o.center[1], lng0 = o.center[0];
    const kmPerLat = 111.32, kmPerLng = 111.32 * Math.cos(lat0 * PI / 180);
    const phase = rnd() * PI * 2;
    const dir = phase + (rnd() - 0.5) * 0.35;
    const xy: [number, number][] = [];
    const radius = o.shape === 'loop' ? o.distance / (2 * PI) : o.distance * (o.shape === 'point' ? 0.5 : 0.46);

    for (let i = 0; i < n; i++) {
      const t = i / (n - 1);
      let x: number, y: number;
      if (o.shape === 'loop') {
        const a = phase + t * PI * 2;
        const r = radius * (1 + 0.14 * Math.sin(3 * a + o.seed) + 0.08 * Math.sin(7 * a + o.seed * 1.7));
        x = r * Math.cos(a); y = r * Math.sin(a) * 0.86;
      } else if (o.shape === 'outback') {
        const u = t < 0.5 ? t * 2 : (1 - t) * 2;
        const wob = Math.sin(t * PI * 4 + phase) * radius * 0.1;
        x = Math.cos(dir) * radius * u - Math.sin(dir) * wob;
        y = Math.sin(dir) * radius * u + Math.cos(dir) * wob;
      } else {
        x = radius * 2 * t + Math.sin(t * PI * 3 + phase) * radius * 0.12;
        y = Math.sin(t * PI) * radius * 0.5;
      }
      x += Math.sin(t * PI * 37 + phase) * radius * 0.018;
      y += Math.cos(t * PI * 29 + phase * 2) * radius * 0.018;
      xy.push([x, y]);
    }
    let planar = 0;
    for (let i = 1; i < n; i++) planar += Math.hypot(xy[i][0] - xy[i - 1][0], xy[i][1] - xy[i - 1][1]);
    const k = planar > 0 ? o.distance / planar : 1;
    const pts: TrackPoint[] = xy.map(q => [+(lng0 + q[0] * k / kmPerLng).toFixed(6), +(lat0 + q[1] * k / kmPerLat).toFixed(6), 0]);

    const peaks: Array<{ p: number; w: number; h: number }> = [];
    const pc = 2 + (o.seed % 3);
    for (let i = 0; i < pc; i++) peaks.push({ p: 0.12 + (i + rnd() * 0.6) / (pc + 0.4) * 0.76, w: 0.07 + rnd() * 0.1, h: 0.5 + rnd() });
    const raw = pts.map((_, i) => {
      const t = i / (n - 1);
      let v = 0;
      for (const pk of peaks) v += pk.h * Math.exp(-Math.pow((t - pk.p) / pk.w, 2));
      return v + (rnd() - 0.5) * 0.12 + Math.sin(t * PI * 12 + phase) * 0.06;
    });
    let ascent = 0;
    for (let i = 1; i < n; i++) ascent += Math.max(0, raw[i] - raw[i - 1]);
    const scale = ascent > 0 ? o.gain / ascent : 1;
    pts.forEach((p, i) => { (p as [number, number, number])[2] = +(o.baseEle + raw[i] * scale).toFixed(1); });

    const types = ['石阶', '土路', '碎石路', '水泥路', '高山草甸', '木栈道'];
    const cuts = [0, 0.14 + rnd() * 0.08, 0.34 + rnd() * 0.08, 0.56 + rnd() * 0.08, 0.76 + rnd() * 0.06, 1];
    const surfaces: SurfaceSegment[] = [];
    for (let i = 0; i < 6; i++) {
      surfaces.push({ from: Math.round(cuts[i] * (n - 1)), to: Math.round(cuts[i + 1] * (n - 1)), type: types[(i + o.seed) % types.length] });
    }
    return { points: pts, surfaces };
  },
};

export const SURFACES: Record<string, string> = {
  '石阶': '#7F8E9B',
  '土路': '#A67247',
  '碎石路': '#C5A263',
  '水泥路': '#ABB5BC',
  '高山草甸': '#6D9E56',
  '木栈道': '#AA7244',
  '铺装步道': '#5F96BA',
};

/* ---------------- 测绘等高线与轨迹 SVG ---------------- */
function contourBg(W: number, H: number, bg?: string): string {
  return `<rect width="${W}" height="${H}" fill="${bg || '#EFECE4'}"/>
  <g fill="none" stroke="#154C3E" stroke-opacity=".07" stroke-width="1">
    <path d="M-20 ${H * 0.22} Q${W * 0.25} ${H * 0.05} ${W * 0.52} ${H * 0.26} T${W + 20} ${H * 0.18}"/>
    <path d="M-20 ${H * 0.44} Q${W * 0.32} ${H * 0.24} ${W * 0.62} ${H * 0.48} T${W + 20} ${H * 0.40}"/>
    <path d="M-20 ${H * 0.68} Q${W * 0.36} ${H * 0.50} ${W * 0.68} ${H * 0.72} T${W + 20} ${H * 0.66}"/>
    <path d="M-20 ${H * 0.90} Q${W * 0.28} ${H * 0.74} ${W * 0.58} ${H * 0.94} T${W + 20} ${H * 0.86}"/>
  </g>`;
}

export const art = {
  trackThumb(input: TrackInput, w = 400, h = 300, color = '#1C6F59', bg = '#EFECE4'): string {
    const segs = geo.normalizeSegments(input).map(s => geo.samplePoints(s, 48));
    if (!segs.length) return `<svg viewBox="0 0 ${w} ${h}" xmlns="http://www.w3.org/2000/svg">${contourBg(w, h, bg)}</svg>`;
    const bounds = geo.bounds(segs);
    const pad = Math.round(Math.min(w, h) * 0.14);
    const paths = segs.map(seg => {
      const proj = geo.project(seg, w, h, pad, bounds);
      let d = '';
      for (let i = 0; i < proj.length; i++) d += (d ? ' L' : 'M') + proj[i][0].toFixed(1) + ' ' + proj[i][1].toFixed(1);
      return `<path d="${d}" fill="none" stroke="#fff" stroke-width="6.5" stroke-linecap="round" stroke-linejoin="round" opacity=".75"/>` +
             `<path d="${d}" fill="none" stroke="${color}" stroke-width="3.6" stroke-linecap="round" stroke-linejoin="round" opacity=".95"/>`;
    }).join('');
    const firstProj = geo.project(segs[0], w, h, pad, bounds);
    const lastProj = geo.project(segs[segs.length - 1], w, h, pad, bounds);
    const s = firstProj[0], e = lastProj[lastProj.length - 1];
    return `<svg viewBox="0 0 ${w} ${h}" preserveAspectRatio="xMidYMid slice" xmlns="http://www.w3.org/2000/svg">
  ${contourBg(w, h, bg)}
  ${paths}
  <circle cx="${s[0].toFixed(1)}" cy="${s[1].toFixed(1)}" r="5.5" fill="#fff" stroke="${color}" stroke-width="2.8"/>
  <circle cx="${e[0].toFixed(1)}" cy="${e[1].toFixed(1)}" r="5.5" fill="#D96B27" stroke="#fff" stroke-width="2.2"/>
</svg>`;
  },
  trackSilhouette(input: TrackInput, w = 30, h = 30, color = '#ffffff'): string {
    const segs = geo.normalizeSegments(input).map(s => geo.samplePoints(s, 36));
    if (!segs.length) return '';
    const bounds = geo.bounds(segs);
    const paths = segs.map(seg => {
      const proj = geo.project(seg, w, h, 5, bounds);
      let d = '';
      for (let i = 0; i < proj.length; i++) d += (d ? ' L' : 'M') + proj[i][0].toFixed(1) + ' ' + proj[i][1].toFixed(1);
      return `<path d="${d}" fill="none" stroke="${color}" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>`;
    }).join('');
    return `<svg viewBox="0 0 ${w} ${h}" width="${w}" height="${h}" aria-hidden="true">${paths}</svg>`;
  },
  trackColored(input: TrackInput, surfaces?: SurfaceSegment[] | null, w = 900, h = 500, fallbackColor = '#1C6F59', bg = '#EFECE4'): string {
    let out = contourBg(w, h, bg);
    const segs = geo.normalizeSegments(input);
    if (!segs.length) return `<svg viewBox="0 0 ${w} ${h}" preserveAspectRatio="xMidYMid meet" xmlns="http://www.w3.org/2000/svg">${out}</svg>`;
    const bounds = geo.bounds(segs);
    if (segs.length === 1 && surfaces && surfaces.length) {
      const pts = segs[0];
      const proj = geo.project(pts, w, h, 34, bounds);
      const step = Math.max(1, Math.ceil(pts.length / 1200));
      const buildPath = (from: number, to: number) => {
        let d = '';
        for (let i = from; i <= to; i += step) { const q = proj[i]; if (q) d += (d ? ' L' : 'M') + q[0].toFixed(1) + ' ' + q[1].toFixed(1); }
        const last = proj[to];
        if (last && (to - from) % step) d += ' L' + last[0].toFixed(1) + ' ' + last[1].toFixed(1);
        return d;
      };
      for (const sg of surfaces) {
        const from = util.clamp(Number(sg.from) || 0, 0, pts.length - 1);
        const to = util.clamp(Number(sg.to) || 0, from, pts.length - 1);
        const d = buildPath(from, to);
        if (d) {
          out += `<path d="${d}" fill="none" stroke="#fff" stroke-width="8" stroke-linecap="round" stroke-linejoin="round" opacity=".7"/>`;
          out += `<path d="${d}" fill="none" stroke="${SURFACES[sg.type] || fallbackColor}" stroke-width="4.8" stroke-linecap="round" stroke-linejoin="round"/>`;
        }
      }
      const s = proj[0], e = proj[proj.length - 1];
      out += `<circle cx="${s[0].toFixed(1)}" cy="${s[1].toFixed(1)}" r="7" fill="#fff" stroke="${fallbackColor}" stroke-width="3.5"/>`;
      out += `<circle cx="${e[0].toFixed(1)}" cy="${e[1].toFixed(1)}" r="7" fill="#D96B27" stroke="#fff" stroke-width="2.5"/>`;
    } else {
      for (const seg of segs) {
        const proj = geo.project(seg, w, h, 34, bounds);
        const step = Math.max(1, Math.ceil(seg.length / 1200));
        let d = '';
        for (let i = 0; i < proj.length; i += step) d += (d ? ' L' : 'M') + proj[i][0].toFixed(1) + ' ' + proj[i][1].toFixed(1);
        if ((proj.length - 1) % step) d += ' L' + proj[proj.length - 1][0].toFixed(1) + ' ' + proj[proj.length - 1][1].toFixed(1);
        out += `<path d="${d}" fill="none" stroke="#fff" stroke-width="8" stroke-linecap="round" stroke-linejoin="round" opacity=".72"/>`;
        out += `<path d="${d}" fill="none" stroke="${fallbackColor}" stroke-width="4.8" stroke-linecap="round" stroke-linejoin="round"/>`;
      }
      const firstProj = geo.project(segs[0], w, h, 34, bounds);
      const lastProj = geo.project(segs[segs.length - 1], w, h, 34, bounds);
      const s = firstProj[0], e = lastProj[lastProj.length - 1];
      out += `<circle cx="${s[0].toFixed(1)}" cy="${s[1].toFixed(1)}" r="7" fill="#fff" stroke="${fallbackColor}" stroke-width="3.5"/>`;
      out += `<circle cx="${e[0].toFixed(1)}" cy="${e[1].toFixed(1)}" r="7" fill="#D96B27" stroke="#fff" stroke-width="2.5"/>`;
    }
    return `<svg viewBox="0 0 ${w} ${h}" preserveAspectRatio="xMidYMid meet" xmlns="http://www.w3.org/2000/svg">${out}</svg>`;
  },
};

/* ---------------- 图标 ---------------- */
const icons: Record<string, string> = {
  pin: '<path d="M12 21s-7-5.7-7-11a7 7 0 1114 0c0 5.3-7 11-7 11z" fill="none" stroke="currentColor" stroke-width="1.8"/><circle cx="12" cy="10" r="2.5" fill="none" stroke="currentColor" stroke-width="1.8"/>',
  star: '<path d="M12 3l2.8 5.7 6.2.9-4.5 4.4 1.1 6.2L12 17.3 6.4 20.2l1.1-6.2L3 9.6l6.2-.9z" fill="currentColor"/>',
  route: '<circle cx="6" cy="18" r="3" fill="none" stroke="currentColor" stroke-width="1.8"/><circle cx="18" cy="6" r="3" fill="none" stroke="currentColor" stroke-width="1.8"/><path d="M9 18h4a3 3 0 000-6h-2a3 3 0 010-6h4" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/>',
  download: '<path d="M12 3v12m0 0l-4-4m4 4l4-4M4 19h16" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"/>',
  upload: '<path d="M12 17V5m0 0L8 9m4-4l4 4M4 19h16" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"/>',
  navigate: '<path d="M3 11l18-8-8 18-2-8z" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linejoin="round"/>',
  heart: '<path d="M12 20s-7-4.6-7-10a4 4 0 017-2.6A4 4 0 0119 10c0 5.4-7 10-7 10z" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"/>',
  heartFill: '<path d="M12 20s-7-4.6-7-10a4 4 0 017-2.6A4 4 0 0119 10c0 5.4-7 10-7 10z" fill="currentColor" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round"/>',
  share: '<circle cx="18" cy="5" r="3" fill="none" stroke="currentColor" stroke-width="1.8"/><circle cx="6" cy="12" r="3" fill="none" stroke="currentColor" stroke-width="1.8"/><circle cx="18" cy="19" r="3" fill="none" stroke="currentColor" stroke-width="1.8"/><path d="M8.7 10.6l6.6-4M8.7 13.4l6.6 4" stroke="currentColor" stroke-width="1.7"/>',
  layers: '<path d="M12 3l9 5-9 5-9-5z" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"/><path d="M3 13l9 5 9-5M3 17l9 5 9-5" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round"/>',
  check: '<path d="M4 12l5 5L20 6" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/>',
  close: '<path d="M5 5l14 14M19 5L5 19" stroke="currentColor" stroke-width="2" stroke-linecap="round"/>',
  chevron: '<path d="M9 6l6 6-6 6" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>',
  info: '<circle cx="12" cy="12" r="9" fill="none" stroke="currentColor" stroke-width="1.8"/><path d="M12 11v5m0-8v.5" stroke="currentColor" stroke-width="2" stroke-linecap="round"/>',
  crosshair: '<circle cx="12" cy="12" r="7" fill="none" stroke="currentColor" stroke-width="1.8"/><path d="M12 2v4m0 12v4M2 12h4m12 0h4" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/>',
  flag: '<path d="M5 21V4m0 0h11l-2 4 2 4H5" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/>',
  mountain: '<path d="M3 19l6.5-11 4.5 7 3-4.5L21 19H3z" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"/>',
  sliders: '<path d="M4 6h16M4 12h16M4 18h16" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/><circle cx="9" cy="6" r="2.2" fill="#fff" stroke="currentColor" stroke-width="1.8"/><circle cx="16" cy="12" r="2.2" fill="#fff" stroke="currentColor" stroke-width="1.8"/><circle cx="11" cy="18" r="2.2" fill="#fff" stroke="currentColor" stroke-width="1.8"/>',
  edit: '<path d="M14.5 5.5l4 4L8 20H4v-4L14.5 5.5z" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"/>',
  search: '<circle cx="11" cy="11" r="6.5" fill="none" stroke="currentColor" stroke-width="1.9"/><path d="M16 16l4.5 4.5" stroke="currentColor" stroke-width="1.9" stroke-linecap="round"/>',
  map: '<path d="M3 6l6-2 6 2 6-2v14l-6 2-6-2-6 2z" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"/><path d="M9 4v14M15 6v14" stroke="currentColor" stroke-width="1.6"/>',
  list: '<path d="M8 6h12M8 12h12M8 18h12M4 6h.01M4 12h.01M4 18h.01" stroke="currentColor" stroke-width="2" stroke-linecap="round"/>',
  globe: '<circle cx="12" cy="12" r="9" fill="none" stroke="currentColor" stroke-width="1.8"/><ellipse cx="12" cy="12" rx="4.2" ry="9" fill="none" stroke="currentColor" stroke-width="1.6"/><path d="M3.5 9h17M3.5 15h17" stroke="currentColor" stroke-width="1.5"/>',
  chevronDown: '<path d="M6 9l6 6 6-6" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>',
  image: '<rect x="3" y="5" width="18" height="14" rx="2.2" fill="none" stroke="currentColor" stroke-width="1.8"/><circle cx="8.5" cy="10" r="1.5" fill="currentColor"/><path d="M4 17l5-5 4 4 3-3 4 4" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round"/>',
};

export function icon(name: string, size = 18): string {
  return `<svg viewBox="0 0 24 24" width="${size}" height="${size}" aria-hidden="true">${icons[name] || ''}</svg>`;
}

/* ---------------- Toast / Modal / Lightbox ---------------- */
let toastTimer: ReturnType<typeof setTimeout> | undefined;
export function toast(msg: string): void {
  const stack = util.$('#toastStack');
  if (!stack) return;
  stack.innerHTML = `<div class="toast">${icon('check', 15)}<span>${util.esc(msg)}</span></div>`;
  if (toastTimer) clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { stack.innerHTML = ''; }, 2600);
}

export interface ModalOptions {
  title?: string;
  body?: string;
  foot?: string | null;
  size?: 'lg' | 'lightbox';
  variant?: 'lightbox';
  hideHeader?: boolean;
  skipAutoFocus?: boolean;
  onMount?: (root: HTMLElement, close: () => void) => void;
  onClose?: () => void;
}

let activeModalCleanup: (() => void) | null = null;
export function modal(opts: ModalOptions): () => void {
  const root = util.$<HTMLElement>('#modalRoot');
  if (!root) return () => {};
  if (activeModalCleanup) { activeModalCleanup(); activeModalCleanup = null; }
  const prevFocus = document.activeElement as HTMLElement | null;
  root.hidden = false;
  root.className = 'modal-root' + (opts.variant ? ' modal-root-' + opts.variant : '');
  const sizeClass = opts.size ? ' modal-' + opts.size : '';
  root.innerHTML = `<div class="modal${sizeClass}" role="dialog" aria-modal="true" aria-label="${util.esc(opts.title || '对话框')}">
    ${opts.hideHeader ? '' : `<div class="modal-head"><h3 class="h3">${util.esc(opts.title || '')}</h3><button class="icon-btn" type="button" data-close aria-label="关闭">${icon('close', 18)}</button></div>`}
    <div class="modal-body">${opts.body || ''}</div>
    ${opts.foot === null ? '' : `<div class="modal-foot">${opts.foot || `<button class="btn btn-ghost" type="button" data-close>关闭</button>`}</div>`}
  </div>`;

  let closed = false;
  const onBackdrop = (e: MouseEvent) => { if (e.target === root) close(); };
  const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.preventDefault(); close(); } };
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
      try { prevFocus.focus(); } catch { /* ignore */ }
    }
  };
  activeModalCleanup = close;
  document.body.style.overflow = 'hidden';
  util.$$('[data-close]', root).forEach(b => b.addEventListener('click', close));
  root.addEventListener('click', onBackdrop);
  document.addEventListener('keydown', onKey);
  if (opts.onMount) opts.onMount(root, close);
  const focusable = root.querySelector<HTMLElement>('input:not([type="hidden"]), button, a[href], select, textarea');
  if (focusable && !opts.skipAutoFocus) focusable.focus();
  return close;
}

export function lightbox(photos: SceneryPhoto[], startIndex = 0): void {
  const valid = (photos || []).filter(p => p && p.variants && p.variants.length);
  if (!valid.length) return;
  let idx = util.clamp(Number(startIndex) || 0, 0, valid.length - 1);

  const renderBody = () => {
    const photo = valid[idx];
    const largest = photo.variants.reduce((best, v) => (!best || v.width > best.width ? v : best), photo.variants[0]);
    const src = util.safeUrl(largest.url);
    const sourceUrl = util.safeUrl(photo.sourceUrl);
    const licenseUrl = util.safeUrl(photo.licenseUrl);
    const creditParts = [`摄影 ${util.esc(photo.author || '作者见原图页')}`];
    if (sourceUrl) creditParts.push(`<a href="${util.esc(sourceUrl)}" target="_blank" rel="noopener noreferrer">原图与来源</a>`);
    if (licenseUrl) creditParts.push(`<a href="${util.esc(licenseUrl)}" target="_blank" rel="noopener noreferrer">${util.esc(photo.licenseName || '许可')}</a>`);
    if (photo.changes) creditParts.push(util.esc(photo.changes));
    return `<div class="lightbox-stage">
      <button class="lightbox-close" type="button" data-close aria-label="关闭大图">${icon('close', 20)}</button>
      ${valid.length > 1 ? `<button class="lightbox-nav prev" type="button" data-lb-step="-1" aria-label="上一张">${icon('chevron', 22)}</button>
        <button class="lightbox-nav next" type="button" data-lb-step="1" aria-label="下一张">${icon('chevron', 22)}</button>` : ''}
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

  let onNavKey: ((e: KeyboardEvent) => void) | null = null;
  modal({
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
        util.$$<HTMLElement>('[data-lb-step]', body).forEach(b => b.addEventListener('click', () => {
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
    },
  });
}
