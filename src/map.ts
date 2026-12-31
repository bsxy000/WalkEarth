/* ============================================================
   map.ts — 腾讯地图 GL JS 封装（零阻塞热升级 + 可缩放/拖拽测绘等高线地图）
   ============================================================ */
import { geo, SURFACES, util } from './core';
import type { BBox, MapController, MapOptions, MapTrackInput, TrackPoint, TrackSegment } from './types';

declare global {
  interface Window {
    TMap?: Record<string, unknown>;
    _TMapSecurityConfig?: { serviceHost?: string };
  }
}

const PI = Math.PI;
const MIN_DEG_PER_PX = 0.000004;
const MAX_DEG_PER_PX = 0.28;

function svgUri(svg: string): string {
  return 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg);
}
function pinIcon(color: string, inner?: string): string {
  return svgUri(`<svg xmlns="http://www.w3.org/2000/svg" width="28" height="36" viewBox="0 0 28 36">
    <path d="M14 2C7.4 2 2 7.4 2 14c0 8.4 12 20 12 20s12-11.6 12-20C26 7.4 20.6 2 14 2z" fill="${color}" stroke="#fff" stroke-width="2.5"/>
    <circle cx="14" cy="14" r="4.5" fill="${inner || '#fff'}"/></svg>`);
}
function dotIcon(color: string): string {
  return svgUri(`<svg xmlns="http://www.w3.org/2000/svg" width="22" height="22" viewBox="0 0 22 22">
    <circle cx="11" cy="11" r="9" fill="${color}" opacity=".28"/>
    <circle cx="11" cy="11" r="5" fill="${color}" stroke="#fff" stroke-width="2.2"/></svg>`);
}

let hasSDK = false;
let sdkSettled = false;

function loadTencentSDK(): Promise<boolean> {
  if (typeof document === 'undefined') { sdkSettled = true; return Promise.resolve(false); }
  const config = document.getElementById('tencentMapSdk') as HTMLScriptElement | null;
  if (!config) { sdkSettled = true; return Promise.resolve(false); }
  const url = new URL(config.src);
  const proxy = window._TMapSecurityConfig?.serviceHost || '';
  const hasProxy = Boolean(proxy) && !/__WB_[A-Z_]+__/.test(proxy);
  if (!hasProxy) delete window._TMapSecurityConfig;
  if (!hasProxy && !url.searchParams.get('key')?.trim()) {
    sdkSettled = true;
    return Promise.resolve(false);
  }
  return new Promise(resolve => {
    const script = document.createElement('script');
    const finish = (loaded: boolean) => {
      clearTimeout(timeout);
      script.onload = script.onerror = null;
      hasSDK = loaded && typeof (window.TMap as { Map?: unknown } | undefined)?.Map === 'function';
      sdkSettled = true;
      if (!hasSDK) script.remove();
      resolve(hasSDK);
    };
    const timeout = setTimeout(() => finish(false), 5000);
    script.onload = () => finish(true);
    script.onerror = () => finish(false);
    script.src = url.href;
    document.head.appendChild(script);
  });
}

function trackSegments(tr: MapTrackInput | null | undefined): TrackSegment[] {
  return geo.normalizeSegments(tr?.segments || tr?.points);
}

function niceStep(rawDeg: number): number {
  if (rawDeg <= 0) return 0.01;
  const pow = Math.pow(10, Math.floor(Math.log10(rawDeg)));
  const norm = rawDeg / pow;
  const mult = norm < 1.5 ? 1 : norm < 3.5 ? 2 : norm < 7.5 ? 5 : 10;
  return mult * pow;
}

function formatScale(km: number): string {
  if (km >= 10) return `${Math.round(km)} km`;
  if (km >= 1) return `${km.toFixed(1)} km`;
  return `${Math.max(10, Math.round(km * 100) * 10)} m`;
}

function createZoomControls(container: HTMLElement, onZoomIn: () => void, onZoomOut: () => void) {
  const bar = document.createElement('div');
  bar.className = 'map-zoom-controls';
  bar.innerHTML = `<button type="button" class="map-zoom-btn" data-zoom="in" title="放大地图" aria-label="放大地图">+</button>
    <button type="button" class="map-zoom-btn" data-zoom="out" title="缩小地图" aria-label="缩小地图">−</button>`;
  const stop = (e: Event) => e.stopPropagation();
  ['pointerdown', 'mousedown', 'touchstart', 'dblclick', 'wheel'].forEach(ev => {
    bar.addEventListener(ev, stop, { passive: ev === 'touchstart' || ev === 'wheel' });
  });
  const inBtn = bar.querySelector<HTMLButtonElement>('[data-zoom="in"]')!;
  const outBtn = bar.querySelector<HTMLButtonElement>('[data-zoom="out"]')!;
  inBtn.addEventListener('click', e => { e.preventDefault(); e.stopPropagation(); onZoomIn(); });
  outBtn.addEventListener('click', e => { e.preventDefault(); e.stopPropagation(); onZoomOut(); });
  container.appendChild(bar);
  return { bar, inBtn, outBtn };
}

/* ---------------- 腾讯地图实现 ---------------- */
/* eslint-disable @typescript-eslint/no-explicit-any */
class TMapController implements MapController {
  private el: HTMLElement;
  private opts: MapOptions;
  private map: any;
  private layers: any[] = [];
  private hoverLayer: any = null;
  private hlMarker: any = null;
  private pointCache: any[][] = [];
  private targetZoom: number | null = null;
  private zoomResetTimer: ReturnType<typeof setTimeout> | undefined;
  private zoomUi: { bar: HTMLDivElement; inBtn: HTMLButtonElement; outBtn: HTMLButtonElement };
  private idleSync?: () => void;
  private viewHandler?: () => void;

