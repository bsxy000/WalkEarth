/* ============================================================
   page-workbench.js — 地图工作台
   全屏地图叠加多条轨迹，参考 gpx.studio 的层管理交互
   ============================================================ */
(function (global) {
  'use strict';
  const WE = global.WE, util = WE.util, geo = WE.geo, data = WE.data;

  const diffColor = { easy: '#4db894', moderate: '#3d7ff2', hard: '#e2584e' };
  const state = { selected: ['wugongshan', 'xihu-trail', 'huangshan'], selectedMine: [], mode: 'surface', extra: [] };
  let map = null;

  /** 读取「我的轨迹」中的本地记录（导入 GPX / 跟随 / 记录都在这里） */
  function mineTracks() {
    return WE.storage.read().filter(t => t && Array.isArray(t.points) && t.points.length);
  }
  /** 把本地轨迹补成工作台渲染/统计需要的统一结构 */
  function mineToRoute(t) {
    const surfaces = Array.isArray(t.surfaces) ? t.surfaces : [];
    return {
      id: t.id, name: t.name || '未命名轨迹', location: t.city || '我的轨迹',
      points: t.points,
      distance: +(t.distance || geo.distanceOf(t.points) / 1000).toFixed(1),
      gain: t.gain, credit: t.credit,
      surfaces,
      elevation: t.points.map(p => p[2]).filter(Number.isFinite),
      surfaceTypes: Array.from(new Set(surfaces.map(s => s.type).filter(Boolean))),
      difficulty: 'mine' // 紫色，与示例路线的难度配色区分
    };
  }
  function selectedRoutes() {
    return state.selected.map(id => data.getById(id)).filter(Boolean)
      .concat(mineTracks().filter(t => state.selectedMine.indexOf(t.id) >= 0).map(mineToRoute))
      .concat(state.extra);
  }
  function renderExtraLayers() {
    util.$('#extraLayers').innerHTML = state.extra.map(r => `<div class="wb-layer-item">
      <i class="wb-layer-swatch" style="background:#7b6cf0"></i>
      <span class="wb-layer-name">${util.esc(r.name)}</span><span class="tiny">临时导入</span>
    </div>`).join('');
  }
  function renderStats() {
    const list = selectedRoutes();
    const dist = list.reduce((s, r) => s + r.distance, 0);
    const gain = list.some(r => r.gain == null)
      ? (list.some(r => r.gain != null) ? '部分未提供' : '未提供')
      : list.reduce((s, r) => s + r.gain, 0) + ' m';
    const eleAll = list.flatMap(r => r.elevation);
    const surfaceCount = {};
    list.forEach(r => (r.surfaceTypes || []).forEach(t => { surfaceCount[t] = (surfaceCount[t] || 0) + r.distance / (r.surfaceTypes.length || 1); }));
    const top = Object.keys(surfaceCount).sort((a, b) => surfaceCount[b] - surfaceCount[a]).slice(0, 3);
    const el = util.$('#wbStats');
    if (!el) return;
    el.innerHTML = `
      <div class="wb-stat"><span>叠加轨迹</span><b>${list.length} 条</b></div>
      <div class="wb-stat"><span>总里程</span><b>${dist.toFixed(1)} km</b></div>
      <div class="wb-stat"><span>累计爬升</span><b>${gain}</b></div>
      <div class="wb-stat"><span>最高海拔</span><b>${list.every(r => r.elevation.length) && eleAll.length ? Math.round(eleAll.reduce((a,b) => Math.max(a,b), -Infinity)) + ' m' : '未提供'}</b></div>
      <div style="margin-top:12px"><div class="legend-title">路面构成（估算）</div>
        ${top.map(t => `<div style="display:flex;align-items:center;gap:7px;margin:6px 0;font-size:11.5px"><i class="legend-swatch" style="background:${WE.SURFACES[t] || '#888'}"></i><span style="flex:1">${t}</span><b>${surfaceCount[t].toFixed(1)} km</b></div>`).join('')}
      </div>`;
  }
  function renderMap() {
    if (!map) return;
    const list = selectedRoutes();
    const tracks = list.map(r => ({
      points: r.points,
      color: diffColor[r.difficulty] || '#7b6cf0',
      width: list.length > 5 ? 4 : 6,
      surfaces: state.mode === 'surface' ? r.surfaces : null,
      showEndpoints: list.length <= 4
    }));
    map.setTracks(tracks);
    if (list.length === 1) map.focus(list[0].points);
    else if (list.length > 1) {
      const all = list.flatMap(r => r.points);
      map.focus(all);
    }
    renderStats();
    const count = util.$('#wbCount'); if (count) count.textContent = `${list.length} 条轨迹已叠加`;
  }

  WE.pages = WE.pages || {};
  WE.pages.workbench = function () {
    const app = util.$('#app');
    const mine = mineTracks();
    // 本地轨迹可能已在「我的轨迹」页删除，清掉失效的勾选状态
    state.selectedMine = state.selectedMine.filter(id => mine.some(t => t.id === id));
    app.innerHTML = `<div class="page workbench">
      <div class="wb-map" id="wbMap"></div>

      <div class="wb-panel wb-left">
        <div class="wb-head">
          <div class="eyebrow">LAYERS</div>
          <div style="display:flex;align-items:center;justify-content:space-between;margin-top:4px">
            <h2 class="h3">轨迹图层</h2><span class="badge badge-green" id="wbCount"></span>
          </div>
          <div class="tiny muted" style="margin-top:4px">勾选叠加，点击路线名查看详情</div>
        </div>
        <div class="wb-scroll">
          ${mine.length
            ? `<div class="wb-group-title first">我的轨迹 · 本地 ${mine.length} 条</div>` + mine.map(t => `<div class="wb-layer-item">
              <input type="checkbox" data-mine-layer="${util.esc(t.id)}" ${state.selectedMine.indexOf(t.id) >= 0 ? 'checked' : ''}/>
              <i class="wb-layer-swatch" style="background:#7b6cf0"></i>
              <span class="wb-layer-name" title="${util.esc(t.name || '')}">${util.esc(t.name || '未命名轨迹')}</span>
              <span class="wb-layer-km">${(t.distance || 0).toFixed(1)}km</span>
            </div>`).join('')
            : `<div class="wb-group-title first">我的轨迹 · 本地</div><div class="tiny muted" style="padding:6px 8px 2px">还没有本地轨迹，可在「我的轨迹」页导入 GPX / KML</div>`}
          <div class="wb-group-title">公共路线库</div>
          ${data.routes.map(r => `<div class="wb-layer-item">
            <input type="checkbox" data-layer="${r.id}" ${state.selected.indexOf(r.id) >= 0 ? 'checked' : ''}/>
            <i class="wb-layer-swatch" style="background:${diffColor[r.difficulty]}"></i>
            <a class="wb-layer-name" href="#/route/${r.id}" title="查看详情">${util.esc(r.name)}</a>
            <span class="wb-layer-km">${r.distance}km</span>
          </div>`).join('')}
          <div id="extraLayers"></div>
        </div>
        <div class="wb-actions">
          <button class="btn btn-ghost btn-sm" id="wbAll">全选</button>
          <button class="btn btn-ghost btn-sm" id="wbNone">清空</button>
        </div>
      </div>

      <div class="wb-panel wb-right">
        <div class="panel-head" style="padding:14px 16px 0"><div><div class="eyebrow">SUMMARY</div><h2 class="h3" style="margin-top:4px">叠加统计</h2></div></div>
        <div class="panel-body" id="wbStats"></div>
      </div>

      <div class="wb-bottom">
        <button class="btn btn-soft btn-sm" id="wbMode">${state.mode === 'surface' ? '按路面分层着色' : '按难度着色'}</button>
        <div class="wb-divider"></div>
        <button class="btn btn-ghost btn-sm" id="wbFit">${WE.icon('crosshair', 15)} 适配视野</button>
        <label class="tiny muted" for="wbCoord">KML 坐标</label>
        <select id="wbCoord" class="field-input" style="width:auto;padding:5px 8px">
          <option value="gcj02">GCJ-02</option><option value="wgs84">WGS-84</option>
        </select>
        <button class="btn btn-ghost btn-sm" id="wbImport">${WE.icon('upload', 15)} 导入 GPX / KML</button>
        <button class="btn btn-ghost btn-sm" id="wbExport">${WE.icon('download', 15)} 合并导出</button>
        <input type="file" id="wbFile" accept=".gpx,.kml" hidden />
      </div>
    </div>`;

    map = WE.map.create(util.$('#wbMap'), { zoom: 8, center: [113, 31] });

    util.$$('[data-layer]').forEach(c => c.addEventListener('change', () => {
      const id = c.dataset.layer;
      if (c.checked) { if (state.selected.indexOf(id) < 0) state.selected.push(id); }
      else state.selected = state.selected.filter(x => x !== id);
      renderMap();
    }));
    util.$$('[data-mine-layer]').forEach(c => c.addEventListener('change', () => {
      const id = c.dataset.mineLayer;
      if (c.checked) { if (state.selectedMine.indexOf(id) < 0) state.selectedMine.push(id); }
      else state.selectedMine = state.selectedMine.filter(x => x !== id);
      renderMap();
    }));
    util.$('#wbAll').addEventListener('click', () => {
      state.selected = data.routes.map(r => r.id);
      state.selectedMine = mineTracks().map(t => t.id);
      util.$$('[data-layer],[data-mine-layer]').forEach(c => { c.checked = true; });
      renderMap();
    });
    util.$('#wbNone').addEventListener('click', () => {
      state.selected = []; state.selectedMine = []; state.extra = [];
      util.$$('[data-layer],[data-mine-layer]').forEach(c => { c.checked = false; });
      const ex = util.$('#extraLayers'); if (ex) ex.innerHTML = '';
      renderMap();
    });
    util.$('#wbMode').addEventListener('click', e => {
      state.mode = state.mode === 'surface' ? 'difficulty' : 'surface';
      e.currentTarget.textContent = state.mode === 'surface' ? '按路面分层着色' : '按难度着色';
      WE.toast(state.mode === 'surface' ? '已开启路面类型分层' : '已切换为难度着色');
      renderMap();
    });
    util.$('#wbFit').addEventListener('click', () => { const l = selectedRoutes(); if (l.length) map.focus(l.flatMap(r => r.points)); });
    util.$('#wbImport').addEventListener('click', () => util.$('#wbFile').click());
    util.$('#wbFile').addEventListener('change', e => {
      const f = e.target.files[0]; if (!f) return;
      const reader = new FileReader();
      reader.onload = () => {
        try {
          const parsed = geo.parseTrack(reader.result, f.name, util.$('#wbCoord').value);
          state.extra.push({ id: 'extra_' + Date.now(), name: parsed.name, points: parsed.points, surfaces: [], elevation: parsed.points.map(p => p[2]).filter(Number.isFinite), credit: parsed.credit, difficulty: 'mine', distance: +(geo.distanceOf(parsed.points) / 1000).toFixed(1), gain: geo.gainOf(parsed.points), surfaceTypes: [] });
          renderExtraLayers();
          renderMap(); WE.toast(`已导入 ${parsed.points.length} 个轨迹点`);
        } catch (err) { WE.toast(err.message); }
      };
      reader.readAsText(f);
      e.target.value = '';
    });
    util.$('#wbExport').addEventListener('click', () => {
      const list = selectedRoutes();
      if (!list.length) { WE.toast('请先勾选至少一条轨迹'); return; }
      const fc = { type: 'FeatureCollection', features: list.map(r => ({ type: 'Feature', properties: { name: r.name, credit: r.credit, crs: 'WGS-84' }, geometry: { type: 'LineString', coordinates: r.points } })) };
      util.download(JSON.stringify(fc), 'walkearth_workbench.geojson', 'application/geo+json');
      WE.toast(`已合并导出 ${list.length} 条轨迹`);
    });

    renderExtraLayers();
    renderMap();
    return function destroy() { if (map) { map.destroy(); map = null; } };
  };

})(window);
