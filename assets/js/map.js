/* ============================================================
   map.js — 腾讯地图 GL JS 封装（零阻塞异步热升级 + 可缩放/拖拽测绘等高线地图）
   支持：滚轮光标锚定缩放 / 拖拽平移 / 双击放大 / 双指捏合 / 响应灵敏的 +− 控件 / 多段轨迹 / 独立 Hover 层
   ============================================================ */
(function (global) {
  'use strict';
  const WE = global.WE, geo = WE.geo, util = WE.util;
  const PI = Math.PI;

  function svgUri(svg) { return 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg); }
  function pinIcon(color, inner) {
    return svgUri(`<svg xmlns="http://www.w3.org/2000/svg" width="28" height="36" viewBox="0 0 28 36">
      <path d="M14 2C7.4 2 2 7.4 2 14c0 8.4 12 20 12 20s12-11.6 12-20C26 7.4 20.6 2 14 2z" fill="${color}" stroke="#fff" stroke-width="2.5"/>
      <circle cx="14" cy="14" r="4.5" fill="${inner || '#fff'}"/></svg>`);
  }
  function dotIcon(color) {
    return svgUri(`<svg xmlns="http://www.w3.org/2000/svg" width="22" height="22" viewBox="0 0 22 22">
      <circle cx="11" cy="11" r="9" fill="${color}" opacity=".28"/>
      <circle cx="11" cy="11" r="5" fill="${color}" stroke="#fff" stroke-width="2.2"/></svg>`);
  }

  let hasSDK = false;
  let sdkSettled = false;

  function loadTencentSDK() {
    const config = document.getElementById('tencentMapSdk');
    if (!config) { sdkSettled = true; return Promise.resolve(false); }
    const url = new URL(config.src);
    const proxy = global._TMapSecurityConfig?.serviceHost || '';
    const hasProxy = Boolean(proxy) && !/__WB_[A-Z_]+__/.test(proxy);
    if (!hasProxy) delete global._TMapSecurityConfig;
    if (!hasProxy && !url.searchParams.get('key')?.trim()) {
      sdkSettled = true;
      return Promise.resolve(false);
    }

    return new Promise(resolve => {
      const script = document.createElement('script');
      function finish(loaded) {
        clearTimeout(timeout);
        script.onload = script.onerror = null;
        hasSDK = loaded && typeof global.TMap?.Map === 'function';
        sdkSettled = true;
        if (!hasSDK) script.remove();
        resolve(hasSDK);
      }
      const timeout = setTimeout(() => finish(false), 5000);
      script.onload = () => finish(true);
      script.onerror = () => finish(false);
      script.src = url.href;
      document.head.appendChild(script);
    });
  }

  function trackSegments(tr) {
    return geo.normalizeSegments(tr?.segments || tr?.points);
  }

  function niceStep(rawDeg) {
    if (rawDeg <= 0) return 0.01;
    const pow = Math.pow(10, Math.floor(Math.log10(rawDeg)));
    const norm = rawDeg / pow;
    const mult = norm < 1.5 ? 1 : norm < 3.5 ? 2 : norm < 7.5 ? 5 : 10;
    return mult * pow;
  }

  function formatScale(km) {
    if (km >= 10) return `${Math.round(km)} km`;
    if (km >= 1) return `${km.toFixed(1)} km`;
    const m = Math.max(10, Math.round(km * 1000 / 10) * 10);
    return `${m} m`;
  }

  /* 通用 +/- 缩放浮动控件：隔离鼠标/触控事件，避免被底层地图捕获或触发双击缩放 */
  function createZoomControls(container, onZoomIn, onZoomOut) {
    const bar = document.createElement('div');
    bar.className = 'map-zoom-controls';
    bar.innerHTML = `<button type="button" class="map-zoom-btn" data-zoom="in" title="放大地图" aria-label="放大地图">+</button>
      <button type="button" class="map-zoom-btn" data-zoom="out" title="缩小地图" aria-label="缩小地图">−</button>`;
    const stop = e => e.stopPropagation();
    ['pointerdown', 'mousedown', 'touchstart', 'dblclick', 'wheel'].forEach(ev => {
      bar.addEventListener(ev, stop, { passive: ev === 'touchstart' || ev === 'wheel' });
    });
    const inBtn = bar.querySelector('[data-zoom="in"]');
    const outBtn = bar.querySelector('[data-zoom="out"]');
    inBtn.addEventListener('click', e => { e.preventDefault(); e.stopPropagation(); onZoomIn(); });
    outBtn.addEventListener('click', e => { e.preventDefault(); e.stopPropagation(); onZoomOut(); });
    container.appendChild(bar);
    return { bar, inBtn, outBtn };
  }

  /* ---------------- 腾讯地图实现 ---------------- */
  function TMapController(el, opts) {
    this.el = el;
    this.opts = opts || {};
    const centerWgs = this.opts.center || [116.397, 39.908];
    const c = geo.wgs2gcj(centerWgs[0], centerWgs[1]);
    this.map = new global.TMap.Map(el, {
      center: new global.TMap.LatLng(c[1], c[0]),
      zoom: this.opts.zoom || 12,
      pitch: 0,
      scrollable: true,
      draggable: true,
      doubleClickZoom: true,
      showControl: false
    });
    this.layers = [];
    this.hoverLayer = null;
    this.hlMarker = null;
    this.pointCache = [];
    this._targetZoom = null;
    this._zoomResetTimer = null;
    this._onViewChange = this.opts.onViewChange || null;
    this._viewHandler = null;
    // 挂在 el（isolation 容器内）且 z-index: 1200，严格高于腾讯地图内部 z-index: 1000 交互层
    this._zoomUi = createZoomControls(el, () => this.zoomBy(1), () => this.zoomBy(-1));
    if (typeof this.map.on === 'function') {
      this._idleSync = () => { this._targetZoom = null; this._syncZoomButtons(); };
      this.map.on('idle', this._idleSync);
      if (this._onViewChange) {
        this._viewHandler = util.debounce(() => {
          const b = this.getViewBoundsWgs();
          if (b) this._onViewChange(b);
        }, 220);
        this.map.on('idle', this._viewHandler);
      }
    }
  }
  TMapController.prototype._syncZoomButtons = function () {
    if (!this._zoomUi) return;
    try {
      const z = this._targetZoom != null ? this._targetZoom : this.map.getZoom();
      this._zoomUi.inBtn.disabled = z >= 20;
      this._zoomUi.outBtn.disabled = z <= 3;
    } catch (e) {}
  };
  TMapController.prototype.zoomBy = function (delta) {
    try {
      const base = this._targetZoom != null ? this._targetZoom : this.map.getZoom();
      const next = util.clamp(Math.round((base + delta) * 10) / 10, 3, 20);
      this._targetZoom = next;
      clearTimeout(this._zoomResetTimer);
      this._zoomResetTimer = setTimeout(() => { this._targetZoom = null; }, 450);
      if (typeof this.map.easeTo === 'function') {
        this.map.easeTo({ zoom: next }, { duration: 150 });
      } else {
        this.map.setZoom(next);
      }
      this._syncZoomButtons();
    } catch (e) {}
  };
  TMapController.prototype.clearHover = function () {
    if (this.hoverLayer) {
      try { this.hoverLayer.setMap(null); } catch (e) {}
      this.hoverLayer = null;
    }
  };
  TMapController.prototype.clear = function () {
    this.clearHover();
    this.layers.forEach(l => { try { l.setMap(null); } catch (e) {} });
    this.layers = [];
    this.pointCache = [];
    if (this.hlMarker) { try { this.hlMarker.setMap(null); } catch (e) {} this.hlMarker = null; }
  };
  TMapController.prototype.setTracks = function (tracks) {
    this.clear();
    const T = global.TMap;
    (tracks || []).forEach((tr, ti) => {
      const segs = trackSegments(tr);
      if (!segs.length) return;
      const gcjSegs = segs.map(seg => seg.map(p => { const c = geo.wgs2gcj(p[0], p[1]); return new T.LatLng(c[1], c[0]); }));
      gcjSegs.forEach(pts => this.pointCache.push(pts));

      if (gcjSegs.length === 1 && tr.surfaces && tr.surfaces.length) {
        const pts = gcjSegs[0];
        const styles = {};
        const geoms = [];
        const sw = Math.max(1, Math.round(tr.width || 6));
        const bw = Math.max(0, Math.round(tr.borderWidth != null ? tr.borderWidth : 1));
        tr.surfaces.forEach((sg, i) => {
          const color = WE.SURFACES[sg.type] || (tr.color || '#1C6F59');
          const sid = 's' + ti + '_' + i;
          styles[sid] = new T.PolylineStyle({ color, width: sw, borderWidth: bw, borderColor: '#ffffff', lineCap: 'round', opacity: tr.opacity == null ? 1 : tr.opacity });
          const sub = pts.slice(sg.from, Math.min(sg.to + 1, pts.length));
          if (sub.length > 1) geoms.push({ id: sid + 'g', styleId: sid, paths: sub });
        });
        if (geoms.length) {
          const layer = new T.MultiPolyline({ map: this.map, styles, geometries: geoms });
          if (tr.id && this.opts.onTrackClick) layer.on('click', () => this.opts.onTrackClick(tr.id));
          this.layers.push(layer);
        }
      } else {
        const sid = 't' + ti;
        const styles = {};
        styles[sid] = new T.PolylineStyle({
          color: tr.color || '#1C6F59',
          width: Math.max(1, Math.round(tr.width || 6)),
          borderWidth: Math.max(0, Math.round(tr.borderWidth != null ? tr.borderWidth : 2)),
          borderColor: tr.borderColor || '#ffffff', lineCap: 'round',
          opacity: tr.opacity == null ? 1 : tr.opacity
        });
        const geoms = gcjSegs.map((pts, si) => ({ id: 'g' + ti + '_' + si, styleId: sid, paths: pts }));
        const layer = new T.MultiPolyline({ map: this.map, styles, geometries: geoms });
        if (tr.id && this.opts.onTrackClick) layer.on('click', () => this.opts.onTrackClick(tr.id));
        this.layers.push(layer);
      }

      if (tr.showEndpoints !== false) {
        const firstSeg = gcjSegs[0], lastSeg = gcjSegs[gcjSegs.length - 1];
        const styles = {
          start: new T.MarkerStyle({ width: 28, height: 36, anchor: { x: 14, y: 34 }, src: pinIcon('#1C6F59') }),
          end: new T.MarkerStyle({ width: 28, height: 36, anchor: { x: 14, y: 34 }, src: pinIcon('#D96B27') })
        };
        const mk = new T.MultiMarker({
          map: this.map, styles,
          geometries: [
            { id: 'start' + ti, styleId: 'start', position: firstSeg[0] },
            { id: 'end' + ti, styleId: 'end', position: lastSeg[lastSeg.length - 1] }
          ]
        });
        if (tr.id && this.opts.onTrackClick) mk.on('click', () => this.opts.onTrackClick(tr.id));
        this.layers.push(mk);
      }
    });
  };
  TMapController.prototype.setHoverTrack = function (tr) {
    this.clearHover();
    const segs = trackSegments(tr);
    if (!segs.length) return;
    const T = global.TMap;
    const gcjSegs = segs.map(seg => seg.map(p => { const c = geo.wgs2gcj(p[0], p[1]); return new T.LatLng(c[1], c[0]); }));
    const styles = {
      hv: new T.PolylineStyle({
        color: tr.color || '#0C352A',
        width: Math.max(1, Math.round(tr.width || 9)),
        borderWidth: 2,
        borderColor: '#ffffff',
        lineCap: 'round',
        opacity: 1
      })
    };
    const geometries = gcjSegs.map((pts, i) => ({ id: 'hv_' + i, styleId: 'hv', paths: pts }));
    this.hoverLayer = new T.MultiPolyline({ map: this.map, styles, geometries });
  };
  TMapController.prototype._fit = function (input) {
    const wgsPoints = geo.flattenSegments(input);
    if (!wgsPoints.length) return;
    const T = global.TMap;
    const b = new T.LatLngBounds();
    wgsPoints.forEach(p => { const c = geo.wgs2gcj(p[0], p[1]); b.extend(new T.LatLng(c[1], c[0])); });
    if (b.isEmpty()) return;
    this._targetZoom = null;
    const rect = this.el.getBoundingClientRect();
    const pad = Math.max(28, Math.min(72, Math.round(Math.min(rect.width || 800, rect.height || 600) * 0.1)));
    try { this.map.fitBounds(b, { padding: pad }); }
    catch (e) { try { this.map.fitBounds(b); } catch (e2) {} }
  };
  TMapController.prototype.focus = function (input) { this._fit(input); };
  TMapController.prototype.focusAll = function () {
    const all = [].concat.apply([], this.pointCache);
    if (!all.length) return;
    const b = new global.TMap.LatLngBounds();
    all.forEach(p => b.extend(p));
    if (b.isEmpty()) return;
    this._targetZoom = null;
    const rect = this.el.getBoundingClientRect();
    const pad = Math.max(28, Math.min(72, Math.round(Math.min(rect.width || 800, rect.height || 600) * 0.1)));
    try { this.map.fitBounds(b, { padding: pad }); }
    catch (e) { try { this.map.fitBounds(b); } catch (e2) {} }
  };
  TMapController.prototype.highlight = function (points, index) {
    if (!points || index == null || index < 0 || index >= points.length) return;
    const T = global.TMap;
    const c = geo.wgs2gcj(points[index][0], points[index][1]);
    const pos = new T.LatLng(c[1], c[0]);
    if (!this.hlMarker) {
      const styles = { hl: new T.MarkerStyle({ width: 22, height: 22, anchor: { x: 11, y: 11 }, src: dotIcon('#D96B27') }) };
      this.hlMarker = new T.MultiMarker({ map: this.map, styles, geometries: [{ id: 'hl', styleId: 'hl', position: pos }] });
      this.layers.push(this.hlMarker);
    } else {
      this.hlMarker.updateGeometries([{ id: 'hl', styleId: 'hl', position: pos }]);
    }
  };
  TMapController.prototype.clearHighlight = function () {
    if (this.hlMarker) {
      try { this.hlMarker.setMap(null); } catch (e) {}
      this.layers = this.layers.filter(layer => layer !== this.hlMarker);
      this.hlMarker = null;
    }
  };
  TMapController.prototype.getViewBoundsWgs = function () {
    try {
      const bounds = this.map.getBounds && this.map.getBounds();
      if (!bounds) return null;
      const sw = bounds.getSouthWest ? bounds.getSouthWest() : bounds.sw;
      const ne = bounds.getNorthEast ? bounds.getNorthEast() : bounds.ne;
      if (!sw || !ne) return null;
      const lngOf = pt => (typeof pt.getLng === 'function' ? pt.getLng() : pt.lng);
      const latOf = pt => (typeof pt.getLat === 'function' ? pt.getLat() : pt.lat);
      const swWgs = geo.gcj2wgs(lngOf(sw), latOf(sw));
      const neWgs = geo.gcj2wgs(lngOf(ne), latOf(ne));
      return [
        Math.min(swWgs[0], neWgs[0]), Math.min(swWgs[1], neWgs[1]),
        Math.max(swWgs[0], neWgs[0]), Math.max(swWgs[1], neWgs[1])
      ];
    } catch (e) { return null; }
  };
  TMapController.prototype.destroy = function () {
    clearTimeout(this._zoomResetTimer);
    if (typeof this.map.off === 'function') {
      if (this._idleSync) try { this.map.off('idle', this._idleSync); } catch (e) {}
      if (this._viewHandler) try { this.map.off('idle', this._viewHandler); } catch (e) {}
    }
    if (this._zoomUi && this._zoomUi.bar.parentNode) this._zoomUi.bar.remove();
    this.clear();
    try { this.map.destroy(); } catch (e) {}
  };

  /* ---------------- 交互式测绘等高线 SVG 地图（支持滚轮缩放 / 拖拽 / 捏合 / 2× 平滑按钮缩放） ---------------- */
  const MIN_DEG_PER_PX = 0.000004; // ≈ 0.4 m/px，可细致查看单条步道转弯
  const MAX_DEG_PER_PX = 0.28;     // ≈ 30 km/px，可全览全国范围

  function SvgController(el, opts) {
    this.el = el;
    this.opts = opts || {};
    this.wrap = document.createElement('div');
    this.wrap.className = 'map-fallback map-interactive';
    this.svgHost = document.createElement('div');
    this.svgHost.style.cssText = 'position:absolute;inset:0;z-index:2';
    this.label = document.createElement('div');
    this.label.className = 'map-fallback-badge';
    this.label.innerHTML = `<span class="topo-dot"></span><span>${sdkSettled ? '等高线交互图 · 滚轮缩放 / 拖拽' : '正在连接底图 · 支持滚轮缩放与拖拽'}</span>`;
    this.wrap.appendChild(this.svgHost);
    this.wrap.appendChild(this.label);
    this._zoomUi = createZoomControls(this.wrap, () => this.zoomBy(1), () => this.zoomBy(-1));
    el.appendChild(this.wrap);

    this.tracks = [];
    this.hoverTrack = null;
    this.cam = null; // { lng, lat, degPerPx }
    this._fitInput = null;
    this._hi = null;
    this._hiPoints = null;
    this._raf = 0;
    this._animRaf = 0;
    this._targetDeg = null;
    this._dragMoved = false;
    this._notifyView = this.opts.onViewChange
      ? util.debounce(() => {
          const b = this.getViewBoundsWgs();
          if (b && this.opts.onViewChange) this.opts.onViewChange(b);
        }, 220)
      : null;

    this._bindInteractions();
    this._resize = util.debounce(() => {
      if (!this.cam && this._fitInput) this._fitCameraTo(this._fitInput);
      this.scheduleRender();
    }, 100);
    global.addEventListener('resize', this._resize);
    if (typeof ResizeObserver === 'function') {
      this._ro = new ResizeObserver(this._resize);
      this._ro.observe(el);
    }
  }

  SvgController.prototype._size = function () {
    const rect = this.el.getBoundingClientRect();
    return { w: Math.max(rect.width || 800, 260), h: Math.max(rect.height || 500, 220), rect };
  };

  SvgController.prototype._syncZoomButtons = function () {
    if (!this._zoomUi || !this.cam) return;
    const d = this._targetDeg != null ? this._targetDeg : this.cam.degPerPx;
    this._zoomUi.inBtn.disabled = d <= MIN_DEG_PER_PX * 1.01;
    this._zoomUi.outBtn.disabled = d >= MAX_DEG_PER_PX * 0.99;
  };

  SvgController.prototype._cancelZoomAnim = function () {
    if (this._animRaf) {
      global.cancelAnimationFrame(this._animRaf);
      this._animRaf = 0;
    }
    this._targetDeg = null;
  };

  SvgController.prototype._fitCameraTo = function (input) {
    const pts = geo.flattenSegments(input);
    if (!pts.length) return;
    this._cancelZoomAnim();
    const { w, h } = this._size();
    const b = geo.bounds(pts);
    const midLat = (b.minY + b.maxY) / 2;
    const cosLat = Math.max(0.25, Math.cos(midLat * PI / 180));
    const pad = Math.max(40, Math.min(72, Math.round(Math.min(w, h) * 0.12)));
    const spanX = Math.max((b.maxX - b.minX) * cosLat, 0.004);
    const spanY = Math.max(b.maxY - b.minY, 0.004);
    const degPerPx = util.clamp(
      Math.max(spanX / Math.max(80, w - 2 * pad), spanY / Math.max(80, h - 2 * pad)),
      MIN_DEG_PER_PX,
      MAX_DEG_PER_PX
    );
    this.cam = { lng: (b.minX + b.maxX) / 2, lat: midLat, degPerPx };
    this._syncZoomButtons();
  };

  SvgController.prototype._zoomAtPoint = function (px, py, factor, userInitiated) {
    if (!this.cam) return;
    this._cancelZoomAnim();
    const { w, h } = this._size();
    const cosLat = Math.max(0.25, Math.cos(this.cam.lat * PI / 180));
    const anchorLng = this.cam.lng + (px - w / 2) * this.cam.degPerPx / cosLat;
    const anchorLat = this.cam.lat - (py - h / 2) * this.cam.degPerPx;
    const nextDeg = util.clamp(this.cam.degPerPx * factor, MIN_DEG_PER_PX, MAX_DEG_PER_PX);
    if (nextDeg === this.cam.degPerPx) { this._syncZoomButtons(); return; }
    this.cam.degPerPx = nextDeg;
    this.cam.lng = anchorLng - (px - w / 2) * nextDeg / cosLat;
    this.cam.lat = util.clamp(anchorLat + (py - h / 2) * nextDeg, -82, 82);
    this._syncZoomButtons();
    this.scheduleRender();
    if (userInitiated && this._notifyView) this._notifyView();
  };

  /** 按钮/双击平滑缩放：支持快速连点即时累加（每级标准 2× 缩放） */
  SvgController.prototype._animateZoom = function (px, py, factor) {
    if (!this.cam) return;
    const { w, h } = this._size();
    const baseDeg = this._targetDeg != null ? this._targetDeg : this.cam.degPerPx;
    const targetDeg = util.clamp(baseDeg * factor, MIN_DEG_PER_PX, MAX_DEG_PER_PX);
    if (Math.abs(targetDeg - this.cam.degPerPx) < 1e-9) { this._syncZoomButtons(); return; }

    this._targetDeg = targetDeg;
    this._syncZoomButtons();

    if (util.prefersReducedMotion()) {
      this._zoomAtPoint(px, py, targetDeg / this.cam.degPerPx, true);
      return;
    }

    if (this._animRaf) global.cancelAnimationFrame(this._animRaf);
    const startDeg = this.cam.degPerPx;
    const cosLat = Math.max(0.25, Math.cos(this.cam.lat * PI / 180));
    const anchorLng = this.cam.lng + (px - w / 2) * startDeg / cosLat;
    const anchorLat = this.cam.lat - (py - h / 2) * startDeg;
    const startTime = performance.now();
    const duration = 140;

    const tick = now => {
      const t = Math.min(1, (now - startTime) / duration);
      const ease = 1 - Math.pow(1 - t, 3);
      // 对数空间插值，视觉缩放速度完全均匀
      const curDeg = startDeg * Math.pow(targetDeg / startDeg, ease);
      this.cam.degPerPx = curDeg;
      this.cam.lng = anchorLng - (px - w / 2) * curDeg / cosLat;
      this.cam.lat = util.clamp(anchorLat + (py - h / 2) * curDeg, -82, 82);
      this.render();
      if (t < 1) {
        this._animRaf = global.requestAnimationFrame(tick);
      } else {
        this._animRaf = 0;
        this._targetDeg = null;
        this._syncZoomButtons();
        if (this._notifyView) this._notifyView();
      }
    };
    this._animRaf = global.requestAnimationFrame(tick);
  };

  SvgController.prototype.zoomBy = function (delta) {
    const { w, h } = this._size();
    this._animateZoom(w / 2, h / 2, delta > 0 ? 0.5 : 2.0);
  };

  SvgController.prototype._bindInteractions = function () {
    const wrap = this.wrap;

    // 1. 鼠标滚轮 / 触控板缩放（光标锚定，即时响应）
    this._onWheel = e => {
      if (!this.cam) return;
      e.preventDefault();
      const { rect } = this._size();
      const px = e.clientX - rect.left;
      const py = e.clientY - rect.top;
      const delta = e.deltaMode === 1 ? e.deltaY * 18 : e.deltaMode === 2 ? e.deltaY * 240 : e.deltaY;
      const factor = Math.pow(1.0024, util.clamp(delta, -160, 160));
      this._zoomAtPoint(px, py, factor, true);
    };
    wrap.addEventListener('wheel', this._onWheel, { passive: false });

    // 2. 双击平滑放大 2×（光标锚定）
    this._onDblClick = e => {
      if (!this.cam || e.target.closest('.map-zoom-controls')) return;
      e.preventDefault();
      const { rect } = this._size();
      this._animateZoom(e.clientX - rect.left, e.clientY - rect.top, 0.5);
    };
    wrap.addEventListener('dblclick', this._onDblClick);

    // 3. 指针拖拽平移 & 双指捏合缩放
    const pointers = new Map();
    let dragStart = null;
    let pinchLast = null;

    this._onPointerDown = e => {
      if (!this.cam || e.target.closest('.map-zoom-controls')) return;
      if (e.pointerType === 'mouse' && e.button !== 0) return;
      this._cancelZoomAnim();
      pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
      try { wrap.setPointerCapture(e.pointerId); } catch (err) {}
      if (pointers.size === 1) {
        dragStart = { x: e.clientX, y: e.clientY, lng: this.cam.lng, lat: this.cam.lat, moved: false };
        this._dragMoved = false;
        wrap.classList.add('is-panning');
      } else if (pointers.size === 2) {
        dragStart = null;
        const [a, b] = Array.from(pointers.values());
        pinchLast = { dist: Math.hypot(b.x - a.x, b.y - a.y), cx: (a.x + b.x) / 2, cy: (a.y + b.y) / 2 };
      }
    };

    this._onPointerMove = e => {
      if (!pointers.has(e.pointerId) || !this.cam) return;
      pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });

      if (pointers.size === 2 && pinchLast) {
        const [a, b] = Array.from(pointers.values());
        const dist = Math.hypot(b.x - a.x, b.y - a.y);
        const cx = (a.x + b.x) / 2, cy = (a.y + b.y) / 2;
        if (pinchLast.dist > 8 && dist > 8) {
          const { rect } = this._size();
          const factor = pinchLast.dist / dist;
          this._zoomAtPoint(cx - rect.left, cy - rect.top, factor, true);
        }
        pinchLast = { dist, cx, cy };
        this._dragMoved = true;
        return;
      }

      if (pointers.size === 1 && dragStart) {
        const dx = e.clientX - dragStart.x;
        const dy = e.clientY - dragStart.y;
        if (!dragStart.moved && Math.hypot(dx, dy) > 4) {
          dragStart.moved = true;
          this._dragMoved = true;
        }
        if (dragStart.moved) {
          const cosLat = Math.max(0.25, Math.cos(dragStart.lat * PI / 180));
          this.cam.lng = dragStart.lng - dx * this.cam.degPerPx / cosLat;
          this.cam.lat = util.clamp(dragStart.lat + dy * this.cam.degPerPx, -82, 82);
          this.scheduleRender();
          if (this._notifyView) this._notifyView();
        }
      }
    };

    this._onPointerUp = e => {
      pointers.delete(e.pointerId);
      try { wrap.releasePointerCapture(e.pointerId); } catch (err) {}
      if (pointers.size < 2) pinchLast = null;
      if (pointers.size === 0) {
        dragStart = null;
        wrap.classList.remove('is-panning');
        if (this._dragMoved) {
          setTimeout(() => { this._dragMoved = false; }, 30);
        }
      }
    };

    wrap.addEventListener('pointerdown', this._onPointerDown);
    wrap.addEventListener('pointermove', this._onPointerMove);
    wrap.addEventListener('pointerup', this._onPointerUp);
    wrap.addEventListener('pointercancel', this._onPointerUp);
  };

  SvgController.prototype.setStatus = function (text) {
    if (this.label) this.label.innerHTML = `<span class="topo-dot"></span><span>${util.esc(text)}</span>`;
  };
  SvgController.prototype.clear = function () {
    this._cancelZoomAnim();
    this.svgHost.innerHTML = '';
    this.tracks = [];
    this.hoverTrack = null;
    this.cam = null;
    this._fitInput = null;
  };
  SvgController.prototype.setTracks = function (tracks) {
    this.tracks = tracks || [];
    this.hoverTrack = null;
    if (!this.cam) {
      const allPts = this.tracks.flatMap(tr => geo.flattenSegments(trackSegments(tr)));
      if (allPts.length) {
        this._fitInput = allPts;
        this._fitCameraTo(allPts);
      }
    }
    this.scheduleRender();
  };
  SvgController.prototype.setHoverTrack = function (tr) {
    this.hoverTrack = tr || null;
    this.scheduleRender();
  };
  SvgController.prototype.scheduleRender = function () {
    if (this._raf) return;
    this._raf = global.requestAnimationFrame(() => {
      this._raf = 0;
      this.render();
    });
  };
  SvgController.prototype.render = function () {
    const { w, h } = this._size();
    const allPts = this.tracks.flatMap(tr => geo.flattenSegments(trackSegments(tr)));
    if (!allPts.length) {
      this.svgHost.innerHTML = '';
      return;
    }
    if (!this.cam) this._fitCameraTo(allPts);

    const cam = this.cam;
    const cosLat = Math.max(0.25, Math.cos(cam.lat * PI / 180));
    const projPoint = p => [
      w / 2 + (p[0] - cam.lng) * cosLat / cam.degPerPx,
      h / 2 - (p[1] - cam.lat) / cam.degPerPx
    ];

    // 动态经纬参考网格
    const viewHalfLng = (w / 2) * cam.degPerPx / cosLat;
    const viewHalfLat = (h / 2) * cam.degPerPx;
    const minLng = cam.lng - viewHalfLng, maxLng = cam.lng + viewHalfLng;
    const minLat = cam.lat - viewHalfLat, maxLat = cam.lat + viewHalfLat;
    const stepLat = niceStep(cam.degPerPx * 110);
    const stepLng = niceStep((cam.degPerPx / cosLat) * 110);

    let gridSvg = '<g fill="none" stroke="#154C3E" stroke-opacity=".075" stroke-width="1">';
    let gridLabels = '<g fill="#66756e" fill-opacity=".68" font-size="9.5" font-family="ui-monospace,Menlo,monospace">';
    const startLng = Math.ceil(minLng / stepLng) * stepLng;
    for (let x = startLng, guard = 0; x <= maxLng && guard < 24; x += stepLng, guard++) {
      const sx = w / 2 + (x - cam.lng) * cosLat / cam.degPerPx;
      gridSvg += `<line x1="${sx.toFixed(1)}" y1="0" x2="${sx.toFixed(1)}" y2="${h}"/>`;
      if (sx > 48 && sx < w - 48) {
        gridLabels += `<text x="${(sx + 4).toFixed(1)}" y="${h - 6}">${x.toFixed(stepLng < 0.1 ? 2 : 1)}°E</text>`;
      }
    }
    const startLat = Math.ceil(minLat / stepLat) * stepLat;
    for (let y = startLat, guard = 0; y <= maxLat && guard < 24; y += stepLat, guard++) {
      const sy = h / 2 - (y - cam.lat) / cam.degPerPx;
      gridSvg += `<line x1="0" y1="${sy.toFixed(1)}" x2="${w}" y2="${sy.toFixed(1)}"/>`;
      if (sy > 68 && sy < h - 32) {
        gridLabels += `<text x="8" y="${(sy - 4).toFixed(1)}">${y.toFixed(stepLat < 0.1 ? 2 : 1)}°N</text>`;
      }
    }
    gridSvg += '</g>';
    gridLabels += '</g>';

    const scaleKm = (72 * cam.degPerPx) * 111.32;
    const scaleText = formatScale(scaleKm);

    let svg = `<svg viewBox="0 0 ${w} ${h}" style="width:100%;height:100%;display:block">`;
    svg += gridSvg + gridLabels;

    const drawOne = (tr, isHover) => {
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
          const from = Math.max(0, Math.min(sg.from, proj.length - 1));
          const to = Math.max(from, Math.min(sg.to, proj.length - 1));
          for (let k = from; k <= to; k++) d += (k === from ? 'M' : ' L') + proj[k][0].toFixed(1) + ' ' + proj[k][1].toFixed(1);
          if (d) {
            svg += `<path d="${d}" fill="none" stroke="#fff" stroke-width="${sw + 3}" stroke-linecap="round" stroke-linejoin="round" opacity="${(op * .72).toFixed(2)}"/>`;
            svg += `<path d="${d}" fill="none" stroke="${WE.SURFACES[sg.type] || tr.color || '#1C6F59'}" stroke-width="${sw}" stroke-linecap="round" stroke-linejoin="round" opacity="${(op * .96).toFixed(2)}"/>`;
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
          const bw = isHover ? 2.5 : (tr.borderWidth || 1.2);
          svg += `<path d="${d}" fill="none" stroke="${tr.borderColor || '#fff'}" stroke-width="${sw + bw * 2}" stroke-linecap="round" stroke-linejoin="round" opacity="${(op * .85).toFixed(2)}"/>`;
          svg += `<path d="${d}" fill="none" stroke="${isHover ? '#0C352A' : (tr.color || '#1C6F59')}" stroke-width="${sw}" stroke-linecap="round" stroke-linejoin="round" opacity="${(op * .95).toFixed(2)}"/>`;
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

    if (this._hi != null) {
      const targetPts = this._hiPoints || geo.flattenSegments(trackSegments(this.tracks[0]));
      if (targetPts && targetPts[this._hi]) {
        const q = projPoint(targetPts[this._hi]);
        svg += `<circle cx="${q[0].toFixed(1)}" cy="${q[1].toFixed(1)}" r="11" fill="#D96B27" opacity=".24"/>`;
        svg += `<circle cx="${q[0].toFixed(1)}" cy="${q[1].toFixed(1)}" r="5.5" fill="#D96B27" stroke="#fff" stroke-width="2.2"/>`;
      }
    }

    svg += `<g transform="translate(${w - 30}, 74)" opacity=".6" pointer-events="none">
      <circle cx="0" cy="0" r="13" fill="#F6F5F0" stroke="#154C3E" stroke-width="1"/>
      <path d="M0 -8 L3.2 2 L0 0 L-3.2 2 Z" fill="#154C3E"/>
      <text x="0" y="10.5" text-anchor="middle" font-size="7.5" font-weight="700" fill="#154C3E">N</text>
    </g>`;
    svg += `<g transform="translate(16, ${h - 52})" opacity=".78" pointer-events="none">
      <path d="M0 -4 V0 H72 V-4" fill="none" stroke="#154C3E" stroke-width="1.4"/>
      <text x="36" y="-6" text-anchor="middle" font-size="10" font-weight="680" fill="#154C3E" stroke="#f6f5f0" stroke-width="3" paint-order="stroke">${scaleText}</text>
    </g>`;
    svg += '</svg>';

    this.svgHost.innerHTML = svg;
    if (this.opts.onTrackClick) {
      util.$$('[data-svg-track]', this.svgHost).forEach(node => {
        node.addEventListener('click', () => {
          if (this._dragMoved) return;
          this.opts.onTrackClick(node.dataset.svgTrack);
        });
      });
    }
  };
  SvgController.prototype.focus = function (input) {
    const pts = geo.flattenSegments(input);
    if (pts.length) {
      this._fitInput = pts;
      this._fitCameraTo(pts);
      this.scheduleRender();
    }
  };
  SvgController.prototype.focusAll = function () {
    const allPts = this.tracks.flatMap(tr => geo.flattenSegments(trackSegments(tr)));
    if (allPts.length) {
      this._fitInput = allPts;
      this._fitCameraTo(allPts);
      this.scheduleRender();
    }
  };
  SvgController.prototype.highlight = function (points, index) { this._hiPoints = points; this._hi = index; this.scheduleRender(); };
  SvgController.prototype.clearHighlight = function () { this._hi = null; this._hiPoints = null; this.scheduleRender(); };
  SvgController.prototype.getViewBoundsWgs = function () {
    if (!this.cam) return null;
    const { w, h } = this._size();
    const cosLat = Math.max(0.25, Math.cos(this.cam.lat * PI / 180));
    const halfLng = (w / 2) * this.cam.degPerPx / cosLat;
    const halfLat = (h / 2) * this.cam.degPerPx;
    return [this.cam.lng - halfLng, this.cam.lat - halfLat, this.cam.lng + halfLng, this.cam.lat + halfLat];
  };
  SvgController.prototype.destroy = function () {
    this._cancelZoomAnim();
    if (this._raf) global.cancelAnimationFrame(this._raf);
    global.removeEventListener('resize', this._resize);
    if (this._ro) { try { this._ro.disconnect(); } catch (e) {} }
    this.wrap.removeEventListener('wheel', this._onWheel);
    this.wrap.removeEventListener('dblclick', this._onDblClick);
    this.wrap.removeEventListener('pointerdown', this._onPointerDown);
    this.wrap.removeEventListener('pointermove', this._onPointerMove);
    this.wrap.removeEventListener('pointerup', this._onPointerUp);
    this.wrap.removeEventListener('pointercancel', this._onPointerUp);
    this.clear();
    if (this.wrap.parentNode) this.wrap.parentNode.removeChild(this.wrap);
  };

  /* ---------------- 零阻塞自适应代理控制器 ---------------- */
  function AdaptiveMap(el, opts, readyPromise) {
    this.el = el;
    this.opts = opts || {};
    this._destroyed = false;
    this._lastTracks = null;
    this._lastHover = null;
    this._lastFocus = null;
    this._lastFocusAll = false;
    this._lastHl = null;

    if (hasSDK) {
      try { this._impl = new TMapController(el, opts); }
      catch (e) { console.warn('[WalkEarth] 底图初始化失败，切换为等高线交互地图', e); }
    }
    if (!this._impl) {
      this._impl = new SvgController(el, opts);
      if (!sdkSettled) {
        readyPromise.then(ok => {
          if (this._destroyed) return;
          if (!ok) {
            if (typeof this._impl.setStatus === 'function') this._impl.setStatus('等高线交互图 · 滚轮缩放 / 拖拽');
            return;
          }
          try {
            const old = this._impl;
            old.destroy();
            this._impl = new TMapController(this.el, this.opts);
            if (this._lastTracks) this._impl.setTracks(this._lastTracks);
            if (this._lastHover) this._impl.setHoverTrack(this._lastHover);
            if (this._lastFocus) this._impl.focus(this._lastFocus);
            else if (this._lastFocusAll) this._impl.focusAll();
            if (this._lastHl) this._impl.highlight(this._lastHl[0], this._lastHl[1]);
          } catch (e) {
            console.warn('[WalkEarth] 热升级底图失败，保持等高线交互模式', e);
            this._impl = new SvgController(this.el, this.opts);
            if (this._lastTracks) this._impl.setTracks(this._lastTracks);
          }
        });
      }
    }
  }
  AdaptiveMap.prototype.clear = function () {
    this._lastTracks = null; this._lastHover = null; this._lastFocus = null; this._lastHl = null;
    this._impl.clear();
  };
  AdaptiveMap.prototype.setTracks = function (tracks) {
    this._lastTracks = tracks;
    this._lastHover = null;
    this._impl.setTracks(tracks);
  };
  AdaptiveMap.prototype.setHoverTrack = function (tr) {
    this._lastHover = tr || null;
    if (typeof this._impl.setHoverTrack === 'function') this._impl.setHoverTrack(tr);
  };
  AdaptiveMap.prototype.focus = function (pts) {
    this._lastFocus = pts; this._lastFocusAll = false;
    this._impl.focus(pts);
  };
  AdaptiveMap.prototype.focusAll = function () {
    this._lastFocus = null; this._lastFocusAll = true;
    this._impl.focusAll();
  };
  AdaptiveMap.prototype.zoomBy = function (delta) {
    if (typeof this._impl.zoomBy === 'function') this._impl.zoomBy(delta);
  };
  AdaptiveMap.prototype.highlight = function (pts, idx) {
    this._lastHl = [pts, idx];
    this._impl.highlight(pts, idx);
  };
  AdaptiveMap.prototype.clearHighlight = function () {
    this._lastHl = null;
    this._impl.clearHighlight();
  };
  AdaptiveMap.prototype.getViewBoundsWgs = function () { return this._impl.getViewBoundsWgs(); };
  AdaptiveMap.prototype.isRealMap = function () { return this._impl instanceof TMapController; };
  AdaptiveMap.prototype.destroy = function () {
    this._destroyed = true;
    this._impl.destroy();
  };

  /* ---------------- 工厂 ---------------- */
  const readyPromise = loadTencentSDK();
  WE.map = {
    ready: readyPromise,
    get hasSDK() { return hasSDK; },
    create(el, opts) {
      if (!el) return null;
      return new AdaptiveMap(el, opts, readyPromise);
    }
  };

})(window);