  constructor(el: HTMLElement, opts: MapOptions = {}) {
    this.el = el;
    this.opts = opts;
    const T = window.TMap as any;
    const centerWgs = opts.center || [116.397, 39.908];
    const c = geo.wgs2gcj(centerWgs[0], centerWgs[1]);
    this.map = new T.Map(el, {
      center: new T.LatLng(c[1], c[0]),
      zoom: opts.zoom || 12,
      pitch: 0,
      scrollable: true,
      draggable: true,
      doubleClickZoom: true,
      showControl: false,
    });
    this.zoomUi = createZoomControls(el, () => this.zoomBy(1), () => this.zoomBy(-1));
    if (typeof this.map.on === 'function') {
      this.idleSync = () => { this.targetZoom = null; this.syncZoomButtons(); };
      this.map.on('idle', this.idleSync);
      if (opts.onViewChange) {
        this.viewHandler = util.debounce(() => {
          const b = this.getViewBoundsWgs();
          if (b && this.opts.onViewChange) this.opts.onViewChange(b);
        }, 220);
        this.map.on('idle', this.viewHandler);
      }
    }
  }

  private syncZoomButtons(): void {
    try {
      const z = this.targetZoom != null ? this.targetZoom : this.map.getZoom();
      this.zoomUi.inBtn.disabled = z >= 20;
      this.zoomUi.outBtn.disabled = z <= 3;
    } catch { /* ignore */ }
  }

  zoomBy(delta: number): void {
    try {
      const base = this.targetZoom != null ? this.targetZoom : this.map.getZoom();
      const next = util.clamp(Math.round((base + delta) * 10) / 10, 3, 20);
      this.targetZoom = next;
      if (this.zoomResetTimer) clearTimeout(this.zoomResetTimer);
      this.zoomResetTimer = setTimeout(() => { this.targetZoom = null; }, 450);
      if (typeof this.map.easeTo === 'function') this.map.easeTo({ zoom: next }, { duration: 150 });
      else this.map.setZoom(next);
      this.syncZoomButtons();
    } catch { /* ignore */ }
  }

  private clearHover(): void {
    if (this.hoverLayer) {
      try { this.hoverLayer.setMap(null); } catch { /* ignore */ }
      this.hoverLayer = null;
    }
  }

  clear(): void {
    this.clearHover();
    this.layers.forEach(l => { try { l.setMap(null); } catch { /* ignore */ } });
    this.layers = [];
    this.pointCache = [];
    if (this.hlMarker) { try { this.hlMarker.setMap(null); } catch { /* ignore */ } this.hlMarker = null; }
  }

  setTracks(tracks: MapTrackInput[]): void {
    this.clear();
    const T = window.TMap as any;
    (tracks || []).forEach((tr, ti) => {
      const segs = trackSegments(tr);
      if (!segs.length) return;
      const gcjSegs = segs.map(seg => seg.map(p => { const c = geo.wgs2gcj(p[0], p[1]); return new T.LatLng(c[1], c[0]); }));
      gcjSegs.forEach(pts => this.pointCache.push(pts));

      if (gcjSegs.length === 1 && tr.surfaces && tr.surfaces.length) {
        const pts = gcjSegs[0];
        const styles: Record<string, any> = {};
        const geoms: any[] = [];
        const sw = Math.max(1, Math.round(tr.width || 6));
        const bw = Math.max(0, Math.round(tr.borderWidth != null ? tr.borderWidth : 1));
        tr.surfaces.forEach((sg, i) => {
          const color = SURFACES[sg.type] || (tr.color || '#1C6F59');
          const sid = 's' + ti + '_' + i;
          styles[sid] = new T.PolylineStyle({ color, width: sw, borderWidth: bw, borderColor: '#ffffff', lineCap: 'round', opacity: tr.opacity == null ? 1 : tr.opacity });
          const sub = pts.slice(sg.from, Math.min(sg.to + 1, pts.length));
          if (sub.length > 1) geoms.push({ id: sid + 'g', styleId: sid, paths: sub });
        });
        if (geoms.length) {
          const layer = new T.MultiPolyline({ map: this.map, styles, geometries: geoms });
          if (tr.id && this.opts.onTrackClick) layer.on('click', () => this.opts.onTrackClick!(tr.id!));
          this.layers.push(layer);
        }
      } else {
        const sid = 't' + ti;
        const styles: Record<string, any> = {};
        styles[sid] = new T.PolylineStyle({
          color: tr.color || '#1C6F59',
          width: Math.max(1, Math.round(tr.width || 6)),
          borderWidth: Math.max(0, Math.round(tr.borderWidth != null ? tr.borderWidth : 2)),
          borderColor: tr.borderColor || '#ffffff', lineCap: 'round',
          opacity: tr.opacity == null ? 1 : tr.opacity,
        });
        const geoms = gcjSegs.map((pts, si) => ({ id: 'g' + ti + '_' + si, styleId: sid, paths: pts }));
        const layer = new T.MultiPolyline({ map: this.map, styles, geometries: geoms });
        if (tr.id && this.opts.onTrackClick) layer.on('click', () => this.opts.onTrackClick!(tr.id!));
        this.layers.push(layer);
      }

      if (tr.showEndpoints !== false) {
        const firstSeg = gcjSegs[0], lastSeg = gcjSegs[gcjSegs.length - 1];
        const styles = {
          start: new T.MarkerStyle({ width: 28, height: 36, anchor: { x: 14, y: 34 }, src: pinIcon('#1C6F59') }),
          end: new T.MarkerStyle({ width: 28, height: 36, anchor: { x: 14, y: 34 }, src: pinIcon('#D96B27') }),
        };
        const mk = new T.MultiMarker({
          map: this.map, styles,
          geometries: [
            { id: 'start' + ti, styleId: 'start', position: firstSeg[0] },
            { id: 'end' + ti, styleId: 'end', position: lastSeg[lastSeg.length - 1] },
          ],
        });
        if (tr.id && this.opts.onTrackClick) mk.on('click', () => this.opts.onTrackClick!(tr.id!));
        this.layers.push(mk);
      }
    });
  }

