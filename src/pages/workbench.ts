/* ============================================================
   pages/workbench.ts — 地图工作台（PostGIS 全库接入 + IndexedDB 个人库 + KMZ 直解）
   ============================================================ */
import { geo, icon, modal, SURFACES, toast, util } from '../core';
import { mapEngine } from '../map';
import { compareRegions } from '../regions';
import { routeRepo } from '../repository';
import { trackStorage } from '../storage';
import type { BBox, MapController, RouteSummary, SavedTrack, TrackSegment } from '../types';

const diffColor: Record<string, string> = { easy: '#278468', moderate: '#2f6fd6', hard: '#cf463d', unknown: '#66756e', mine: '#6d5ce3' };
const comparePalette = ['#1a6953', '#d96b27', '#2f6fd6', '#6d5ce3', '#cf463d', '#0f766e'];
const MAX_SELECT = 12;

interface WorkbenchLayer {
  id: string;
  name: string;
  location: string;
  routeId?: string;
  source?: string;
  savedTrack?: SavedTrack;
  catalogRoute?: RouteSummary;
  segments: TrackSegment[];
  points: RouteSummary['points'];
  distance: number;
  gain: number | null;
  credit?: string | null;
  elevationSource?: string | null;
  surfaces: RouteSummary['surfaces'];
  elevation: number[];
  surfaceTypes: string[];
  difficulty: string;
}

const state = {
  selected: ['wugongshan', 'xihu-trail', 'huangshan'] as string[],
  selectedMine: [] as string[],
  mode: 'surface' as 'surface' | 'difficulty',
  extra: [] as WorkbenchLayer[],
  search: '',
  compareOpen: false,
  mobileTab: 'layers' as 'layers' | 'stats',
};

