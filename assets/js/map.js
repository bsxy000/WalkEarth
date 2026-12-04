/* ============================================================
   map.js — 腾讯地图 GL JS 封装（含无 SDK 时的 SVG 降级）
   展示坐标统一走 WGS-84 → GCJ-02 转换
   ============================================================ */
(function (global) {
  'use strict';
  const WE = global.WE, geo = WE.geo, util = WE.util;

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

  function loadTencentSDK() {
    const config = document.getElementById('tencentMapSdk');
    if (!config) return Promise.resolve();
    const url = new URL(config.src);
    const proxy = global._TMapSecurityConfig?.serviceHost || '';
    const hasProxy = Boolean(proxy) && !/__WB_[A-Z_]+__/.test(proxy);
    if (!hasProxy) delete global._TMapSecurityConfig;
    if (!hasProxy && !url.searchParams.get('key')?.trim()) return Promise.resolve();

    return new Promise(resolve => {
      const script = document.createElement('script');
      function finish(loaded) {
        clearTimeout(timeout);
        script.onload = script.onerror = null;
        hasSDK = loaded && typeof global.TMap?.Map === 'function';
        if (!hasSDK) script.remove();
        resolve();
      }
      const timeout = setTimeout(() => finish(false), 5000);
      script.onload = () => finish(true);
      script.onerror = () => finish(false);
      script.src = url.href;
      document.head.appendChild(script);
    });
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
      showControl: false
    });
    this.layers = [];
    this.hlMarker = null;
    this.pointCache = [];
  }
  TMapController.prototype.clear = function () {
    this.layers.forEach(l => { try { l.setMap(null); } catch (e) {} });
    this.layers = [];
    this.pointCache = [];
    if (this.hlMarker) { try { this.hlMarker.setMap(null); } catch (e) {} this.hlMarker = null; }
  };
  TMapController.prototype.setTracks = function (tracks) {
    this.clear();
    const T = global.TMap;
    tracks.filter(tr => tr.points && tr.points.length > 1).forEach((tr, ti) => {
      const pts = tr.points.map(p => { const c = geo.wgs2gcj(p[0], p[1]); return new T.LatLng(c[1], c[0]); });
      this.pointCache.push(pts);
      if (tr.surfaces && tr.surfaces.length) {
        const styles = {};
        const geoms = [];
        const sw = tr.width || 6;
        const bw = tr.borderWidth != null ? tr.borderWidth : 1;
        tr.surfaces.forEach((sg, i) => {
          const color = WE.SURFACES[sg.type] || (tr.color || '#2e9e7b');
          const sid = 's' + ti + '_' + i;
          styles[sid] = new T.PolylineStyle({ color, width: sw, borderWidth: bw, borderColor: '#ffffff', lineCap: 'round', opacity: tr.opacity == null ? 1 : tr.opacity });
          const sub = pts.slice(sg.from, Math.min(sg.to + 1, pts.length));
          if (sub.length > 1) geoms.push({ id: sid + 'g', styleId: sid, paths: sub });
        });
        const layer = new T.MultiPolyline({ map: this.map, styles, geometries: geoms });
        this.layers.push(layer);
      } else {
        const sid = 't' + ti;
        const styles = {}; styles[sid] = new T.PolylineStyle({
          color: tr.color || '#2e9e7b', width: tr.width || 6,
          borderWidth: tr.borderWidth != null ? tr.borderWidth : 1.5,
          borderColor: tr.borderColor || '#ffffff', lineCap: 'round',
          opacity: tr.opacity == null ? 1 : tr.opacity
        });
        const layer = new T.MultiPolyline({ map: this.map, styles, geometries: [{ id: 'g' + ti, styleId: sid, paths: pts }] });
        this.layers.push(layer);
      }
      if (tr.showEndpoints !== false && pts.length > 1) {
        const styles = {
          start: new T.MarkerStyle({ width: 28, height: 36, anchor: { x: 14, y: 34 }, src: pinIcon('#2e9e7b') }),
          end: new T.MarkerStyle({ width: 28, height: 36, anchor: { x: 14, y: 34 }, src: pinIcon('#ed8b3c') })
        };
        const mk = new T.MultiMarker({
          map: this.map, styles,
          geometries: [
            { id: 'start' + ti, styleId: 'start', position: pts[0] },
            { id: 'end' + ti, styleId: 'end', position: pts[pts.length - 1] }
          ]
        });
        this.layers.push(mk);
      }
    });
  };
  /**
   * 根据一组 WGS-84 坐标把地图缩放到可见范围。
   * 关键：TMap.LatLngBounds 构造函数只接受 (sw, ne) 两个对角点，
   * 不能传数组；必须用无参构造 + extend() 逐点扩展，否则 fitBounds 静默失效。
   */
  TMapController.prototype._fit = function (wgsPoints) {
    if (!wgsPoints || !wgsPoints.length) return;
    const T = global.TMap;
    const b = new T.LatLngBounds();
    wgsPoints.forEach(p => { const c = geo.wgs2gcj(p[0], p[1]); b.extend(new T.LatLng(c[1], c[0])); });
    if (b.isEmpty()) return;
    // padding 随容器尺寸自适应，小屏上避免余量过大导致放大不足
    const rect = this.el.getBoundingClientRect();
    const pad = Math.max(28, Math.min(80, Math.round(Math.min(rect.width || 800, rect.height || 600) * 0.1)));
    try { this.map.fitBounds(b, { padding: pad }); }
    catch (e) { try { this.map.fitBounds(b); } catch (e2) {} }
  };
  TMapController.prototype.focus = function (points) { this._fit(points); };
  /** 放大到多条轨迹的整体范围（取消选中时恢复全览） */
  TMapController.prototype.focusAll = function () {
    const all = [].concat.apply([], this.pointCache); // 均为已转换的 GCJ-02 LatLng
    if (!all.length) return;
    const b = new global.TMap.LatLngBounds();
    all.forEach(p => b.extend(p));
    if (b.isEmpty()) return;
    const rect = this.el.getBoundingClientRect();
    const pad = Math.max(28, Math.min(80, Math.round(Math.min(rect.width || 800, rect.height || 600) * 0.1)));
    try { this.map.fitBounds(b, { padding: pad }); }
    catch (e) { try { this.map.fitBounds(b); } catch (e2) {} }
  };
  TMapController.prototype.highlight = function (points, index) {
    if (!points || index == null || index < 0 || index >= points.length) return;
    const T = global.TMap;
    const c = geo.wgs2gcj(points[index][0], points[index][1]);
    const pos = new T.LatLng(c[1], c[0]);
    if (!this.hlMarker) {
      const styles = { hl: new T.MarkerStyle({ width: 22, height: 22, anchor: { x: 11, y: 11 }, src: dotIcon('#e2584e') }) };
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
  TMapController.prototype.destroy = function () { this.clear(); try { this.map.destroy(); } catch (e) {} };

  /* ---------------- SVG 降级实现 ---------------- */
  function SvgController(el, opts) {
    this.el = el; this.opts = opts || {};
    this.wrap = document.createElement('div');
    this.wrap.className = 'map-fallback';
    this.svgHost = document.createElement('div');
    this.svgHost.style.cssText = 'position:absolute;inset:0;z-index:2;pointer-events:none';
    this.label = document.createElement('div');
    this.label.className = 'map-fallback-label';
    this.label.textContent = '轨迹示意图 · 底图服务不可用';
    this.wrap.appendChild(this.svgHost); this.wrap.appendChild(this.label);
    el.appendChild(this.wrap);
    this.tracks = [];
    this._hi = null;
    this._resize = util.debounce(() => this.render(this._hi), 140);
    global.addEventListener('resize', this._resize);
  }
  SvgController.prototype.clear = function () { this.svgHost.innerHTML = ''; this.tracks = []; this.focusPoints = null; };
  SvgController.prototype.setTracks = function (tracks) {
    this.clear();
    this.tracks = tracks;
    this.render();
  };
  SvgController.prototype.render = function (highlight) {
    const rect = this.el.getBoundingClientRect();
    const w = Math.max(rect.width || 800, 320), h = Math.max(rect.height || 500, 260);
    let html = `<svg viewBox="0 0 ${w} ${h}" preserveAspectRatio="xMidYMid meet" style="width:100%;height:100%">`;
    // 聚焦态：降级地图没有真实缩放，改为只突出显示选中的那条路线（铺满视口＝放大到可见范围）
    const focusTrack = this.focusPoints ? this.tracks.find(t => t.points === this.focusPoints) : null;
    const draw = focusTrack ? [focusTrack] : this.tracks;
    const bounds = geo.bounds(this.focusPoints || draw.flatMap(tr => tr.points));
    draw.forEach((tr) => {
      const proj = geo.project(tr.points, w, h, 46, bounds);
      const sw = tr.width || 5;
      const op = tr.opacity == null ? 1 : tr.opacity;
      if (tr.surfaces && tr.surfaces.length) {
        tr.surfaces.forEach(sg => {
          let d = '';
          for (let k = sg.from; k <= Math.min(sg.to, proj.length - 1); k++) d += (k === sg.from ? 'M' : ' L') + proj[k][0].toFixed(1) + ' ' + proj[k][1].toFixed(1);
          html += `<path d="${d}" fill="none" stroke="${WE.SURFACES[sg.type] || tr.color}" stroke-width="${sw}" stroke-linecap="round" stroke-linejoin="round" opacity="${(op * .95).toFixed(2)}"/>`;
        });
      } else {
        let d = '';
        const step = Math.max(1, Math.ceil(proj.length / 2000));
        for (let k = 0; k < proj.length; k += step) d += (d ? ' L' : 'M') + proj[k][0].toFixed(1) + ' ' + proj[k][1].toFixed(1);
        if ((proj.length - 1) % step) d += ' L' + proj[proj.length - 1][0].toFixed(1) + ' ' + proj[proj.length - 1][1].toFixed(1);
        const border = tr.borderWidth ? `<path d="${d}" fill="none" stroke="${tr.borderColor || '#fff'}" stroke-width="${sw + tr.borderWidth * 2}" stroke-linecap="round" stroke-linejoin="round" opacity="${(op * .9).toFixed(2)}"/>` : '';
        html += border + `<path d="${d}" fill="none" stroke="${tr.color || '#2e9e7b'}" stroke-width="${sw}" stroke-linecap="round" stroke-linejoin="round" opacity="${(op * .92).toFixed(2)}"/>`;
      }
      const s = proj[0], e = proj[proj.length - 1];
      if (s && e && tr.showEndpoints !== false) {
        html += `<circle cx="${s[0].toFixed(1)}" cy="${s[1].toFixed(1)}" r="7" fill="#fff" stroke="#2e9e7b" stroke-width="3.5"/>`;
        html += `<circle cx="${e[0].toFixed(1)}" cy="${e[1].toFixed(1)}" r="7" fill="#ed8b3c" stroke="#fff" stroke-width="2.5"/>`;
      }
    });
    if (highlight != null && this.tracks[0]) {
      const proj = geo.project(this.tracks[0].points, w, h, 46, bounds);
      const q = proj[highlight];
      if (q) html += `<circle cx="${q[0].toFixed(1)}" cy="${q[1].toFixed(1)}" r="9" fill="#e2584e" opacity=".3"/><circle cx="${q[0].toFixed(1)}" cy="${q[1].toFixed(1)}" r="5" fill="#e2584e" stroke="#fff" stroke-width="2"/>`;
    }
    html += '</svg>';
    this.svgHost.innerHTML = html;
  };
  SvgController.prototype.focus = function (points) {
    if (points && points.length) { this.focusPoints = points; this.render(this._hi); }
  };
  SvgController.prototype.focusAll = function () { this.focusPoints = null; this.render(this._hi); };
  SvgController.prototype.highlight = function (points, index) { this._hi = index; this.render(index); };
  SvgController.prototype.clearHighlight = function () { this._hi = null; this.render(null); };
  SvgController.prototype.getViewBoundsWgs = function () { return null; };
  SvgController.prototype.destroy = function () {
    global.removeEventListener('resize', this._resize);
    this.clear(); if (this.wrap.parentNode) this.wrap.parentNode.removeChild(this.wrap);
  };

  /* ---------------- 工厂 ---------------- */
  WE.map = {
    ready: loadTencentSDK(),
    get hasSDK() { return hasSDK; },
    create(el, opts) {
      if (!el) return null;
      if (hasSDK) {
        try { return new TMapController(el, opts); }
        catch (e) { console.warn('[WalkEarth] 底图初始化失败，切换为示意地图', e); }
      }
      return new SvgController(el, opts);
    }
  };

})(window);