  setHoverTrack(tr: MapTrackInput | null): void {
    this.clearHover();
    const segs = trackSegments(tr);
    if (!segs.length) return;
    const T = window.TMap as any;
    const gcjSegs = segs.map(seg => seg.map(p => { const c = geo.wgs2gcj(p[0], p[1]); return new T.LatLng(c[1], c[0]); }));
    const styles = {
      hv: new T.PolylineStyle({
        color: tr?.color || '#0C352A',
        width: Math.max(1, Math.round(tr?.width || 9)),
        borderWidth: 2,
        borderColor: '#ffffff',
        lineCap: 'round',
        opacity: 1,
      }),
    };
    const geometries = gcjSegs.map((pts, i) => ({ id: 'hv_' + i, styleId: 'hv', paths: pts }));
    this.hoverLayer = new T.MultiPolyline({ map: this.map, styles, geometries });
  }

  focus(input: TrackSegment[] | TrackPoint[]): void {
    const wgsPoints = geo.flattenSegments(input);
    if (!wgsPoints.length) return;
    const T = window.TMap as any;
    const b = new T.LatLngBounds();
    wgsPoints.forEach(p => { const c = geo.wgs2gcj(p[0], p[1]); b.extend(new T.LatLng(c[1], c[0])); });
    if (b.isEmpty()) return;
    this.targetZoom = null;
    const rect = this.el.getBoundingClientRect();
    const pad = Math.max(28, Math.min(72, Math.round(Math.min(rect.width || 800, rect.height || 600) * 0.1)));
    try { this.map.fitBounds(b, { padding: pad }); }
    catch { try { this.map.fitBounds(b); } catch { /* ignore */ } }
  }

  focusAll(): void {
    const all = ([] as any[]).concat(...this.pointCache);
    if (!all.length) return;
    const T = window.TMap as any;
    const b = new T.LatLngBounds();
    all.forEach(p => b.extend(p));
    if (b.isEmpty()) return;
    this.targetZoom = null;
    const rect = this.el.getBoundingClientRect();
    const pad = Math.max(28, Math.min(72, Math.round(Math.min(rect.width || 800, rect.height || 600) * 0.1)));
    try { this.map.fitBounds(b, { padding: pad }); }
    catch { try { this.map.fitBounds(b); } catch { /* ignore */ } }
  }

  highlight(points: TrackPoint[], index: number): void {
    if (!points || index < 0 || index >= points.length) return;
    const T = window.TMap as any;
    const c = geo.wgs2gcj(points[index][0], points[index][1]);
    const pos = new T.LatLng(c[1], c[0]);
    if (!this.hlMarker) {
      const styles = { hl: new T.MarkerStyle({ width: 22, height: 22, anchor: { x: 11, y: 11 }, src: dotIcon('#D96B27') }) };
      this.hlMarker = new T.MultiMarker({ map: this.map, styles, geometries: [{ id: 'hl', styleId: 'hl', position: pos }] });
      this.layers.push(this.hlMarker);
    } else {
      this.hlMarker.updateGeometries([{ id: 'hl', styleId: 'hl', position: pos }]);
    }
  }

  clearHighlight(): void {
    if (this.hlMarker) {
      try { this.hlMarker.setMap(null); } catch { /* ignore */ }
      this.layers = this.layers.filter(l => l !== this.hlMarker);
      this.hlMarker = null;
    }
  }

  getViewBoundsWgs(): BBox | null {
    try {
      const bounds = this.map.getBounds && this.map.getBounds();
      if (!bounds) return null;
      const sw = bounds.getSouthWest ? bounds.getSouthWest() : bounds.sw;
      const ne = bounds.getNorthEast ? bounds.getNorthEast() : bounds.ne;
      if (!sw || !ne) return null;
      const lngOf = (pt: any) => (typeof pt.getLng === 'function' ? pt.getLng() : pt.lng);
      const latOf = (pt: any) => (typeof pt.getLat === 'function' ? pt.getLat() : pt.lat);
      const swWgs = geo.gcj2wgs(lngOf(sw), latOf(sw));
      const neWgs = geo.gcj2wgs(lngOf(ne), latOf(ne));
      return [
        Math.min(swWgs[0], neWgs[0]), Math.min(swWgs[1], neWgs[1]),
        Math.max(swWgs[0], neWgs[0]), Math.max(swWgs[1], neWgs[1]),
      ];
    } catch { return null; }
  }

  isRealMap(): boolean { return true; }

  destroy(): void {
    if (this.zoomResetTimer) clearTimeout(this.zoomResetTimer);
    if (typeof this.map.off === 'function') {
      if (this.idleSync) try { this.map.off('idle', this.idleSync); } catch { /* ignore */ }
      if (this.viewHandler) try { this.map.off('idle', this.viewHandler); } catch { /* ignore */ }
    }
    this.zoomUi.bar.remove();
    this.clear();
    try { this.map.destroy(); } catch { /* ignore */ }
  }
}
/* eslint-enable @typescript-eslint/no-explicit-any */

