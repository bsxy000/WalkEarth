/* ============================================================
   page-workbench.js — 地图工作台
   支持：图层搜索 + 分组折叠 + 跨页直达 + 多轨海拔对比抽屉 + 移动端双 Tab
   ============================================================ */
(function (global) {
  'use strict';
  const WE = global.WE, util = WE.util, geo = WE.geo, data = WE.data;

  const diffColor = { easy: '#278468', moderate: '#2f6fd6', hard: '#cf463d', unknown: '#66756e' };
  const comparePalette = ['#1a6953', '#d96b27', '#2f6fd6', '#6d5ce3', '#cf463d', '#0f766e'];
  const MAX_SELECT = 12;

  const state = {
    selected: ['wugongshan', 'xihu-trail', 'huangshan'],
    selectedMine: [],
    mode: 'surface',
    extra: [],
    search: '',
    compareOpen: false,
    mobileTab: 'layers'
  };
  let map = null;
  let renderVersion = 0;
  let lastLoadedList = [];

  function remainingSlots() {
    return Math.max(0, MAX_SELECT - state.selected.length - state.selectedMine.length - state.extra.length);
  }
  function canAddLayer() {
    if (remainingSlots()) return true;
    WE.toast(`同时叠加不超过 ${MAX_SELECT} 条轨迹`);
    return false;
  }
  function mineTracks() {
    return WE.storage.read().filter(t => t && (geo.normalizeSegments(t.segments || t.points).length || (t.source === 'follow' && t.routeId)));
  }
  function mineToRoute(t, resolved) {
    const linked = t.source === 'follow' && t.routeId ? data.getById(t.routeId) : null;
    const segs = geo.normalizeSegments(resolved?.segments || resolved?.points || (data.hasFullTrack(t) ? (t.segments || t.points) : data.displaySegments(linked)));
    const points = geo.flattenSegments(segs);
    const surfaces = resolved?.surfaces || t.surfaces || linked?.surfaces || [];
    return {
      id: t.id, name: t.name || '未命名轨迹', location: t.city || '我的轨迹',
      routeId: t.routeId, source: t.source, savedTrack: t,
      segments: segs, points,
      distance: +(t.distance ?? geo.distanceOf(segs) / 1000).toFixed(1),
      gain: t.gain ?? resolved?.gain, credit: t.credit ?? resolved?.credit,
      surfaces,
      elevation: points.map(p => p[2]).filter(Number.isFinite),
      surfaceTypes: Array.from(new Set(surfaces.map(s => s.type).filter(Boolean))),
      difficulty: 'mine'
    };
  }
  function selectedRoutes() {
    return state.selected.map(id => data.getById(id)).filter(Boolean)
      .concat(mineTracks().filter(t => state.selectedMine.includes(t.id)).map(t => mineToRoute(t)))
      .concat(state.extra);
  }

  function renderStats(list) {
    const dist = list.reduce((s, r) => s + (r.distance || 0), 0);
    const gain = list.some(r => r.gain == null)
      ? (list.some(r => r.gain != null) ? '部分未提供' : '未提供')
      : list.reduce((s, r) => s + r.gain, 0) + ' m';
    const eleAll = list.flatMap(r => r.elevation || []);
    const surfaceCount = {};
    list.forEach(r => (r.surfaceTypes || []).forEach(t => {
      surfaceCount[t] = (surfaceCount[t] || 0) + (r.distance || 0) / (r.surfaceTypes.length || 1);
    }));
    const top = Object.keys(surfaceCount).sort((a, b) => surfaceCount[b] - surfaceCount[a]).slice(0, 4);
    const el = util.$('#wbStats');
    if (!el) return;
    el.innerHTML = `
      <div class="wb-stat"><span>叠加轨迹</span><b class="mono-num">${list.length} 条</b></div>
      <div class="wb-stat"><span>总里程</span><b class="mono-num">${dist.toFixed(1)} km</b></div>
      <div class="wb-stat"><span>累计爬升</span><b class="mono-num">${gain}</b></div>
      <div class="wb-stat"><span>最高海拔</span><b class="mono-num">${list.length && list.every(r => (r.elevation || []).length) && eleAll.length ? Math.round(eleAll.reduce((a, b) => Math.max(a, b), -Infinity)) + ' m' : '未提供'}</b></div>
      ${top.length ? `<div style="margin-top:12px"><div class="legend-title">路面构成（估算）</div>
        ${top.map(t => `<div style="display:flex;align-items:center;gap:7px;margin:6px 0;font-size:11.5px"><i class="legend-swatch" style="background:${WE.SURFACES[t] || '#888'}"></i><span style="flex:1">${t}</span><b class="mono-num">${surfaceCount[t].toFixed(1)} km</b></div>`).join('')}
      </div>` : ''}`;
  }

  /** 多轨海拔叠图对比 SVG（核心专业功能） */
  function renderCompareChart(list) {
    const drawer = util.$('#wbCompareDrawer');
    const host = util.$('#wbCompareSvg');
    const legend = util.$('#wbCompareLegend');
    if (!drawer || !host || !legend) return;
    drawer.hidden = !state.compareOpen;
    if (!state.compareOpen) return;

    const withElev = list.filter(r => {
      const pts = r.points || geo.flattenSegments(r.segments);
      return pts.length > 2 && pts.every(p => Number.isFinite(p[2]));
    }).slice(0, 6);

    if (!withElev.length) {
      legend.innerHTML = '<span class="tiny muted">当前勾选的轨迹均无海拔数据（香港官方 2D 步道未提供海拔）</span>';
      host.innerHTML = '';
      return;
    }

    const series = withElev.map((r, idx) => {
      const pts = r.points || geo.flattenSegments(r.segments);
      const cum = [0];
      for (let i = 1; i < pts.length; i++) cum.push(cum[i - 1] + geo.haversine(pts[i - 1], pts[i]) / 1000);
      return {
        name: r.name,
        color: comparePalette[idx % comparePalette.length],
        maxKm: cum[cum.length - 1] || 1,
        points: pts.map((p, i) => [cum[i], p[2]])
      };
    });

    const maxKm = Math.max(...series.map(s => s.maxKm), 1);
    const allE = series.flatMap(s => s.points.map(p => p[1]));
    const minE = Math.min(...allE) - 30;
    const maxE = Math.max(...allE) + 40;
    const W = 640, H = 148, pad = { l: 42, r: 12, t: 10, b: 22 };
    const X = km => pad.l + (km / maxKm) * (W - pad.l - pad.r);
    const Y = e => H - pad.b - ((e - minE) / Math.max(1, maxE - minE)) * (H - pad.t - pad.b);

    const gridY = [0, 0.5, 1].map(f => {
      const e = minE + (maxE - minE) * f, y = Y(e);
      return `<line x1="${pad.l}" y1="${y.toFixed(1)}" x2="${W - pad.r}" y2="${y.toFixed(1)}" stroke="#e6e3d9" stroke-width="1"/>
        <text x="${pad.l - 6}" y="${(y + 3.5).toFixed(1)}" text-anchor="end" font-size="9.5" fill="#8b9790">${Math.round(e)}m</text>`;
    }).join('');
    const gridX = [0, 0.25, 0.5, 0.75, 1].map(f => {
      const km = maxKm * f, x = X(km);
      return `<text x="${x.toFixed(1)}" y="${H - 5}" text-anchor="middle" font-size="9.5" fill="#8b9790">${km.toFixed(1)} km</text>`;
    }).join('');
    const lines = series.map(s => {
      const step = Math.max(1, Math.floor(s.points.length / 180));
      let d = '';
      for (let i = 0; i < s.points.length; i += step) {
        d += (d ? ' L' : 'M') + X(s.points[i][0]).toFixed(1) + ' ' + Y(s.points[i][1]).toFixed(1);
      }
      const last = s.points[s.points.length - 1];
      d += ' L' + X(last[0]).toFixed(1) + ' ' + Y(last[1]).toFixed(1);
      return `<path d="${d}" fill="none" stroke="${s.color}" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" opacity=".92"/>`;
    }).join('');

    host.innerHTML = `<svg viewBox="0 0 ${W} ${H}" style="width:100%;height:148px">${gridY}${gridX}${lines}</svg>`;
    legend.innerHTML = series.map(s => `<span><i style="background:${s.color}"></i>${util.esc(s.name)}</span>`).join('');
  }

  function routeBounds(r) {
    return r.bbox || geo.boundsOf(data.displaySegments(r));
  }
  function inView(r, view) {
    return !view || geo.bboxIntersects(routeBounds(r), view);
  }
  async function loadLayer(r) {
    if (!r.savedTrack) return data.ensureTrack(r);
    return mineToRoute(r.savedTrack, await data.resolveSavedTrack(r.savedTrack));
  }

  async function renderMap(focusSingleId) {
    if (!map) return;
    const targetMap = map;
    const version = ++renderVersion;
    const selected = selectedRoutes();
    const results = await Promise.allSettled(selected.map(loadLayer));
    if (map !== targetMap || version !== renderVersion) return;
    const list = results.map((result, i) => result.status === 'fulfilled' ? result.value : selected[i]);
    lastLoadedList = list;
    const tracks = list.filter(r => geo.normalizeSegments(r.segments || r.points).length).map(r => ({
      id: r.id,
      segments: geo.normalizeSegments(r.segments || r.points),
      color: diffColor[r.difficulty] || '#6d5ce3',
      width: list.length > 5 ? 4 : 6,
      surfaces: state.mode === 'surface' ? r.surfaces : null,
      showEndpoints: list.length <= 4
    }));
    map.setTracks(tracks);
    if (focusSingleId) {
      const target = tracks.find(t => t.id === focusSingleId);
      if (target) map.focus(target.segments);
    } else if (tracks.length) {
      map.focus(tracks.flatMap(t => geo.flattenSegments(t.segments)));
    }
    renderStats(list);
    renderCompareChart(list);
    const count = util.$('#wbCount');
    const unavailable = results.filter(result => result.status === 'rejected').length;
    if (count) count.textContent = unavailable
      ? `${list.length} 已选 · ${unavailable} 未加载`
      : `${list.length} / ${MAX_SELECT}`;
  }

  function publicGroups() {
    const featured = [], regions = new Map(), other = [];
    data.routes.forEach(r => {
      if (r.featured || r.source === 'demo') featured.push(r);
      else if (r.source === 'afcd') {
        const key = r.region || '香港';
        if (!regions.has(key)) regions.set(key, []);
        regions.get(key).push(r);
      } else other.push(r);
    });
    const groups = [];
    if (featured.length) groups.push({ key: 'featured', title: '精选与演示', items: featured, defaultOpen: true });
    Array.from(regions.keys()).sort((a, b) => a.localeCompare(b, 'zh-CN')).forEach(key => {
      groups.push({ key: 'hk-' + key, title: '香港 · ' + key, items: regions.get(key), defaultOpen: false });
    });
    if (other.length) groups.push({ key: 'other', title: '其他路线', items: other, defaultOpen: true });
    return groups;
  }

  function matchesSearch(item, q) {
    if (!q) return true;
    const text = [item.name, item.searchAlias, item.location, item.city, item.region].join(' ').toLowerCase();
    return text.includes(q);
  }

  function renderLayerTree() {
    const scroll = util.$('#wbLayerScroll');
    if (!scroll) return;
    const q = state.search.trim().toLowerCase();
    const mine = mineTracks().filter(t => matchesSearch(t, q));
    const extras = state.extra.filter(t => matchesSearch(t, q));
    const groups = publicGroups().map(g => ({
      ...g,
      items: g.items.filter(r => matchesSearch(r, q))
    })).filter(g => g.items.length > 0);

    let html = '';

    // 临时导入图层
    if (extras.length) {
      html += `<details class="wb-accordion" open>
        <summary><span class="wb-acc-title"><span class="wb-acc-caret">▶</span>临时导入 · ${extras.length}</span></summary>
        ${extras.map(r => `<div class="wb-layer-item">
          <i class="wb-layer-swatch" style="background:#6d5ce3"></i>
          <span class="wb-layer-name" title="${util.esc(r.name)}">${util.esc(r.name)}</span>
          <span class="wb-layer-km mono-num">${r.distance}km</span>
          <button class="wb-layer-act" type="button" data-focus-id="${util.esc(r.id)}" title="定位该轨迹">${WE.icon('crosshair', 13)}</button>
          <button class="wb-layer-act danger" type="button" data-remove-extra="${util.esc(r.id)}" title="移除临时轨迹">${WE.icon('close', 13)}</button>
        </div>`).join('')}
      </details>`;
    }

    // 我的本地轨迹
    html += `<details class="wb-accordion" open>
      <summary><span class="wb-acc-title"><span class="wb-acc-caret">▶</span>我的轨迹 · ${mine.length}</span></summary>
      ${mine.length
        ? mine.map(t => `<div class="wb-layer-item">
            <input type="checkbox" data-mine-layer="${util.esc(t.id)}" ${state.selectedMine.includes(t.id) ? 'checked' : ''}/>
            <i class="wb-layer-swatch" style="background:#6d5ce3"></i>
            <span class="wb-layer-name" title="${util.esc(t.name || '')}">${util.esc(t.name || '未命名轨迹')}</span>
            <span class="wb-layer-km mono-num">${(t.distance || 0).toFixed(1)}km</span>
            ${state.selectedMine.includes(t.id) ? `<button class="wb-layer-act" type="button" data-focus-id="${util.esc(t.id)}" title="定位该轨迹">${WE.icon('crosshair', 13)}</button>` : ''}
          </div>`).join('')
        : `<div class="tiny muted" style="padding:5px 8px">${q ? '无匹配的本地轨迹' : '暂无本地轨迹，可点击下方导入 GPX / KML'}</div>`}
    </details>`;

    // 公开路线分组（默认折叠香港各区，搜索或已有勾选时自动展开）
    groups.forEach(group => {
      const checkedCount = group.items.filter(r => state.selected.includes(r.id)).length;
      const shouldOpen = Boolean(q) || group.defaultOpen || checkedCount > 0;
      html += `<details class="wb-accordion" ${shouldOpen ? 'open' : ''}>
        <summary>
          <span class="wb-acc-title"><span class="wb-acc-caret">▶</span>${util.esc(group.title)} · ${group.items.length}${checkedCount ? ` <span class="badge badge-green" style="padding:0 6px">${checkedCount}</span>` : ''}</span>
          <button type="button" class="wb-group-all" data-group-all="${util.esc(group.title)}">全选本组</button>
        </summary>
        ${group.items.map(r => `<div class="wb-layer-item">
          <input type="checkbox" data-layer="${util.esc(r.id)}" ${state.selected.includes(r.id) ? 'checked' : ''}/>
          <i class="wb-layer-swatch" style="background:${diffColor[r.difficulty] || '#6d5ce3'}"></i>
          <a class="wb-layer-name" href="#/route/${encodeURIComponent(r.id)}" title="查看路线详情">${util.esc(r.name)}</a>
          <span class="wb-layer-km mono-num">${r.distance}km</span>
          ${state.selected.includes(r.id) ? `<button class="wb-layer-act" type="button" data-focus-id="${util.esc(r.id)}" title="聚焦该路线">${WE.icon('crosshair', 13)}</button>` : ''}
        </div>`).join('')}
      </details>`;
    });

    if (!groups.length && !mine.length && !extras.length) {
      html = '<div class="empty-state" style="padding:28px 10px"><div class="tiny">没有找到匹配的轨迹图层</div></div>';
    }
    scroll.innerHTML = html;
    bindLayerTreeEvents();
  }

  function bindLayerTreeEvents() {
    const scroll = util.$('#wbLayerScroll');
    if (!scroll) return;
    util.$$('[data-layer]', scroll).forEach(c => c.addEventListener('change', () => {
      const id = c.dataset.layer;
      if (c.checked && !state.selected.includes(id)) {
        if (!canAddLayer()) { c.checked = false; return; }
        state.selected.push(id);
      } else if (!c.checked) {
        state.selected = state.selected.filter(x => x !== id);
      }
      renderLayerTree();
      renderMap();
    }));
    util.$$('[data-mine-layer]', scroll).forEach(c => c.addEventListener('change', () => {
      const id = c.dataset.mineLayer;
      if (c.checked && !state.selectedMine.includes(id)) {
        if (!canAddLayer()) { c.checked = false; return; }
        state.selectedMine.push(id);
      } else if (!c.checked) {
        state.selectedMine = state.selectedMine.filter(x => x !== id);
      }
      renderLayerTree();
      renderMap();
    }));
    util.$$('[data-group-all]', scroll).forEach(btn => btn.addEventListener('click', e => {
      e.preventDefault();
      e.stopPropagation();
      const group = publicGroups().find(g => g.title === btn.dataset.groupAll);
      if (!group) return;
      const items = group.items.filter(r => !state.selected.includes(r.id));
      const slots = remainingSlots();
      if (items.length > slots) WE.toast(`同时叠加不超过 ${MAX_SELECT} 条轨迹`);
      state.selected.push(...items.slice(0, slots).map(r => r.id));
      renderLayerTree();
      renderMap();
    }));
    util.$$('[data-focus-id]', scroll).forEach(btn => btn.addEventListener('click', e => {
      e.stopPropagation();
      const id = btn.dataset.focusId;
      const found = lastLoadedList.find(r => r.id === id);
      if (found && map) {
        map.focus(geo.normalizeSegments(found.segments || found.points));
        WE.toast(`已聚焦：${found.name}`);
      }
    }));
    util.$$('[data-remove-extra]', scroll).forEach(btn => btn.addEventListener('click', e => {
      e.stopPropagation();
      const id = btn.dataset.removeExtra;
      state.extra = state.extra.filter(r => r.id !== id);
      renderLayerTree();
      renderMap();
      WE.toast('已移除临时导入轨迹');
    }));
  }

  function openImportModal(targetMap) {
    if (!canAddLayer()) return;
    WE.modal({
      title: '临时导入轨迹到工作台',
      body: `<div style="display:grid;gap:12px">
        <p class="tiny muted" style="margin:0;line-height:1.7">选择本地 .gpx 或 .kml 文件并指定原始坐标系，导入后将作为临时图层叠加在当前地图上（刷新后不保留，永久保存请前往「我的轨迹」）。</p>
        <div>
          <label class="field-label" for="wbModalCoord">文件原始坐标系</label>
          <select id="wbModalCoord" class="field-input">
            <option value="wgs84" selected>WGS-84（标准 GPX / 本站导出）</option>
            <option value="gcj02">GCJ-02（两步路 / 高德 / 腾讯 KML）</option>
          </select>
        </div>
        <div>
          <label class="field-label" for="wbModalFile">选择轨迹文件</label>
          <input type="file" id="wbModalFile" class="field-input" accept=".gpx,.kml" />
        </div>
      </div>`,
      foot: `<button class="btn btn-ghost" type="button" data-close>取消</button><button class="btn btn-primary" type="button" id="wbModalDoImport">确认导入</button>`,
      onMount(root, close) {
        util.$('#wbModalDoImport', root).addEventListener('click', () => {
          const input = util.$('#wbModalFile', root);
          const f = input.files && input.files[0];
          if (!f) { WE.toast('请先选择一个 .gpx 或 .kml 文件'); return; }
          const coordSystem = util.$('#wbModalCoord', root).value;
          const reader = new FileReader();
          reader.onerror = () => WE.toast('文件读取失败');
          reader.onload = () => {
            if (map !== targetMap || !canAddLayer()) return;
            try {
              const parsed = geo.parseTrack(reader.result, f.name, coordSystem);
              const segs = parsed.segments;
              state.extra.push({
                id: 'extra_' + Date.now(), name: parsed.name,
                segments: segs, points: parsed.points, surfaces: [],
                elevation: parsed.points.map(p => p[2]).filter(Number.isFinite),
                credit: parsed.credit, difficulty: 'mine',
                distance: +(geo.distanceOf(segs) / 1000).toFixed(1),
                gain: geo.gainOf(segs), surfaceTypes: []
              });
              close();
              renderLayerTree();
              renderMap();
              WE.toast(`已导入 ${parsed.points.length} 个航点`);
            } catch (err) { WE.toast(err.message); }
          };
          reader.readAsText(f);
        });
      }
    });
  }

  WE.pages = WE.pages || {};
  WE.pages.workbench = function (params) {
    const app = util.$('#app');
    const mine = mineTracks();
    state.selectedMine = state.selectedMine.filter(id => mine.some(t => t.id === id));

    /* 支持从路线详情页或我的轨迹直达：#/workbench?add=<routeId> 或 addMine=<trackId> */
    let focusId = null;
    if (params && params.add) {
      const target = data.getById(params.add);
      if (target) {
        if (!state.selected.includes(target.id)) {
          if (!remainingSlots() && state.selected.length) state.selected.shift();
          if (remainingSlots()) state.selected.push(target.id);
        }
        focusId = target.id;
      }
    }
    if (params && params.addMine) {
      const targetMine = mine.find(t => t.id === params.addMine);
      if (targetMine) {
        if (!state.selectedMine.includes(targetMine.id)) {
          if (!remainingSlots() && state.selected.length) state.selected.shift();
          if (remainingSlots()) state.selectedMine.push(targetMine.id);
        }
        focusId = targetMine.id;
      }
    }

    app.innerHTML = `<div class="page workbench" id="wbRoot" data-wb-tab="${state.mobileTab}">
      <div class="wb-map" id="wbMap"></div>

      <div class="wb-panel wb-left">
        <div class="wb-mobile-tabs">
          <button type="button" class="${state.mobileTab === 'layers' ? 'active' : ''}" data-wb-switch="layers">轨迹图层</button>
          <button type="button" class="${state.mobileTab === 'stats' ? 'active' : ''}" data-wb-switch="stats">叠加统计</button>
        </div>
        <div class="wb-head">
          <div style="display:flex;align-items:center;justify-content:space-between">
            <div><div class="eyebrow">LAYERS</div><h1 class="h3" style="margin-top:2px">轨迹工作台</h1></div>
            <span class="badge badge-green mono-num" id="wbCount"></span>
          </div>
          <label class="wb-search-wrap">
            ${WE.icon('search', 14)}
            <input type="search" id="wbSearch" placeholder="搜索 ${data.routes.length + mine.length} 条轨迹…" value="${util.esc(state.search)}" />
          </label>
        </div>
        <div class="wb-scroll" id="wbLayerScroll"></div>
        <div class="wb-actions">
          <button class="btn btn-ghost btn-sm" type="button" id="wbAll">选视野内</button>
          <button class="btn btn-ghost btn-sm" type="button" id="wbNone">清空</button>
        </div>
      </div>

      <div class="wb-panel wb-right">
        <div class="wb-mobile-tabs">
          <button type="button" class="${state.mobileTab === 'layers' ? 'active' : ''}" data-wb-switch="layers">轨迹图层</button>
          <button type="button" class="${state.mobileTab === 'stats' ? 'active' : ''}" data-wb-switch="stats">叠加统计</button>
        </div>
        <div class="panel-head" style="padding:13px 15px 0">
          <div><div class="eyebrow">SUMMARY</div><h2 class="h3" style="margin-top:2px">叠加统计</h2></div>
        </div>
        <div class="panel-body" id="wbStats"></div>
      </div>

      <div class="wb-bottom-stack">
        <div class="wb-compare-drawer" id="wbCompareDrawer" ${state.compareOpen ? '' : 'hidden'}>
          <div class="wb-compare-head">
            <div><span class="eyebrow">ELEVATION COMPARE</span> <b style="font-size:12.5px;margin-left:6px">多轨海拔剖面叠图</b></div>
            <button class="icon-btn" type="button" id="wbCloseCompare" style="width:28px;height:28px" aria-label="收起对比">${WE.icon('close', 15)}</button>
          </div>
          <div class="wb-compare-legend" id="wbCompareLegend"></div>
          <div id="wbCompareSvg"></div>
        </div>

        <div class="wb-bottom">
          <button class="btn btn-soft btn-sm" type="button" id="wbMode">${state.mode === 'surface' ? '路面分层着色' : '按难度着色'}</button>
          <button class="btn ${state.compareOpen ? 'btn-primary' : 'btn-ghost'} btn-sm" type="button" id="wbCompareToggle">${WE.icon('mountain', 14)} 海拔对比</button>
          <div class="wb-divider"></div>
          <button class="btn btn-ghost btn-sm" type="button" id="wbFit">${WE.icon('crosshair', 14)} 适配全览</button>
          <button class="btn btn-ghost btn-sm" type="button" id="wbImport">${WE.icon('upload', 14)} 导入 GPX/KML</button>
          <button class="btn btn-ghost btn-sm" type="button" id="wbExport">${WE.icon('download', 14)} 合并导出</button>
        </div>
      </div>
    </div>`;

    map = WE.map.create(util.$('#wbMap'), { zoom: 8, center: [113, 31] });

    /* 图层搜索（防抖） */
    const wbSearch = util.$('#wbSearch');
    wbSearch.addEventListener('input', util.debounce(() => {
      state.search = wbSearch.value;
      renderLayerTree();
    }, 120));

    /* 移动端双 Tab 切换 */
    util.$$('[data-wb-switch]', app).forEach(btn => btn.addEventListener('click', () => {
      state.mobileTab = btn.dataset.wbSwitch;
      util.$('#wbRoot').setAttribute('data-wb-tab', state.mobileTab);
      util.$$('[data-wb-switch]', app).forEach(b => b.classList.toggle('active', b.dataset.wbSwitch === state.mobileTab));
    }));

    function currentView() {
      return map && typeof map.getViewBoundsWgs === 'function' ? map.getViewBoundsWgs() : null;
    }
    util.$('#wbAll').addEventListener('click', () => {
      const view = currentView();
      if (!view) { WE.toast('当前为等高线示意模式，请按分组选择路线'); return; }
      const candidates = data.routes.filter(r => inView(r, view));
      if (!candidates.length) { WE.toast('当前视野内没有路线'); return; }
      const slots = remainingSlots() + state.selected.length;
      if (!slots) { canAddLayer(); return; }
      state.selected = candidates.slice(0, slots).map(r => r.id);
      renderLayerTree();
      WE.toast(`已选中当前视野内 ${state.selected.length} 条路线${candidates.length > slots ? `（上限 ${MAX_SELECT} 条）` : ''}`);
      renderMap();
    });
    util.$('#wbNone').addEventListener('click', () => {
      state.selected = []; state.selectedMine = []; state.extra = [];
      renderLayerTree();
      renderMap();
    });
    util.$('#wbMode').addEventListener('click', e => {
      state.mode = state.mode === 'surface' ? 'difficulty' : 'surface';
      e.currentTarget.textContent = state.mode === 'surface' ? '路面分层着色' : '按难度着色';
      WE.toast(state.mode === 'surface' ? '已开启路面类型分层' : '已切换为难度着色');
      renderMap();
    });
    const toggleCompare = open => {
      state.compareOpen = open == null ? !state.compareOpen : open;
      const btn = util.$('#wbCompareToggle');
      if (btn) {
        btn.classList.toggle('btn-primary', state.compareOpen);
        btn.classList.toggle('btn-ghost', !state.compareOpen);
      }
      renderCompareChart(lastLoadedList);
    };
    util.$('#wbCompareToggle').addEventListener('click', () => toggleCompare());
    util.$('#wbCloseCompare').addEventListener('click', () => toggleCompare(false));
    util.$('#wbFit').addEventListener('click', () => renderMap());
    util.$('#wbImport').addEventListener('click', () => openImportModal(map));

    util.$('#wbExport').addEventListener('click', async e => {
      const selected = selectedRoutes();
      if (!selected.length) { WE.toast('请先勾选至少一条轨迹'); return; }
      const button = e.currentTarget;
      button.disabled = true;
      try {
        const results = await Promise.allSettled(selected.map(loadLayer));
        if (!button.isConnected) return;
        const failed = results.findIndex(result => result.status === 'rejected');
        if (failed >= 0) {
          WE.toast(`导出失败：「${selected[failed].name}」的完整轨迹不可用，请重试或取消勾选`);
          return;
        }
        const features = results.map(({ value: r }) => {
          const segs = geo.normalizeSegments(r.segments || r.points);
          return {
            type: 'Feature',
            properties: { name: r.name, credit: r.credit, crs: 'WGS-84' },
            geometry: segs.length > 1
              ? { type: 'MultiLineString', coordinates: segs }
              : { type: 'LineString', coordinates: segs[0] }
          };
        });
        util.download(JSON.stringify({ type: 'FeatureCollection', features }), 'walkearth_workbench.geojson', 'application/geo+json');
        WE.toast(`已合并导出 ${features.length} 条轨迹`);
      } finally {
        button.disabled = false;
      }
    });

    renderLayerTree();
    renderMap(focusId);
    if (focusId) {
      const added = data.getById(focusId) || mine.find(t => t.id === focusId);
      if (added) WE.toast(`已将「${added.name}」加入工作台`);
    }
    return function destroy() { if (map) { map.destroy(); map = null; } };
  };

})(window);