export function renderWorkbenchPage(params: Record<string, string> = {}): () => void {
  const app = util.$('#app')!;
  let map: MapController | null = null;
  let allRoutes: RouteSummary[] = [];
  let renderVersion = 0;
  let lastLoadedList: WorkbenchLayer[] = [];
  let destroyed = false;

  const remainingSlots = () => Math.max(0, MAX_SELECT - state.selected.length - state.selectedMine.length - state.extra.length);
  const canAddLayer = () => {
    if (remainingSlots()) return true;
    toast(`同时叠加不超过 ${MAX_SELECT} 条轨迹`);
    return false;
  };

  const routeById = (id: string) => allRoutes.find(r => r.id === id) || routeRepo.getCachedById(id);

  const mineTracks = () => trackStorage.read().filter(t =>
    t && (geo.normalizeSegments(t.segments || t.points).length > 0 || (t.source === 'follow' && t.routeId))
  );

  const catalogToLayer = (r: RouteSummary): WorkbenchLayer => {
    const segs = routeRepo.displaySegments(r);
    const pts = geo.flattenSegments(segs);
    const eles = pts.map(p => p[2]).filter((v): v is number => Number.isFinite(v));
    return {
      id: r.id,
      name: r.name,
      location: r.location,
      source: r.source,
      catalogRoute: r,
      segments: segs,
      points: pts,
      distance: r.distance || 0,
      gain: r.gain,
      credit: r.credit,
      elevationSource: r.elevationSource,
      surfaces: r.surfaces || [],
      elevation: eles,
      surfaceTypes: r.surfaceTypes || [],
      difficulty: r.difficulty || 'unknown',
    };
  };

  const mineToLayer = (t: SavedTrack, resolved?: { segments?: TrackSegment[]; points?: RouteSummary['points']; surfaces?: RouteSummary['surfaces']; gain?: number | null; credit?: string | null }): WorkbenchLayer => {
    const linked = t.source === 'follow' && t.routeId ? routeById(t.routeId) : null;
    const directSegs = geo.normalizeSegments(resolved?.segments || resolved?.points || t.segments || t.points);
    const segs = directSegs.length ? directSegs : routeRepo.displaySegments(linked);
    const pts = geo.flattenSegments(segs);
    const surfaces = resolved?.surfaces || t.surfaces || linked?.surfaces || [];
    return {
      id: t.id,
      name: t.name || '未命名轨迹',
      location: t.city || '我的轨迹',
      routeId: t.routeId,
      source: t.source,
      savedTrack: t,
      segments: segs,
      points: pts,
      distance: +(t.distance ?? geo.distanceOf(segs) / 1000).toFixed(1),
      gain: t.gain ?? resolved?.gain ?? linked?.gain ?? null,
      credit: t.credit ?? resolved?.credit ?? linked?.credit,
      elevationSource: linked?.elevationSource,
      surfaces,
      elevation: pts.map(p => p[2]).filter((v): v is number => Number.isFinite(v)),
      surfaceTypes: Array.from(new Set(surfaces.map(s => s.type).filter(Boolean))),
      difficulty: 'mine',
    };
  };

  const selectedLayers = (): WorkbenchLayer[] => [
    ...state.selected.map(id => routeById(id)).filter((r): r is RouteSummary => Boolean(r)).map(catalogToLayer),
    ...mineTracks().filter(t => state.selectedMine.includes(t.id)).map(t => mineToLayer(t)),
    ...state.extra,
  ];

  const renderStats = (list: WorkbenchLayer[]) => {
    const dist = list.reduce((s, r) => s + (r.distance || 0), 0);
    const gain = list.some(r => r.gain == null)
      ? (list.some(r => r.gain != null) ? '部分未提供' : '未提供')
      : list.reduce((s, r) => s + (r.gain || 0), 0) + ' m';
    const eleAll = list.flatMap(r => r.elevation || []);
    const surfaceCount: Record<string, number> = {};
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
      <div class="wb-stat"><span>最高海拔</span><b class="mono-num">${list.length && list.every(r => r.elevation.length > 0) && eleAll.length ? Math.round(eleAll.reduce((a, b) => Math.max(a, b), -Infinity)) + ' m' : '未提供'}</b></div>
      ${top.length ? `<div style="margin-top:12px"><div class="legend-title">路面构成（估算）</div>
        ${top.map(t => `<div style="display:flex;align-items:center;gap:7px;margin:6px 0;font-size:11.5px"><i class="legend-swatch" style="background:${SURFACES[t] || '#888'}"></i><span style="flex:1">${util.esc(t)}</span><b class="mono-num">${surfaceCount[t].toFixed(1)} km</b></div>`).join('')}
      </div>` : ''}`;
  };

  const renderCompareChart = (list: WorkbenchLayer[]) => {
    const drawer = util.$<HTMLElement>('#wbCompareDrawer');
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
      legend.innerHTML = '<span class="tiny muted">当前勾选的轨迹暂无海拔高程数据（请勾选 OSM、香港 DEM 步道或含高程的个人轨迹）</span>';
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
        points: pts.map((p, i) => [cum[i], p[2] as number] as [number, number]),
      };
    });

    const maxKm = Math.max(...series.map(s => s.maxKm), 1);
    const allE = series.flatMap(s => s.points.map(p => p[1]));
    const minE = Math.min(...allE) - 30;
    const maxE = Math.max(...allE) + 40;
    const W = 640, H = 148, pad = { l: 42, r: 12, t: 10, b: 22 };
    const X = (km: number) => pad.l + (km / maxKm) * (W - pad.l - pad.r);
    const Y = (e: number) => H - pad.b - ((e - minE) / Math.max(1, maxE - minE)) * (H - pad.t - pad.b);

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
    const hasDem = withElev.some(r => r.elevationSource?.includes('DEM'));
    legend.innerHTML = series.map(s => `<span><i style="background:${s.color}"></i>${util.esc(s.name)}</span>`).join('') +
      (hasDem ? '<span class="tiny muted">（含 DEM 30m 地形高程估算）</span>' : '');
  };

  const loadLayer = async (layer: WorkbenchLayer): Promise<WorkbenchLayer> => {
    if (layer.savedTrack) {
      return mineToLayer(layer.savedTrack, await routeRepo.resolveSavedTrack(layer.savedTrack));
    }
    if (layer.catalogRoute) {
      const loaded = await routeRepo.ensureTrack(layer.catalogRoute);
      return catalogToLayer(loaded);
    }
    return layer;
  };

  const renderMap = async (focusSingleId?: string | null) => {
    if (!map || destroyed) return;
    const targetMap = map;
    const version = ++renderVersion;
    const selected = selectedLayers();
    const results = await Promise.allSettled(selected.map(loadLayer));
    if (destroyed || map !== targetMap || version !== renderVersion) return;
    const list = results.map((res, i) => (res.status === 'fulfilled' ? res.value : selected[i]));
    lastLoadedList = list;
    const tracks = list
      .filter(r => geo.normalizeSegments(r.segments || r.points).length > 0)
      .map(r => ({
        id: r.id,
        countryCode: r.catalogRoute?.countryCode,
        segments: geo.normalizeSegments(r.segments || r.points),
        color: diffColor[r.difficulty] || '#6d5ce3',
        width: list.length > 5 ? 4 : 6,
        surfaces: state.mode === 'surface' ? r.surfaces : null,
        showEndpoints: list.length <= 4,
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
    const unavailable = results.filter(r => r.status === 'rejected').length;
    if (count) {
      count.textContent = unavailable
        ? `${list.length} 已选 · ${unavailable} 未加载`
        : `${list.length} / ${MAX_SELECT}`;
    }
  };

  const publicGroups = () => {
    const byKey = new Map<string, { countryCode: string; region: string; title: string; items: RouteSummary[]; defaultOpen: boolean }>();
    for (const r of allRoutes) {
      const reg = r.adminRegion || r.province || '其他';
      if (r.source === 'afcd' && reg === '香港') {
        const sub = r.city || '香港';
        const key = `CN::香港::${sub}`;
        if (!byKey.has(key)) byKey.set(key, { countryCode: 'CN', region: '香港', title: `中国 · 香港 · ${sub}`, items: [], defaultOpen: false });
        byKey.get(key)!.items.push(r);
      } else {
        const key = `${r.countryCode}::${reg}`;
        if (!byKey.has(key)) {
          byKey.set(key, {
            countryCode: r.countryCode || 'CN',
            region: reg,
            title: `${r.country} · ${reg}`,
            items: [],
            defaultOpen: ['北京', '浙江', '四川', '云南'].includes(reg) || r.countryCode !== 'CN',
          });
        }
        byKey.get(key)!.items.push(r);
      }
    }
    return Array.from(byKey.entries())
      .sort((a, b) => {
        const aCn = a[1].countryCode === 'CN' ? 0 : 1;
        const bCn = b[1].countryCode === 'CN' ? 0 : 1;
        if (aCn !== bCn) return aCn - bCn;
        if (aCn === 0) return compareRegions(a[1].region, b[1].region) || a[1].title.localeCompare(b[1].title, 'zh-CN');
        return a[1].title.localeCompare(b[1].title, 'zh-CN');
      })
      .map(([key, g]) => ({ key, title: g.title, items: g.items, defaultOpen: g.defaultOpen }));
  };

  const matchesSearch = (item: { name?: string; searchAlias?: string; location?: string; country?: string; adminRegion?: string; city?: string; region?: string | null }, q: string) => {
    if (!q) return true;
    const text = [item.country, item.adminRegion, item.name, item.searchAlias, item.location, item.city, item.region].join(' ').toLowerCase();
    return text.includes(q);
  };

  const renderLayerTree = () => {
    const scroll = util.$('#wbLayerScroll');
    if (!scroll) return;
    const q = state.search.trim().toLowerCase();
    const mine = mineTracks().filter(t => matchesSearch(t, q));
    const extras = state.extra.filter(t => matchesSearch(t, q));
    const groups = publicGroups().map(g => ({
      ...g,
      items: g.items.filter(r => matchesSearch(r, q)),
    })).filter(g => g.items.length > 0);

    let html = '';
    if (extras.length) {
      html += `<details class="wb-accordion" open>
        <summary><span class="wb-acc-title"><span class="wb-acc-caret">▶</span>临时导入 · ${extras.length}</span></summary>
        ${extras.map(r => `<div class="wb-layer-item">
          <i class="wb-layer-swatch" style="background:#6d5ce3"></i>
          <span class="wb-layer-name" title="${util.esc(r.name)}">${util.esc(r.name)}</span>
          <span class="wb-layer-km mono-num">${r.distance}km</span>
          <button class="wb-layer-act" type="button" data-focus-id="${util.esc(r.id)}" title="定位该轨迹">${icon('crosshair', 13)}</button>
          <button class="wb-layer-act danger" type="button" data-remove-extra="${util.esc(r.id)}" title="移除临时轨迹">${icon('close', 13)}</button>
        </div>`).join('')}
      </details>`;
    }

    html += `<details class="wb-accordion" open>
      <summary><span class="wb-acc-title"><span class="wb-acc-caret">▶</span>我的轨迹 (${trackStorage.backendName === 'indexeddb' ? 'IDB' : '本地'}) · ${mine.length}</span></summary>
      ${mine.length
        ? mine.map(t => `<div class="wb-layer-item">
            <input type="checkbox" data-mine-layer="${util.esc(t.id)}" ${state.selectedMine.includes(t.id) ? 'checked' : ''}/>
            <i class="wb-layer-swatch" style="background:#6d5ce3"></i>
            <span class="wb-layer-name" title="${util.esc(t.name || '')}">${util.esc(t.name || '未命名轨迹')}</span>
            <span class="wb-layer-km mono-num">${(t.distance || 0).toFixed(1)}km</span>
            ${state.selectedMine.includes(t.id) ? `<button class="wb-layer-act" type="button" data-focus-id="${util.esc(t.id)}" title="定位该轨迹">${icon('crosshair', 13)}</button>` : ''}
          </div>`).join('')
        : `<div class="tiny muted" style="padding:5px 8px">${q ? '无匹配的本地轨迹' : '暂无本地轨迹，可点击下方导入 GPX / KML / KMZ'}</div>`}
    </details>`;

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
          ${state.selected.includes(r.id) ? `<button class="wb-layer-act" type="button" data-focus-id="${util.esc(r.id)}" title="聚焦该路线">${icon('crosshair', 13)}</button>` : ''}
        </div>`).join('')}
      </details>`;
    });

    if (!groups.length && !mine.length && !extras.length) {
      html = '<div class="empty-state" style="padding:28px 10px"><div class="tiny">没有找到匹配的轨迹图层</div></div>';
    }
    scroll.innerHTML = html;
    bindLayerTreeEvents();
  };

  const bindLayerTreeEvents = () => {
    const scroll = util.$('#wbLayerScroll');
    if (!scroll) return;
    util.$$<HTMLInputElement>('[data-layer]', scroll).forEach(c => c.addEventListener('change', () => {
      const id = c.dataset.layer!;
      if (c.checked && !state.selected.includes(id)) {
        if (!canAddLayer()) { c.checked = false; return; }
        state.selected.push(id);
      } else if (!c.checked) {
        state.selected = state.selected.filter(x => x !== id);
      }
      renderLayerTree();
      void renderMap();
    }));
    util.$$<HTMLInputElement>('[data-mine-layer]', scroll).forEach(c => c.addEventListener('change', () => {
      const id = c.dataset.mineLayer!;
      if (c.checked && !state.selectedMine.includes(id)) {
        if (!canAddLayer()) { c.checked = false; return; }
        state.selectedMine.push(id);
      } else if (!c.checked) {
        state.selectedMine = state.selectedMine.filter(x => x !== id);
      }
      renderLayerTree();
      void renderMap();
    }));
    util.$$<HTMLElement>('[data-group-all]', scroll).forEach(btn => btn.addEventListener('click', e => {
      e.preventDefault();
      e.stopPropagation();
      const group = publicGroups().find(g => g.title === btn.dataset.groupAll);
      if (!group) return;
      const items = group.items.filter(r => !state.selected.includes(r.id));
      const slots = remainingSlots();
      if (items.length > slots) toast(`同时叠加不超过 ${MAX_SELECT} 条轨迹`);
      state.selected.push(...items.slice(0, slots).map(r => r.id));
      renderLayerTree();
      void renderMap();
    }));
    util.$$<HTMLElement>('[data-focus-id]', scroll).forEach(btn => btn.addEventListener('click', e => {
      e.stopPropagation();
      const id = btn.dataset.focusId!;
      const found = lastLoadedList.find(r => r.id === id);
      if (found && map) {
        map.focus(geo.normalizeSegments(found.segments || found.points));
        toast(`已聚焦：${found.name}`);
      }
    }));
    util.$$<HTMLElement>('[data-remove-extra]', scroll).forEach(btn => btn.addEventListener('click', e => {
      e.stopPropagation();
      const id = btn.dataset.removeExtra!;
      state.extra = state.extra.filter(r => r.id !== id);
      renderLayerTree();
      void renderMap();
      toast('已移除临时导入轨迹');
    }));
  };

  const openImportModal = (targetMap: MapController | null) => {
    if (!canAddLayer()) return;
    modal({
      title: '临时导入轨迹到工作台',
      body: `<div style="display:grid;gap:12px">
        <p class="tiny muted" style="margin:0;line-height:1.7">支持直接导入 <b>.gpx、.kml 或 .kmz</b> 压缩轨迹（浏览器本地直解），并作为临时图层叠加在当前地图上。如需永久保存至 IndexedDB，请前往「我的轨迹」。</p>
        <div>
          <label class="field-label" for="wbModalCoord">文件原始坐标系</label>
          <select id="wbModalCoord" class="field-input">
            <option value="wgs84" selected>WGS-84（标准 GPX / 本站导出）</option>
            <option value="gcj02">GCJ-02（两步路 / 高德 / 腾讯 KML/KMZ）</option>
          </select>
        </div>
        <div>
          <label class="field-label" for="wbModalFile">选择轨迹文件</label>
          <input type="file" id="wbModalFile" class="field-input" accept=".gpx,.kml,.kmz" />
        </div>
      </div>`,
      foot: `<button class="btn btn-ghost" type="button" data-close>取消</button><button class="btn btn-primary" type="button" id="wbModalDoImport">确认导入</button>`,
      onMount(root, close) {
        util.$('#wbModalDoImport', root)?.addEventListener('click', async () => {
          const input = util.$<HTMLInputElement>('#wbModalFile', root);
          const f = input?.files?.[0];
          if (!f) { toast('请先选择一个 .gpx、.kml 或 .kmz 文件'); return; }
          const coordSystem = (util.$<HTMLSelectElement>('#wbModalCoord', root)?.value || 'wgs84') as 'wgs84' | 'gcj02';
          try {
            const { parsed } = await geo.parseFile(f, coordSystem);
            if (destroyed || map !== targetMap || !canAddLayer()) return;
            const segs = parsed.segments;
            state.extra.push({
              id: 'extra_' + Date.now(),
              name: parsed.name,
              location: '临时导入',
              segments: segs,
              points: parsed.points,
              surfaces: [],
              elevation: parsed.points.map(p => p[2]).filter((v): v is number => Number.isFinite(v)),
              credit: parsed.credit,
              difficulty: 'mine',
              distance: +(geo.distanceOf(segs) / 1000).toFixed(1),
              gain: geo.gainOf(segs),
              surfaceTypes: [],
            });
            close();
            renderLayerTree();
            void renderMap();
            toast(`已导入 ${parsed.format.toUpperCase()}（${parsed.points.length} 个航点）`);
          } catch (err) {
            toast((err as Error).message || '导入失败');
          }
        });
      },
    });
  };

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
          <span class="badge badge-green mono-num" id="wbCount">加载中</span>
        </div>
        <label class="wb-search-wrap">
          ${icon('search', 14)}
          <input type="search" id="wbSearch" placeholder="搜索公开路线与本地轨迹…" value="${util.esc(state.search)}" />
        </label>
      </div>
      <div class="wb-scroll" id="wbLayerScroll"><div class="empty-state" style="padding:26px 10px"><div class="tiny">正在载入全库路线…</div></div></div>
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
          <button class="icon-btn" type="button" id="wbCloseCompare" style="width:28px;height:28px" aria-label="收起对比">${icon('close', 15)}</button>
        </div>
        <div class="wb-compare-legend" id="wbCompareLegend"></div>
        <div id="wbCompareSvg"></div>
      </div>

      <div class="wb-bottom">
        <button class="btn btn-soft btn-sm" type="button" id="wbMode">${state.mode === 'surface' ? '路面分层着色' : '按难度着色'}</button>
        <button class="btn ${state.compareOpen ? 'btn-primary' : 'btn-ghost'} btn-sm" type="button" id="wbCompareToggle">${icon('mountain', 14)} 海拔对比</button>
        <div class="wb-divider"></div>
        <button class="btn btn-ghost btn-sm" type="button" id="wbFit">${icon('crosshair', 14)} 适配全览</button>
        <button class="btn btn-ghost btn-sm" type="button" id="wbImport">${icon('upload', 14)} 导入 GPX/KML/KMZ</button>
        <button class="btn btn-ghost btn-sm" type="button" id="wbExport">${icon('download', 14)} 合并导出</button>
      </div>
    </div>
  </div>`;

  map = mapEngine.create(util.$('#wbMap')!, { zoom: 8, center: [114.18, 22.30] });

  const wbSearch = util.$<HTMLInputElement>('#wbSearch')!;
  wbSearch.addEventListener('input', util.debounce(() => {
    state.search = wbSearch.value;
    renderLayerTree();
  }, 120));

  util.$$<HTMLElement>('[data-wb-switch]', app).forEach(btn => btn.addEventListener('click', () => {
    state.mobileTab = (btn.dataset.wbSwitch || 'layers') as 'layers' | 'stats';
    util.$('#wbRoot')?.setAttribute('data-wb-tab', state.mobileTab);
    util.$$<HTMLElement>('[data-wb-switch]', app).forEach(b => b.classList.toggle('active', b.dataset.wbSwitch === state.mobileTab));
  }));

  const currentView = (): BBox | null => map?.getViewBoundsWgs() ?? null;
  util.$('#wbAll')?.addEventListener('click', () => {
    const view = currentView();
    if (!view) { toast('当前为等高线示意模式，请按分组选择路线'); return; }
    const candidates = allRoutes.filter(r => geo.bboxIntersects(r.bbox || geo.boundsOf(routeRepo.displaySegments(r)), view));
    if (!candidates.length) { toast('当前视野内没有路线'); return; }
    const slots = remainingSlots() + state.selected.length;
    if (!slots) { canAddLayer(); return; }
    state.selected = candidates.slice(0, slots).map(r => r.id);
    renderLayerTree();
    toast(`已选中当前视野内 ${state.selected.length} 条路线${candidates.length > slots ? `（上限 ${MAX_SELECT} 条）` : ''}`);
    void renderMap();
  });

  util.$('#wbNone')?.addEventListener('click', () => {
    state.selected = [];
    state.selectedMine = [];
    state.extra = [];
    renderLayerTree();
    void renderMap();
  });

  util.$('#wbMode')?.addEventListener('click', e => {
    state.mode = state.mode === 'surface' ? 'difficulty' : 'surface';
    (e.currentTarget as HTMLElement).textContent = state.mode === 'surface' ? '路面分层着色' : '按难度着色';
    toast(state.mode === 'surface' ? '已开启路面类型分层' : '已切换为难度着色');
    void renderMap();
  });

  const toggleCompare = (open?: boolean) => {
    state.compareOpen = open == null ? !state.compareOpen : open;
    const btn = util.$('#wbCompareToggle');
    if (btn) {
      btn.classList.toggle('btn-primary', state.compareOpen);
      btn.classList.toggle('btn-ghost', !state.compareOpen);
    }
    renderCompareChart(lastLoadedList);
  };
  util.$('#wbCompareToggle')?.addEventListener('click', () => toggleCompare());
  util.$('#wbCloseCompare')?.addEventListener('click', () => toggleCompare(false));
  util.$('#wbFit')?.addEventListener('click', () => { void renderMap(); });
  util.$('#wbImport')?.addEventListener('click', () => openImportModal(map));

  util.$('#wbExport')?.addEventListener('click', async e => {
    const selected = selectedLayers();
    if (!selected.length) { toast('请先勾选至少一条轨迹'); return; }
    const button = e.currentTarget as HTMLButtonElement;
    button.disabled = true;
    try {
      const results = await Promise.allSettled(selected.map(loadLayer));
      if (!button.isConnected) return;
      const failed = results.findIndex(r => r.status === 'rejected');
      if (failed >= 0) {
        toast(`导出失败：「${selected[failed].name}」的完整轨迹不可用，请重试或取消勾选`);
        return;
      }
      const features = results.map(res => {
        const r = (res as PromiseFulfilledResult<WorkbenchLayer>).value;
        const segs = geo.normalizeSegments(r.segments || r.points);
        return {
          type: 'Feature',
          properties: { name: r.name, credit: r.credit, crs: 'WGS-84' },
          geometry: segs.length > 1
            ? { type: 'MultiLineString', coordinates: segs }
            : { type: 'LineString', coordinates: segs[0] },
        };
      });
      util.download(JSON.stringify({ type: 'FeatureCollection', features }), 'walkearth_workbench.geojson', 'application/geo+json');
      toast(`已合并导出 ${features.length} 条轨迹`);
    } finally {
      button.disabled = false;
    }
  });

  // 异步拉取全量路线目录 + IndexedDB 本地轨迹
  void Promise.all([routeRepo.getAllRoutes(), trackStorage.init()]).then(([routes]) => {
    if (destroyed) return;
    allRoutes = routes;
    const mine = mineTracks();
    state.selected = state.selected.filter(id => allRoutes.some(r => r.id === id));
    if (!state.selected.length && !state.selectedMine.length && !state.extra.length && allRoutes.length) {
      state.selected = allRoutes.slice(0, 3).map(r => r.id);
    }
    state.selectedMine = state.selectedMine.filter(id => mine.some(t => t.id === id));

    let focusId: string | null = null;
    if (params.add) {
      const target = routeById(params.add);
      if (target) {
        if (!state.selected.includes(target.id)) {
          if (!remainingSlots() && state.selected.length) state.selected.shift();
          if (remainingSlots()) state.selected.push(target.id);
        }
        focusId = target.id;
      }
    }
    if (params.addMine) {
      const targetMine = mine.find(t => t.id === params.addMine);
      if (targetMine) {
        if (!state.selectedMine.includes(targetMine.id)) {
          if (!remainingSlots() && state.selected.length) state.selected.shift();
          if (remainingSlots()) state.selectedMine.push(targetMine.id);
        }
        focusId = targetMine.id;
      }
    }

    wbSearch.placeholder = `搜索 ${allRoutes.length + mine.length} 条轨迹…`;
    renderLayerTree();
    void renderMap(focusId);
    if (focusId) {
      const added = routeById(focusId) || mine.find(t => t.id === focusId);
      if (added) toast(`已将「${added.name}」加入工作台`);
    }
  });

  return () => {
    destroyed = true;
    if (map) { map.destroy(); map = null; }
  };
}