/* ---------------- 交互式测绘等高线 SVG 地图 ---------------- */
class SvgController implements MapController {
  private el: HTMLElement;
  private opts: MapOptions;
  private wrap: HTMLDivElement;
  private svgHost: HTMLDivElement;
  private label: HTMLDivElement;
  private zoomUi: { bar: HTMLDivElement; inBtn: HTMLButtonElement; outBtn: HTMLButtonElement };
  private tracks: MapTrackInput[] = [];
  private hoverTrack: MapTrackInput | null = null;
  private cam: { lng: number; lat: number; degPerPx: number } | null = null;
  private fitInput: TrackPoint[] | null = null;
  private hi: number | null = null;
  private hiPoints: TrackPoint[] | null = null;
  private raf = 0;
  private animRaf = 0;
  private targetDeg: number | null = null;
  private dragMoved = false;
  private notifyView: (() => void) | null;
  private onResize: () => void;
  private ro?: ResizeObserver;
  private cleanupEvents: () => void;

  constructor(el: HTMLElement, opts: MapOptions = {}) {
    this.el = el;
    this.opts = opts;
    this.wrap = document.createElement('div');
    this.wrap.className = 'map-fallback map-interactive';
    this.svgHost = document.createElement('div');
    this.svgHost.style.cssText = 'position:absolute;inset:0;z-index:2';
    this.label = document.createElement('div');
    this.label.className = 'map-fallback-badge';
    this.label.innerHTML = `<span class="topo-dot"></span><span>${sdkSettled ? '等高线交互图 · 滚轮缩放 / 拖拽' : '正在连接底图 · 支持滚轮缩放与拖拽'}</span>`;
    this.wrap.appendChild(this.svgHost);
    this.wrap.appendChild(this.label);
    this.zoomUi = createZoomControls(this.wrap, () => this.zoomBy(1), () => this.zoomBy(-1));
    el.appendChild(this.wrap);

    this.notifyView = opts.onViewChange
      ? util.debounce(() => {
          const b = this.getViewBoundsWgs();
          if (b && this.opts.onViewChange) this.opts.onViewChange(b);
        }, 220)
      : null;

    this.cleanupEvents = this.bindInteractions();
    this.onResize = util.debounce(() => {
      if (!this.cam && this.fitInput) this.fitCameraTo(this.fitInput);
      this.scheduleRender();
    }, 100);
    window.addEventListener('resize', this.onResize);
    if (typeof ResizeObserver === 'function') {
      this.ro = new ResizeObserver(this.onResize);
      this.ro.observe(el);
    }
  }

  setStatus(text: string): void {
    this.label.innerHTML = `<span class="topo-dot"></span><span>${util.esc(text)}</span>`;
  }

  private size() {
    const rect = this.el.getBoundingClientRect();
    return { w: Math.max(rect.width || 800, 260), h: Math.max(rect.height || 500, 220), rect };
  }

  private syncZoomButtons(): void {
    if (!this.cam) return;
    const d = this.targetDeg != null ? this.targetDeg : this.cam.degPerPx;
    this.zoomUi.inBtn.disabled = d <= MIN_DEG_PER_PX * 1.01;
    this.zoomUi.outBtn.disabled = d >= MAX_DEG_PER_PX * 0.99;
  }

  private cancelZoomAnim(): void {
    if (this.animRaf) { cancelAnimationFrame(this.animRaf); this.animRaf = 0; }
    this.targetDeg = null;
  }

  private fitCameraTo(input: TrackSegment[] | TrackPoint[]): void {
    const pts = geo.flattenSegments(input);
    if (!pts.length) return;
    this.cancelZoomAnim();
    const { w, h } = this.size();
    const b = geo.bounds(pts);
    const midLat = (b.minY + b.maxY) / 2;
    const cosLat = Math.max(0.25, Math.cos(midLat * PI / 180));
    const pad = Math.max(40, Math.min(72, Math.round(Math.min(w, h) * 0.12)));
    const spanX = Math.max((b.maxX - b.minX) * cosLat, 0.004);
    const spanY = Math.max(b.maxY - b.minY, 0.004);
    const degPerPx = util.clamp(
      Math.max(spanX / Math.max(80, w - 2 * pad), spanY / Math.max(80, h - 2 * pad)),
      MIN_DEG_PER_PX, MAX_DEG_PER_PX
    );
    this.cam = { lng: (b.minX + b.maxX) / 2, lat: midLat, degPerPx };
    this.syncZoomButtons();
  }

  private zoomAtPoint(px: number, py: number, factor: number, userInitiated: boolean): void {
    if (!this.cam) return;
    this.cancelZoomAnim();
    const { w, h } = this.size();
    const cosLat = Math.max(0.25, Math.cos(this.cam.lat * PI / 180));
    const anchorLng = this.cam.lng + (px - w / 2) * this.cam.degPerPx / cosLat;
    const anchorLat = this.cam.lat - (py - h / 2) * this.cam.degPerPx;
    const nextDeg = util.clamp(this.cam.degPerPx * factor, MIN_DEG_PER_PX, MAX_DEG_PER_PX);
    if (nextDeg === this.cam.degPerPx) { this.syncZoomButtons(); return; }
    this.cam.degPerPx = nextDeg;
    this.cam.lng = anchorLng - (px - w / 2) * nextDeg / cosLat;
    this.cam.lat = util.clamp(anchorLat + (py - h / 2) * nextDeg, -82, 82);
    this.syncZoomButtons();
    this.scheduleRender();
    if (userInitiated && this.notifyView) this.notifyView();
  }

  private animateZoom(px: number, py: number, factor: number): void {
    if (!this.cam) return;
    const { w, h } = this.size();
    const baseDeg = this.targetDeg != null ? this.targetDeg : this.cam.degPerPx;
    const targetDeg = util.clamp(baseDeg * factor, MIN_DEG_PER_PX, MAX_DEG_PER_PX);
    if (Math.abs(targetDeg - this.cam.degPerPx) < 1e-9) { this.syncZoomButtons(); return; }
    this.targetDeg = targetDeg;
    this.syncZoomButtons();

    if (util.prefersReducedMotion()) {
      this.zoomAtPoint(px, py, targetDeg / this.cam.degPerPx, true);
      return;
    }

    if (this.animRaf) cancelAnimationFrame(this.animRaf);
    const startDeg = this.cam.degPerPx;
    const cosLat = Math.max(0.25, Math.cos(this.cam.lat * PI / 180));
    const anchorLng = this.cam.lng + (px - w / 2) * startDeg / cosLat;
    const anchorLat = this.cam.lat - (py - h / 2) * startDeg;
    const startTime = performance.now();
    const duration = 140;

    const tick = (now: number) => {
      if (!this.cam) return;
      const t = Math.min(1, (now - startTime) / duration);
      const ease = 1 - Math.pow(1 - t, 3);
      const curDeg = startDeg * Math.pow(targetDeg / startDeg, ease);
      this.cam.degPerPx = curDeg;
      this.cam.lng = anchorLng - (px - w / 2) * curDeg / cosLat;
      this.cam.lat = util.clamp(anchorLat + (py - h / 2) * curDeg, -82, 82);
      this.render();
      if (t < 1) {
        this.animRaf = requestAnimationFrame(tick);
      } else {
        this.animRaf = 0;
        this.targetDeg = null;
        this.syncZoomButtons();
        if (this.notifyView) this.notifyView();
      }
    };
    this.animRaf = requestAnimationFrame(tick);
  }

  zoomBy(delta: number): void {
    const { w, h } = this.size();
    this.animateZoom(w / 2, h / 2, delta > 0 ? 0.5 : 2.0);
  }

  private bindInteractions(): () => void {
    const wrap = this.wrap;
    const onWheel = (e: WheelEvent) => {
      if (!this.cam) return;
      e.preventDefault();
      const { rect } = this.size();
      const delta = e.deltaMode === 1 ? e.deltaY * 18 : e.deltaMode === 2 ? e.deltaY * 240 : e.deltaY;
      this.zoomAtPoint(e.clientX - rect.left, e.clientY - rect.top, Math.pow(1.0024, util.clamp(delta, -160, 160)), true);
    };
    const onDblClick = (e: MouseEvent) => {
      if (!this.cam || (e.target as Element)?.closest('.map-zoom-controls')) return;
      e.preventDefault();
      const { rect } = this.size();
      this.animateZoom(e.clientX - rect.left, e.clientY - rect.top, 0.5);
    };
    const pointers = new Map<number, { x: number; y: number }>();
    let dragStart: { x: number; y: number; lng: number; lat: number; moved: boolean } | null = null;
    let pinchLast: { dist: number; cx: number; cy: number } | null = null;

    const onPointerDown = (e: PointerEvent) => {
      if (!this.cam || (e.target as Element)?.closest('.map-zoom-controls')) return;
      if (e.pointerType === 'mouse' && e.button !== 0) return;
      this.cancelZoomAnim();
      pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
      try { wrap.setPointerCapture(e.pointerId); } catch { /* ignore */ }
      if (pointers.size === 1) {
        dragStart = { x: e.clientX, y: e.clientY, lng: this.cam.lng, lat: this.cam.lat, moved: false };
        this.dragMoved = false;
        wrap.classList.add('is-panning');
      } else if (pointers.size === 2) {
        dragStart = null;
        const [a, b] = Array.from(pointers.values());
        pinchLast = { dist: Math.hypot(b.x - a.x, b.y - a.y), cx: (a.x + b.x) / 2, cy: (a.y + b.y) / 2 };
      }
    };
    const onPointerMove = (e: PointerEvent) => {
      if (!pointers.has(e.pointerId) || !this.cam) return;
      pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (pointers.size === 2 && pinchLast) {
        const [a, b] = Array.from(pointers.values());
        const dist = Math.hypot(b.x - a.x, b.y - a.y);
        const cx = (a.x + b.x) / 2, cy = (a.y + b.y) / 2;
        if (pinchLast.dist > 8 && dist > 8) {
          const { rect } = this.size();
          this.zoomAtPoint(cx - rect.left, cy - rect.top, pinchLast.dist / dist, true);
        }
        pinchLast = { dist, cx, cy };
        this.dragMoved = true;
        return;
      }
      if (pointers.size === 1 && dragStart) {
        const dx = e.clientX - dragStart.x, dy = e.clientY - dragStart.y;
        if (!dragStart.moved && Math.hypot(dx, dy) > 4) { dragStart.moved = true; this.dragMoved = true; }
        if (dragStart.moved) {
          const cosLat = Math.max(0.25, Math.cos(dragStart.lat * PI / 180));
          this.cam.lng = dragStart.lng - dx * this.cam.degPerPx / cosLat;
          this.cam.lat = util.clamp(dragStart.lat + dy * this.cam.degPerPx, -82, 82);
          this.scheduleRender();
          if (this.notifyView) this.notifyView();
        }
      }
    };
    const onPointerUp = (e: PointerEvent) => {
      pointers.delete(e.pointerId);
      try { wrap.releasePointerCapture(e.pointerId); } catch { /* ignore */ }
      if (pointers.size < 2) pinchLast = null;
      if (pointers.size === 0) {
        dragStart = null;
        wrap.classList.remove('is-panning');
        if (this.dragMoved) setTimeout(() => { this.dragMoved = false; }, 30);
      }
    };

    wrap.addEventListener('wheel', onWheel, { passive: false });
    wrap.addEventListener('dblclick', onDblClick);
    wrap.addEventListener('pointerdown', onPointerDown);
    wrap.addEventListener('pointermove', onPointerMove);
    wrap.addEventListener('pointerup', onPointerUp);
    wrap.addEventListener('pointercancel', onPointerUp);
    return () => {
      wrap.removeEventListener('wheel', onWheel);
      wrap.removeEventListener('dblclick', onDblClick);
      wrap.removeEventListener('pointerdown', onPointerDown);
      wrap.removeEventListener('pointermove', onPointerMove);
      wrap.removeEventListener('pointerup', onPointerUp);
      wrap.removeEventListener('pointercancel', onPointerUp);
    };
  }

  clear(): void {
    this.cancelZoomAnim();
    this.svgHost.innerHTML = '';
    this.tracks = [];
    this.hoverTrack = null;
    this.cam = null;
    this.fitInput = null;
  }

  setTracks(tracks: MapTrackInput[]): void {
    this.tracks = tracks || [];
    this.hoverTrack = null;
    if (!this.cam) {
      const allPts = this.tracks.flatMap(tr => geo.flattenSegments(trackSegments(tr)));
      if (allPts.length) { this.fitInput = allPts; this.fitCameraTo(allPts); }
    }
    this.scheduleRender();
  }

  setHoverTrack(tr: MapTrackInput | null): void {
    this.hoverTrack = tr;
    this.scheduleRender();
  }

  private scheduleRender(): void {
    if (this.raf) return;
    this.raf = requestAnimationFrame(() => { this.raf = 0; this.render(); });
  }

  private render(): void {
    const { w, h } = this.size();
    const allPts = this.tracks.flatMap(tr => geo.flattenSegments(trackSegments(tr)));
    if (!allPts.length) { this.svgHost.innerHTML = ''; return; }
    if (!this.cam) this.fitCameraTo(allPts);
    const cam = this.cam!;
    const cosLat = Math.max(0.25, Math.cos(cam.lat * PI / 180));
    const projPoint = (p: TrackPoint): [number, number] => [
      w / 2 + (p[0] - cam.lng) * cosLat / cam.degPerPx,
      h / 2 - (p[1] - cam.lat) / cam.degPerPx,
    ];

    const viewHalfLng = (w / 2) * cam.degPerPx / cosLat;
    const viewHalfLat = (h / 2) * cam.degPerPx;
    const minLng = cam.lng - viewHalfLng, maxLng = cam.lng + viewHalfLng;
    const minLat = cam.lat - viewHalfLat, maxLat = cam.lat + viewHalfLat;
    const stepLat = niceStep(cam.degPerPx * 110);
    const stepLng = niceStep((cam.degPerPx / cosLat) * 110);

    let gridSvg = '<g fill="none" stroke="#154C3E" stroke-opacity=".075" stroke-width="1">';
    let gridLabels = '<g fill="#66756e" fill-opacity=".68" font-size="9.5" font-family="ui-monospace,Menlo,monospace">';
    for (let x = Math.ceil(minLng / stepLng) * stepLng, guard = 0; x <= maxLng && guard < 24; x += stepLng, guard++) {
      const sx = w / 2 + (x - cam.lng) * cosLat / cam.degPerPx;
      gridSvg += `<line x1="${sx.toFixed(1)}" y1="0" x2="${sx.toFixed(1)}" y2="${h}"/>`;
      if (sx > 48 && sx < w - 48) gridLabels += `<text x="${(sx + 4).toFixed(1)}" y="${h - 6}">${x.toFixed(stepLng < 0.1 ? 2 : 1)}°E</text>`;
    }
    for (let y = Math.ceil(minLat / stepLat) * stepLat, guard = 0; y <= maxLat && guard < 24; y += stepLat, guard++) {
      const sy = h / 2 - (y - cam.lat) / cam.degPerPx;
      gridSvg += `<line x1="0" y1="${sy.toFixed(1)}" x2="${w}" y2="${sy.toFixed(1)}"/>`;
      if (sy > 68 && sy < h - 32) gridLabels += `<text x="8" y="${(sy - 4).toFixed(1)}">${y.toFixed(stepLat < 0.1 ? 2 : 1)}°N</text>`;
    }
    gridSvg += '</g>';
    gridLabels += '</g>';

    const scaleText = formatScale((72 * cam.degPerPx) * 111.32);
    let svg = `<svg viewBox="0 0 ${w} ${h}" style="width:100%;height:100%;display:block">${gridSvg}${gridLabels}`;

    const drawOne = (tr: MapTrackInput, isHover: boolean) => {
      const segs = trackSegments(tr);
      if (!segs.length) return;
      const sw = isHover ? 9 : (tr.width || 5);
      const op = isHover ? 1 : (tr.opacity == null ? 1 : tr.opacity);
      const clickAttr = !isHover && tr.id ? ` data-svg-track="${util.esc(tr.id)}" style="cursor:pointer"` : '';
      svg += `<g${clickAttr}>`;

      if (!isHover && segs.length === 1 && tr.surfaces && tr.surfaces.length) {
        const proj = segs[0].map(projPoint);
        tr.surfaces.forEach(sg => {
          let d = '';
          const from = util.clamp(sg.from, 0, proj.length - 1);
          const to = util.clamp(sg.to, from, proj.length - 1);
          for (let k = from; k <= to; k++) d += (k === from ? 'M' : ' L') + proj[k][0].toFixed(1) + ' ' + proj[k][1].toFixed(1);
          if (d) {
            svg += `<path d="${d}" fill="none" stroke="#fff" stroke-width="${sw + 3}" stroke-linecap="round" stroke-linejoin="round" opacity="${(op * 0.72).toFixed(2)}"/>`;
            svg += `<path d="${d}" fill="none" stroke="${SURFACES[sg.type] || tr.color || '#1C6F59'}" stroke-width="${sw}" stroke-linecap="round" stroke-linejoin="round" opacity="${(op * 0.96).toFixed(2)}"/>`;
          }
        });
      } else {
        segs.forEach(seg => {
          const step = Math.max(1, Math.ceil(seg.length / 1200));
          let d = '';
          for (let k = 0; k < seg.length; k += step) {
            const q = projPoint(seg[k]);
            d += (d ? ' L' : 'M') + q[0].toFixed(1) + ' ' + q[1].toFixed(1);
          }
          if ((seg.length - 1) % step) {
            const q = projPoint(seg[seg.length - 1]);
            d += ' L' + q[0].toFixed(1) + ' ' + q[1].toFixed(1);
          }
          const bw = isHover ? 2 : (tr.borderWidth || 1);
          svg += `<path d="${d}" fill="none" stroke="${tr.borderColor || '#fff'}" stroke-width="${sw + bw * 2}" stroke-linecap="round" stroke-linejoin="round" opacity="${(op * 0.85).toFixed(2)}"/>`;
          svg += `<path d="${d}" fill="none" stroke="${isHover ? '#0C352A' : (tr.color || '#1C6F59')}" stroke-width="${sw}" stroke-linecap="round" stroke-linejoin="round" opacity="${(op * 0.95).toFixed(2)}"/>`;
        });
      }

      const firstSeg = segs[0], lastSeg = segs[segs.length - 1];
      const s = projPoint(firstSeg[0]), e = projPoint(lastSeg[lastSeg.length - 1]);
      if (isHover) {
        svg += `<circle cx="${s[0].toFixed(1)}" cy="${s[1].toFixed(1)}" r="12" fill="#0C352A" opacity=".18"/>`;
        svg += `<circle cx="${s[0].toFixed(1)}" cy="${s[1].toFixed(1)}" r="6" fill="#0C352A" stroke="#fff" stroke-width="2.2"/>`;
      } else if (tr.showEndpoints !== false) {
        const spanPx = Math.hypot(e[0] - s[0], e[1] - s[1]);
        if (spanPx < 14) {
          svg += `<circle cx="${s[0].toFixed(1)}" cy="${s[1].toFixed(1)}" r="6.5" fill="${tr.color || '#1C6F59'}" stroke="#fff" stroke-width="2.4" opacity="${op.toFixed(2)}"/>`;
        } else {
          svg += `<circle cx="${s[0].toFixed(1)}" cy="${s[1].toFixed(1)}" r="6.5" fill="#fff" stroke="#1C6F59" stroke-width="3"/>`;
          svg += `<circle cx="${e[0].toFixed(1)}" cy="${e[1].toFixed(1)}" r="6.5" fill="#D96B27" stroke="#fff" stroke-width="2.4"/>`;
        }
      }
      if (!isHover && tr.label && op >= 0.8) {
        svg += `<g transform="translate(${(s[0] + 10).toFixed(1)}, ${(s[1] + 4).toFixed(1)})">
          <text x="0" y="0" font-size="11" font-weight="650" fill="#16241f" stroke="#f6f5f0" stroke-width="3.5" paint-order="stroke">${util.esc(tr.label)}</text>
        </g>`;
      }
      svg += '</g>';
    };

    this.tracks.forEach(tr => drawOne(tr, false));
    if (this.hoverTrack) drawOne(this.hoverTrack, true);

    if (this.hi != null) {
      const targetPts = this.hiPoints || geo.flattenSegments(trackSegments(this.tracks[0]));
      if (targetPts && targetPts[this.hi]) {
        const q = projPoint(targetPts[this.hi]);
        svg += `<circle cx="${q[0].toFixed(1)}" cy="${q[1].toFixed(1)}" r="11" fill="#D96B27" opacity=".24"/>`;
        svg += `<circle cx="${q[0].toFixed(1)}" cy="${q[1].toFixed(1)}" r="5.5" fill="#D96B27" stroke="#fff" stroke-width="2.2"/>`;
      }
    }

    svg += `<g transform="translate(${w - 30}, 74)" opacity=".6" pointer-events="none">
      <circle cx="0" cy="0" r="13" fill="#F6F5F0" stroke="#154C3E" stroke-width="1"/>
      <path d="M0 -8 L3.2 2 L0 0 L-3.2 2 Z" fill="#154C3E"/>
      <text x="0" y="10.5" text-anchor="middle" font-size="7.5" font-weight="700" fill="#154C3E">N</text>
    </g>`;
    svg += `<g transform="translate(16, ${h - 68})" opacity=".78" pointer-events="none">
      <path d="M0 -4 V0 H72 V-4" fill="none" stroke="#154C3E" stroke-width="1.4"/>
      <text x="36" y="-6" text-anchor="middle" font-size="10" font-weight="680" fill="#154C3E" stroke="#f6f5f0" stroke-width="3" paint-order="stroke">${scaleText}</text>
    </g></svg>`;

    this.svgHost.innerHTML = svg;
    if (this.opts.onTrackClick) {
      util.$$<HTMLElement>('[data-svg-track]', this.svgHost).forEach(node => {
        node.addEventListener('click', () => {
          if (this.dragMoved) return;
          this.opts.onTrackClick!(node.dataset.svgTrack!);
        });
      });
    }
  }

  focus(input: TrackSegment[] | TrackPoint[]): void {
    const pts = geo.flattenSegments(input);
    if (pts.length) { this.fitInput = pts; this.fitCameraTo(pts); this.scheduleRender(); }
  }
  focusAll(): void {
    const allPts = this.tracks.flatMap(tr => geo.flattenSegments(trackSegments(tr)));
    if (allPts.length) { this.fitInput = allPts; this.fitCameraTo(allPts); this.scheduleRender(); }
  }
  highlight(points: TrackPoint[], index: number): void { this.hiPoints = points; this.hi = index; this.scheduleRender(); }
  clearHighlight(): void { this.hi = null; this.hiPoints = null; this.scheduleRender(); }
  getViewBoundsWgs(): BBox | null {
    if (!this.cam) return null;
    const { w, h } = this.size();
    const cosLat = Math.max(0.25, Math.cos(this.cam.lat * PI / 180));
    const halfLng = (w / 2) * this.cam.degPerPx / cosLat;
    const halfLat = (h / 2) * this.cam.degPerPx;
    return [this.cam.lng - halfLng, this.cam.lat - halfLat, this.cam.lng + halfLng, this.cam.lat + halfLat];
  }
  isRealMap(): boolean { return false; }
  destroy(): void {
    this.cancelZoomAnim();
    if (this.raf) cancelAnimationFrame(this.raf);
    window.removeEventListener('resize', this.onResize);
    if (this.ro) this.ro.disconnect();
    this.cleanupEvents();
    this.clear();
    if (this.wrap.parentNode) this.wrap.parentNode.removeChild(this.wrap);
  }
}

/* ---------------- 零阻塞自适应代理控制器 ---------------- */
class AdaptiveMap implements MapController {
  private el: HTMLElement;
  private opts: MapOptions;
  private impl: MapController;
  private destroyed = false;
  private lastTracks: MapTrackInput[] | null = null;
  private lastHover: MapTrackInput | null = null;
  private lastFocus: TrackSegment[] | TrackPoint[] | null = null;
  private lastFocusAll = false;
  private lastHl: [TrackPoint[], number] | null = null;

  constructor(el: HTMLElement, opts: MapOptions, readyPromise: Promise<boolean>) {
    this.el = el;
    this.opts = opts;
    if (hasSDK) {
      try {
        this.impl = new TMapController(el, opts);
        return;
      } catch (e) { console.warn('[WalkEarth] 底图初始化失败，切换为等高线交互地图', e); }
    }
    const svgImpl = new SvgController(el, opts);
    this.impl = svgImpl;
    if (!sdkSettled) {
      readyPromise.then(ok => {
        if (this.destroyed) return;
        if (!ok) { svgImpl.setStatus('等高线交互图 · 滚轮缩放 / 拖拽'); return; }
        try {
          svgImpl.destroy();
          this.impl = new TMapController(this.el, this.opts);
          if (this.lastTracks) this.impl.setTracks(this.lastTracks);
          if (this.lastHover) this.impl.setHoverTrack(this.lastHover);
          if (this.lastFocus) this.impl.focus(this.lastFocus);
          else if (this.lastFocusAll) this.impl.focusAll();
          if (this.lastHl) this.impl.highlight(this.lastHl[0], this.lastHl[1]);
        } catch (e) {
          console.warn('[WalkEarth] 热升级底图失败，保持等高线交互模式', e);
          this.impl = new SvgController(this.el, this.opts);
          if (this.lastTracks) this.impl.setTracks(this.lastTracks);
        }
      });
    }
  }

  clear(): void { this.lastTracks = null; this.lastHover = null; this.lastFocus = null; this.lastHl = null; this.impl.clear(); }
  setTracks(tracks: MapTrackInput[]): void { this.lastTracks = tracks; this.lastHover = null; this.impl.setTracks(tracks); }
  setHoverTrack(tr: MapTrackInput | null): void { this.lastHover = tr; this.impl.setHoverTrack(tr); }
  focus(pts: TrackSegment[] | TrackPoint[]): void { this.lastFocus = pts; this.lastFocusAll = false; this.impl.focus(pts); }
  focusAll(): void { this.lastFocus = null; this.lastFocusAll = true; this.impl.focusAll(); }
  zoomBy(delta: number): void { this.impl.zoomBy(delta); }
  highlight(pts: TrackPoint[], idx: number): void { this.lastHl = [pts, idx]; this.impl.highlight(pts, idx); }
  clearHighlight(): void { this.lastHl = null; this.impl.clearHighlight(); }
  getViewBoundsWgs(): BBox | null { return this.impl.getViewBoundsWgs(); }
  isRealMap(): boolean { return this.impl.isRealMap(); }
  destroy(): void { this.destroyed = true; this.impl.destroy(); }
}

const readyPromise = loadTencentSDK();

export const mapEngine = {
  ready: readyPromise,
  get hasSDK(): boolean { return hasSDK; },
  create(el: HTMLElement | null, opts: MapOptions = {}): MapController | null {
    if (!el) return null;
    return new AdaptiveMap(el, opts, readyPromise);
  },
};
