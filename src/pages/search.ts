/* ============================================================
   pages/search.ts — 路线发现页（国家 / 省级同级地区 / 城市三级图谱 + PostGIS 空间检索）
   ============================================================ */
import { art, geo, icon, SURFACES, toast, util } from '../core';
import { mapEngine } from '../map';
import { CHINA_MACRO_ZONES, compareRegions, QUICK_REGION_BAR } from '../regions';
import { routeRepo } from '../repository';
import { trackStorage } from '../storage';
import type {
  BBox,
  CityFacet,
  CountryFacet,
  DifficultyLevel,
  MapController,
  RegionFacet,
  RouteSummary,
} from '../types';

interface SearchState {
  q: string;
  country: string; // e.g. '' (all) or 'CN'
  region: string;  // e.g. '' (all) or '北京' | '香港' | '台湾' | '四川' ...
  city: string;    // secondary city / district inside region
  distance: number | null;
  gain: number | null;
  duration: number | null;
  difficulty: DifficultyLevel | 'all';
  source: '' | 'real' | 'afcd' | 'osm';
  favoritesOnly: boolean;
  surfaces: string[];
  sort: 'recommend' | 'official' | 'hot' | 'distance' | 'gain' | 'rating';
  colorMode: 'difficulty' | 'source';
  viewBounds: BBox | null;
  nearbyMode: { lng: number; lat: number; label: string; radiusKm: number } | null;
  selectedId: string | null;
  mobileView: 'list' | 'map';
}

const defaultState = (): SearchState => ({
  q: '', country: '', region: '', city: '',
  distance: null, gain: null, duration: null,
  difficulty: 'all', source: '', favoritesOnly: false, surfaces: [],
  sort: 'recommend', colorMode: 'difficulty',
  viewBounds: null, nearbyMode: null, selectedId: null, mobileView: 'list',
});

const state: SearchState = defaultState();

const rangeFilters: Array<{ key: 'distance' | 'gain' | 'duration'; label: string; min: number; max: number; step: number; format: (v: number) => string }> = [
  { key: 'distance', label: '距离上限', min: 2, max: 60, step: 2, format: v => v + ' km' },
  { key: 'gain', label: '累计爬升上限', min: 100, max: 4000, step: 100, format: v => v + ' m' },
  { key: 'duration', label: '预计耗时上限', min: 1, max: 20, step: 0.5, format: v => util.fmtH(v) },
];

const diffLabel: Record<DifficultyLevel, string> = { easy: '轻松', moderate: '适中', hard: '困难', unknown: '未评级' };
const diffColor: Record<DifficultyLevel, string> = { easy: '#278468', moderate: '#2f6fd6', hard: '#cf463d', unknown: '#66756e' };
const sourceColor: Record<string, string> = { afcd: '#1a6953', osm: '#2f6fd6', demo: '#d96b27' };

const PAGE_LIMIT = 48;
const MAP_SHOW_MAX = 48;

export function renderSearchPage(params: Record<string, string> = {}): () => void {
  const app = util.$('#app')!;
  let map: MapController | null = null;
  let currentList: RouteSummary[] = [];
  let currentTotal = 0;
  let hasMore = false;
  let activeEngine: 'postgis' | 'static' = 'static';
  let latestCountries: CountryFacet[] = [];
  let latestRegions: RegionFacet[] = [];
  let latestCities: CityFacet[] = [];
  let querySeq = 0;
  let pendingViewBounds: BBox | null = null;
  let destroyed = false;

  // Apply explicit deep-link query params (e.g. #/search?country=CN&region=四川&city=阿坝)
  if ('country' in params || 'region' in params || 'city' in params || 'q' in params) {
    state.country = params.country || '';
    state.region = params.region || '';
    state.city = params.city || '';
    if ('q' in params) state.q = params.q || '';
    state.nearbyMode = null;
    state.viewBounds = null;
    state.selectedId = null;
  }

  const trackColor = (r: RouteSummary) => {
    if (state.colorMode === 'source') return sourceColor[r.source] || '#2f6fd6';
    return diffColor[r.difficulty] || diffColor.unknown;
  };

  const activeFilterCount = () => {
    let n = 0;
    if (state.distance != null) n++;
    if (state.gain != null) n++;
    if (state.duration != null) n++;
    if (state.difficulty !== 'all') n++;
    if (state.surfaces.length) n += state.surfaces.length;
    return n;
  };

  const rangeFilterHTML = ({ key, label, min, max, step, format }: typeof rangeFilters[number]) => {
    const unlimited = max + step;
    const value = state[key];
    const display = value === null ? '不限' : format(value);
    return `<div class="filter-group">
      <div class="filter-group-title"><label for="range-${key}">${label}</label><span class="val mono-num" id="range-${key}-value">${display}</span></div>
      <div class="range-row"><input type="range" id="range-${key}" min="${min}" max="${unlimited}" step="${step}" value="${value ?? unlimited}" aria-valuetext="${display}"/></div>
    </div>`;
  };

  app.innerHTML = `<div class="page search-page" id="searchPageRoot" data-mobile-view="${state.mobileView}">
    <section class="search-toolbar" aria-label="路线搜索与国家地区筛选">
      <label class="search-box">
        ${icon('search', 16)}
        <input id="qInput" type="search" placeholder="搜索地区、山脉或步道，如「武功山」「虎跳峡」「玉山」" value="${util.esc(state.q)}" />
        <button class="search-box-clear" id="qClear" type="button" aria-label="清空搜索" ${state.q ? '' : 'hidden'}>${icon('close', 13)}</button>
      </label>

      <button class="region-atlas-trigger" type="button" id="btnRegionAtlas" aria-expanded="false" aria-controls="regionAtlasPopover">
        ${icon('globe', 15)}
        <span class="region-atlas-label" id="regionAtlasLabel">全部国家 / 地区</span>
        ${icon('chevronDown', 13)}
      </button>

      <div class="toolbar-cities" id="cityChipsHost" role="group" aria-label="快捷地区与城市筛选">
        <button class="chip city-chip active" type="button" data-region="">全部</button>
      </div>

      <div class="toolbar-controls">
        <button class="chip" type="button" id="quickReal" title="只看真实公开轨迹（官方 + OSM）">真实轨迹</button>
        <button class="chip" type="button" id="quickNearby" title="基于 PostGIS 空间索引查找附近路线">${icon('crosshair', 13)} 附近</button>
        <button class="chip" type="button" id="quickFavorites">${icon('heart', 13)} 收藏</button>
        <button class="filter-trigger" type="button" id="btnFilterPopover" aria-expanded="false" aria-controls="filterPopover">
          ${icon('sliders', 15)}<span>筛选</span><span class="filter-badge" id="filterCountBadge" hidden>0</span>
        </button>
      </div>

      <!-- 国家 / 省级同级地区 / 城市三级地理图谱浮层 -->
      <div class="atlas-popover" id="regionAtlasPopover" hidden role="region" aria-label="国家与地区分类筛选">
        <div class="atlas-head">
          <div>
            <div class="eyebrow">REGIONAL ATLAS · 国家与地区分类</div>
            <div class="atlas-sub" id="atlasSubSummary">直辖市、港澳台与各省自治区同级浏览</div>
          </div>
          <div style="display:flex;align-items:center;gap:6px">
            <button class="btn btn-ghost btn-sm" type="button" id="atlasResetAll">全部地区</button>
            <button class="icon-btn" type="button" id="closeAtlasPopover" aria-label="关闭地区图谱">${icon('close', 16)}</button>
          </div>
        </div>
        <div class="atlas-countries" id="atlasCountries"></div>
        <div class="atlas-body" id="atlasZones"></div>
        <div class="atlas-cities-bar" id="atlasCitiesBar" hidden></div>
      </div>

      <div class="filter-popover" id="filterPopover" hidden role="region" aria-label="更多筛选条件">
        <div class="filter-popover-head">
          <h2 class="h3">精细筛选</h2>
          <button class="icon-btn" type="button" id="closeFilterPopover" aria-label="关闭筛选">${icon('close', 16)}</button>
        </div>
        <div class="filter-popover-body">
          ${rangeFilters.map(rangeFilterHTML).join('')}
          <div class="filter-group">
            <div class="filter-group-title"><span>难度等级</span></div>
            <div class="seg" id="diffSeg">
              <button type="button" data-d="all">全部</button>
              <button type="button" data-d="easy">轻松</button>
              <button type="button" data-d="moderate">适中</button>
              <button type="button" data-d="hard">困难</button>
            </div>
          </div>
          <div class="filter-group">
            <div class="filter-group-title"><span>数据来源</span></div>
            <div class="seg" id="sourceSeg">
              <button type="button" data-src="">全部</button>
              <button type="button" data-src="real">实测轨迹</button>
              <button type="button" data-src="afcd">香港官方</button>
              <button type="button" data-src="osm">OSM 实测</button>
            </div>
          </div>
          <div class="filter-group">
            <div class="filter-group-title"><span>路面类型</span><span class="val">可多选</span></div>
            <div class="check-grid">
              ${Object.keys(SURFACES).slice(0, 6).map(t => `<label class="check-row"><input type="checkbox" data-surface="${t}"/><span class="wb-layer-swatch" style="background:${SURFACES[t]}"></span>${t}</label>`).join('')}
            </div>
          </div>
        </div>
        <div class="filter-popover-foot">
          <button class="btn btn-ghost btn-sm" type="button" id="filterReset">重置全部</button>
          <button class="btn btn-primary btn-sm" type="button" id="filterApply">查看路线</button>
        </div>
      </div>
    </section>

    <div class="search-split">
      <aside class="search-list-pane" aria-label="路线结果列表">
        <div class="search-list-head">
          <div class="search-list-summary" id="listSummary">正在检索路线…</div>
          <select class="sort-select" id="sortSelect" aria-label="排序方式">
            <option value="recommend">各地精选均衡</option>
            <option value="gain">爬升最多</option>
            <option value="distance">距离最短</option>
            <option value="official">香港官方优先</option>
            <option value="hot">热度最高</option>
          </select>
        </div>
        <div class="route-list" id="routeList"></div>
      </aside>

      <section class="result-pane" aria-label="路线交互地图">
        <div class="map-canvas" id="searchMap"></div>
        <div class="map-overlay-top">
          <div class="map-pill">${icon('map', 15)} <span id="countPill">加载地图…</span></div>
          <div class="map-tools">
            <button class="map-tool" type="button" id="locBtn" title="回到当前结果全部视野">${icon('crosshair', 16)}<span>全览</span></button>
            <button class="map-tool" type="button" id="layerBtn" title="切换着色方式">${icon('layers', 15)}<span>按难度着色</span></button>
          </div>
        </div>
        <div class="map-legend-mini" id="mapLegendMini"></div>
        <button class="map-view-search-btn" type="button" id="btnSearchInView" hidden>${icon('search', 14)} 在此地图视野筛选</button>
      </section>
    </div>

    <div class="mobile-view-switch" role="tablist" aria-label="切换列表与地图">
      <button type="button" id="mobListBtn" class="${state.mobileView === 'list' ? 'active' : ''}">${icon('list', 15)} 列表</button>
      <button type="button" id="mobMapBtn" class="${state.mobileView === 'map' ? 'active' : ''}">${icon('map', 15)} 地图</button>
    </div>
  </div>`;

  const rootEl = util.$('#searchPageRoot')!;
  const listEl = util.$('#routeList')!;
  const countEl = util.$('#countPill')!;
  const atlasPopover = util.$<HTMLElement>('#regionAtlasPopover')!;
  const atlasBtn = util.$<HTMLElement>('#btnRegionAtlas')!;

  const toggleAtlas = (open?: boolean) => {
    const show = open == null ? atlasPopover.hidden : open;
    atlasPopover.hidden = !show;
    atlasBtn.setAttribute('aria-expanded', show ? 'true' : 'false');
    if (show) {
      popover.hidden = true;
      popBtn.setAttribute('aria-expanded', 'false');
      renderAtlasPopover();
    }
  };

  const renderMapLegend = () => {
    const el = util.$('#mapLegendMini');
    if (!el) return;
    if (state.colorMode === 'source') {
      el.innerHTML = `<span><i style="background:${sourceColor.osm}"></i>OSM 开源实测</span>
        <span><i style="background:${sourceColor.afcd}"></i>香港官方步道</span>
        <span><i style="background:${sourceColor.demo}"></i>示例路线</span>`;
    } else {
      el.innerHTML = `<span><i style="background:${diffColor.easy}"></i>轻松</span>
        <span><i style="background:${diffColor.moderate}"></i>适中</span>
        <span><i style="background:${diffColor.hard}"></i>困难</span>`;
    }
  };

  const renderMap = (preserveCamera = false) => {
    if (!map) return;
    const show = currentList.slice(0, MAP_SHOW_MAX);
    const activeRoute = state.selectedId ? currentList.find(r => r.id === state.selectedId) : null;
    if (activeRoute && !show.includes(activeRoute)) show.push(activeRoute);

    if (activeRoute && !routeRepo.hasFullTrack(activeRoute)) {
      routeRepo.ensureTrack(activeRoute).then(loaded => {
        if (!destroyed && state.selectedId === loaded.id) renderMap(false);
      }).catch(() => {});
    }

    const tracks = show.map(r => {
      const active = state.selectedId === r.id;
      const segs = routeRepo.displaySegments(r);
      return {
        id: r.id,
        label: active ? r.name : (r.countryCode === 'CN' ? r.adminRegion : `${r.country}·${r.adminRegion}`),
        countryCode: r.countryCode,
        segments: segs,
        color: active ? '#0c3127' : trackColor(r),
        width: active ? 9 : (state.selectedId ? 4 : 5),
        borderWidth: active ? 2 : 1,
        opacity: active ? 1 : (state.selectedId ? 0.3 : 0.92),
        showEndpoints: active || (!state.selectedId && show.indexOf(r) < 20),
      };
    });
    map.setTracks(tracks);

    if (!preserveCamera) {
      if (activeRoute) {
        map.focus(routeRepo.displaySegments(activeRoute));
      } else if (show.length) {
        map.focusAll();
      }
    }
    renderMapLegend();
  };

  const updateMapPill = () => {
    if (state.selectedId) {
      const sel = currentList.find(r => r.id === state.selectedId);
      countEl.innerHTML = `已聚焦 <span class="count">${util.esc(sel ? sel.name : '1 条路线')}</span> <button class="map-pill-clear" type="button" id="pillClearFocus">查看全部</button>`;
      util.$('#pillClearFocus')?.addEventListener('click', clearSelection);
    } else if (state.nearbyMode) {
      countEl.innerHTML = `附近 ${state.nearbyMode.radiusKm}km <span class="count mono-num">${currentTotal}</span> 条 <button class="map-pill-clear" type="button" id="pillClearNearby">退出附近</button>`;
      util.$('#pillClearNearby')?.addEventListener('click', () => { state.nearbyMode = null; void runQuery(); });
    } else if (state.viewBounds) {
      countEl.innerHTML = `当前视野 <span class="count mono-num">${currentTotal}</span> 条 <button class="map-pill-clear" type="button" id="pillClearBounds">取消范围</button>`;
      util.$('#pillClearBounds')?.addEventListener('click', () => { state.viewBounds = null; void runQuery(); });
    } else if (state.region) {
      const scope = state.city ? `${state.region} · ${state.city}` : state.region;
      countEl.innerHTML = `${util.esc(scope)} <span class="count mono-num">${currentTotal}</span> 条 <button class="map-pill-clear" type="button" id="pillClearRegion">全部地区</button>`;
      util.$('#pillClearRegion')?.addEventListener('click', () => { state.region = ''; state.city = ''; void runQuery(); });
    } else if (state.country) {
      const cName = latestCountries.find(c => c.code === state.country || c.name === state.country)?.name || state.country;
      countEl.innerHTML = `${util.esc(cName)} <span class="count mono-num">${currentTotal}</span> 条 <button class="map-pill-clear" type="button" id="pillClearCountry">全部国家</button>`;
      util.$('#pillClearCountry')?.addEventListener('click', () => { state.country = ''; state.region = ''; state.city = ''; void runQuery(); });
    } else {
      countEl.innerHTML = `地图展示 <span class="count mono-num">${Math.min(currentList.length, MAP_SHOW_MAX)}</span> / <span class="mono-num">${currentTotal}</span> 条`;
    }
  };

  const thumbHTML = (r: RouteSummary) => {
    const segs = routeRepo.displaySegments(r);
    const showCover = (r.cover && r.coverLocationMatch !== 'region' && r.coverLocationMatch !== 'nearby') || (r.cover && r.source !== 'afcd');
    const safeCover = showCover ? util.safeUrl(r.cover) : '';
    if (safeCover) {
      return `<img src="${util.esc(safeCover)}" alt="${util.esc(r.name)}" loading="lazy" decoding="async" />
        <span class="thumb-sil" title="路线轮廓">${art.trackSilhouette(segs, 30, 30, '#ffffff')}</span>
        ${r.featured ? '<span class="thumb-badge">精选</span>' : ''}`;
    }
    return `${art.trackThumb(segs, 192, 192, trackColor(r), '#efede6')}${r.featured ? '<span class="thumb-badge">精选</span>' : ''}`;
  };

  const itemHTML = (r: RouteSummary, favSet: Set<string>) => {
    const selected = state.selectedId === r.id;
    const isFav = favSet.has(r.id);
    const sourceBadge = r.source === 'afcd'
      ? '<span class="route-source-tag official">香港官方步道</span>'
      : r.source === 'osm'
        ? '<span class="route-source-tag custom">OSM 实测</span>'
        : '<span class="route-source-tag demo">示例模拟</span>';
    const diffBadgeClass = r.difficulty === 'easy' ? 'badge-green' : r.difficulty === 'hard' ? 'badge-red' : r.difficulty === 'moderate' ? 'badge-blue' : 'badge-outline';
    const diffText = r.grade && r.grade !== '未提供' ? r.grade : diffLabel[r.difficulty];

    return `<article class="route-item ${selected ? 'selected' : ''}" data-id="${util.esc(r.id)}" tabindex="0" role="button" aria-pressed="${selected}">
      <div class="route-thumb">${thumbHTML(r)}</div>
      <div class="route-info">
        <div class="route-head-row">
          <h3 class="route-title">${util.esc(r.name)}</h3>
          <button class="route-fav-btn ${isFav ? 'active' : ''}" type="button" data-fav="${util.esc(r.id)}" aria-label="${isFav ? '取消收藏' : '收藏路线'}" aria-pressed="${isFav}">
            ${icon(isFav ? 'heartFill' : 'heart', 15)}
          </button>
        </div>
        <div class="route-loc">${icon('pin', 12)} <span>${util.esc(r.location)}</span>${r.distanceFromPointKm != null ? ` · <b class="mono-num">距 ${r.distanceFromPointKm} km</b>` : ''}</div>
        <div class="route-meta-line">
          <span class="region-tag">${util.esc(r.countryCode === 'CN' ? r.adminRegion : `${r.country} · ${r.adminRegion}`)}</span>
          ${sourceBadge}
          ${r.elevationSource && r.source !== 'demo' ? '<span class="tiny muted">DEM 30m</span>' : ''}
        </div>
        <div class="route-stats mono-num">
          <span class="route-stat"><b>${r.distance}</b> km</span>
          ${r.gain != null ? `<span class="route-stat">↑ <b>${r.gain}</b> m</span>` : ''}
          ${r.duration != null ? `<span class="route-stat">${util.fmtH(r.duration)}</span>` : ''}
          <span class="badge ${diffBadgeClass}">${util.esc(diffText)}</span>
        </div>
        <div class="route-actions">
          <span class="route-located">${icon('crosshair', 11)} 地图已定位</span>
          <span class="route-hint-idle">点击定位路线</span>
          <button class="route-detail-btn" type="button" data-detail="${util.esc(r.id)}">查看详情 ${icon('chevron', 12)}</button>
        </div>
      </div>
    </article>`;
  };

  const paintList = () => {
    if (!currentList.length) {
      listEl.innerHTML = `<div class="empty-state">
        ${icon('route', 36)}
        <div class="h3" style="margin-bottom:6px">没有匹配的路线</div>
        <div class="tiny">试试更换关键词，或放宽地区、距离与爬升条件</div>
        <button class="btn btn-soft btn-sm" type="button" id="emptyReset" style="margin-top:14px">重置所有条件</button>
      </div>`;
      util.$('#emptyReset', listEl)?.addEventListener('click', resetAll);
      return;
    }

    const favSet = new Set(trackStorage.favoriteIds());
    let html = '';
    if (state.region && !state.nearbyMode) {
      const cName = latestCountries.find(c => c.code === state.country || c.name === state.country)?.name || '中国';
      const scopeLabel = state.city ? `${cName} · ${state.region} · ${state.city}` : `${cName} · ${state.region}`;
      html += `<div class="list-section-title"><span>${util.esc(scopeLabel)} · 已收录路线</span><span class="mono-num">${currentTotal}</span></div>`;
    } else if (state.country && !state.nearbyMode) {
      const cName = latestCountries.find(c => c.code === state.country || c.name === state.country)?.name || state.country;
      html += `<div class="list-section-title"><span>${util.esc(cName)} · 各地精选路线</span><span class="mono-num">${currentTotal}</span></div>`;
    } else if (state.sort === 'recommend' && !state.nearbyMode && !state.q && !state.source) {
      const countryCnt = latestCountries.length || 1;
      const regionCnt = latestRegions.length || 34;
      html += `<div class="list-section-title"><span>全球 ${countryCnt} 国 · ${regionCnt} 地区精选均衡推荐</span><span class="mono-num">${currentTotal}</span></div>`;
    }
    html += currentList.map(r => itemHTML(r, favSet)).join('');

    if (hasMore && !state.nearbyMode) {
      html += `<div style="padding:10px 0 6px;text-align:center">
        <button class="btn btn-ghost btn-sm" type="button" id="btnLoadMore">加载更多路线（已显示 ${currentList.length} / ${currentTotal}）</button>
      </div>`;
    }
    listEl.innerHTML = html;
    bindItems();
  };

  const setMobileView = (view: 'list' | 'map') => {
    state.mobileView = view;
    rootEl.setAttribute('data-mobile-view', view);
    util.$('#mobListBtn')?.classList.toggle('active', view === 'list');
    util.$('#mobMapBtn')?.classList.toggle('active', view === 'map');
    if (view === 'map' && map) setTimeout(() => renderMap(true), 40);
  };

  const clearSelection = () => {
    state.selectedId = null;
    util.$$('.route-item.selected', listEl).forEach(el => {
      el.classList.remove('selected');
      el.setAttribute('aria-pressed', 'false');
    });
    updateMapPill();
    renderMap(false);
  };

  const selectRoute = (id: string) => {
    if (state.selectedId === id) {
      if (window.innerWidth <= 760 && state.mobileView === 'list') setMobileView('map');
      return;
    }
    state.selectedId = id;
    map?.setHoverTrack(null);
    util.$$<HTMLElement>('.route-item', listEl).forEach(el => {
      const on = el.dataset.id === id;
      el.classList.toggle('selected', on);
      el.classList.remove('hovering');
      el.setAttribute('aria-pressed', on ? 'true' : 'false');
      if (on && el.scrollIntoView) el.scrollIntoView({ block: 'nearest', behavior: util.prefersReducedMotion() ? 'instant' : 'smooth' });
    });
    updateMapPill();
    renderMap(false);
    const target = currentList.find(r => r.id === id);
    if (target) {
      toast(`已定位：${target.name}`);
      if (window.innerWidth <= 760) setMobileView('map');
    }
  };

  const bindItems = () => {
    util.$$<HTMLElement>('.route-item', listEl).forEach(el => {
      const id = el.dataset.id!;
      el.addEventListener('mouseenter', () => {
        el.classList.add('hovering');
        if (!state.selectedId && map) {
          const r = currentList.find(item => item.id === id);
          if (r) map.setHoverTrack({ segments: routeRepo.displaySegments(r), color: '#0c3127', width: 9 });
        }
      });
      el.addEventListener('mouseleave', () => {
        el.classList.remove('hovering');
        if (!state.selectedId && map) map.setHoverTrack(null);
      });
      el.addEventListener('click', e => {
        if ((e.target as Element).closest('[data-detail], [data-fav]')) return;
        selectRoute(id);
      });
      el.addEventListener('dblclick', e => {
        if (!(e.target as Element).closest('[data-detail], [data-fav]')) location.hash = '#/route/' + encodeURIComponent(id);
      });
      el.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); selectRoute(id); } });
    });

    util.$$<HTMLElement>('[data-detail]', listEl).forEach(btn => {
      btn.addEventListener('click', e => { e.stopPropagation(); location.hash = '#/route/' + encodeURIComponent(btn.dataset.detail!); });
    });

    util.$$<HTMLElement>('[data-fav]', listEl).forEach(btn => {
      btn.addEventListener('click', e => {
        e.stopPropagation();
        const id = btn.dataset.fav!;
        const active = trackStorage.toggleFavorite(id);
        if (active === null) return;
        btn.classList.toggle('active', active);
        btn.setAttribute('aria-pressed', active ? 'true' : 'false');
        btn.innerHTML = icon(active ? 'heartFill' : 'heart', 15);
        toast(active ? '已加入收藏' : '已取消收藏');
        if (state.favoritesOnly) void runQuery();
      });
    });

    util.$('#btnLoadMore', listEl)?.addEventListener('click', () => { void runQuery({ append: true }); });
  };

  /** 渲染「国家与地区图谱」浮层：国家切换 + 直辖市&港澳台同级 + 七大地理大区 + 二级城市 */
  const renderAtlasPopover = () => {
    const cHost = util.$('#atlasCountries');
    const zHost = util.$('#atlasZones');
    const sub = util.$('#atlasSubSummary');
    const cityBar = util.$<HTMLElement>('#atlasCitiesBar');
    if (!cHost || !zHost) return;

    const totalAll = latestCountries.reduce((s, c) => s + c.count, 0);
    const totalRegions = latestRegions.length;
    if (sub) {
      sub.textContent = `已覆盖 ${latestCountries.length || 1} 个国家 · ${totalRegions} 个省级/同级地区（4 直辖市与港澳台同级）`;
    }

    cHost.innerHTML = `<button type="button" class="atlas-country-tab ${!state.country ? 'active' : ''}" data-atlas-country="">全部国家 <span class="mono-num">${totalAll}</span></button>` +
      latestCountries.map(c =>
        `<button type="button" class="atlas-country-tab ${state.country === c.code || state.country === c.name ? 'active' : ''}" data-atlas-country="${util.esc(c.code)}">${util.esc(c.name)} <span class="mono-num">${c.count}</span></button>`
      ).join('');

    const countByRegion = new Map(latestRegions.map(r => [r.region, r.count]));
    const showCnZones = !state.country || state.country === 'CN' || state.country === '中国';
    let zonesHtml = '';

    if (showCnZones) {
      zonesHtml += CHINA_MACRO_ZONES.map((zone, idx) => {
        const pills = zone.regions.map(reg => {
          const cnt = countByRegion.get(reg) || 0;
          const active = state.region === reg;
          return `<button type="button" class="atlas-region-pill ${active ? 'active' : ''} ${cnt === 0 ? 'is-empty' : ''}" data-atlas-region="${util.esc(reg)}" ${cnt === 0 ? 'disabled' : ''}>
            <span>${util.esc(reg)}</span><small class="mono-num">${cnt}</small>
          </button>`;
        }).join('');
        return `<div class="atlas-zone ${idx === 0 ? 'atlas-zone-featured' : ''}">
          <div class="atlas-zone-head"><strong>${util.esc(zone.label)}</strong><span>${zone.en}</span></div>
          <div class="atlas-zone-grid">${pills}</div>
        </div>`;
      }).join('');
    }

    // Any international / non-standard regions dynamically rendered too, grouped by country!
    const knownCn = new Set(CHINA_MACRO_ZONES.flatMap(z => z.regions));
    const extras = latestRegions.filter(r => !showCnZones || !knownCn.has(r.region));
    if (extras.length) {
      const byCountry = new Map<string, RegionFacet[]>();
      for (const r of extras) {
        const ck = r.country || r.countryCode;
        if (!byCountry.has(ck)) byCountry.set(ck, []);
        byCountry.get(ck)!.push(r);
      }
      for (const [cName, list] of byCountry.entries()) {
        zonesHtml += `<div class="atlas-zone ${!showCnZones ? 'atlas-zone-featured' : ''}">
          <div class="atlas-zone-head"><strong>${util.esc(cName)}</strong><span>${util.esc(list[0].countryCode)} · INTERNATIONAL</span></div>
          <div class="atlas-zone-grid">${list.map(r =>
            `<button type="button" class="atlas-region-pill ${state.region === r.region ? 'active' : ''}" data-atlas-region="${util.esc(r.region)}" data-atlas-rcountry="${util.esc(r.countryCode)}"><span>${util.esc(r.region)}</span><small class="mono-num">${r.count}</small></button>`
          ).join('')}</div>
        </div>`;
      }
    }
    zHost.innerHTML = zonesHtml;

    // Secondary City / Sub-district bar when a region is active and has >= 2 cities
    if (cityBar) {
      const subCities = state.region ? latestCities.filter(c => !c.region || c.region === state.region) : [];
      if (state.region && subCities.length > 1) {
        cityBar.hidden = false;
        cityBar.innerHTML = `<span class="atlas-city-label">${util.esc(state.region)} · 下辖城市/片区：</span>
          <button type="button" class="chip ${!state.city ? 'active' : ''}" data-atlas-city="">全部${util.esc(state.region)}</button>` +
          subCities.map(c => `<button type="button" class="chip ${state.city === c.city ? 'active' : ''}" data-atlas-city="${util.esc(c.city)}">${util.esc(c.city)} <small class="mono-num" style="opacity:.75">${c.count}</small></button>`).join('');
      } else {
        cityBar.hidden = true;
        cityBar.innerHTML = '';
      }
    }

    // Bind events inside popover
    util.$$<HTMLElement>('[data-atlas-country]', cHost).forEach(btn => btn.addEventListener('click', () => {
      state.country = btn.dataset.atlasCountry || '';
      state.region = '';
      state.city = '';
      state.nearbyMode = null;
      state.viewBounds = null;
      void runQuery();
    }));
    util.$$<HTMLElement>('[data-atlas-region]', zHost).forEach(btn => btn.addEventListener('click', () => {
      const reg = btn.dataset.atlasRegion || '';
      const rc = btn.dataset.atlasRcountry || '';
      state.region = state.region === reg ? '' : reg;
      if (state.region && rc) state.country = rc;
      else if (state.region && !rc && (!state.country || state.country === 'CN')) state.country = 'CN';
      state.city = '';
      state.nearbyMode = null;
      state.viewBounds = null;
      if (state.region) toggleAtlas(false);
      void runQuery();
    }));
    if (cityBar) {
      util.$$<HTMLElement>('[data-atlas-city]', cityBar).forEach(btn => btn.addEventListener('click', () => {
        state.city = btn.dataset.atlasCity || '';
        state.nearbyMode = null;
        state.viewBounds = null;
        toggleAtlas(false);
        void runQuery();
      }));
    }
  };

  /** 自适应快捷国家 / 地区 / 城市三级胶囊条 */
  const renderQuickStrip = () => {
    const host = util.$('#cityChipsHost');
    if (!host) return;
    const countByRegion = new Map(latestRegions.map(r => [r.region, r.count]));

    // Level 3: inside an Admin Region -> show secondary cities/sub-districts
    if (state.region) {
      const subCities = latestCities.filter(c => !c.region || c.region === state.region);
      const backLabel = state.country && state.country !== 'CN'
        ? `← ${latestCountries.find(c => c.code === state.country)?.name || state.country}`
        : '← 中国';
      host.innerHTML = `<button class="chip chip-back" type="button" data-quick-back="1">${util.esc(backLabel)}</button>` +
        `<button class="chip ${!state.city ? 'active' : ''}" type="button" data-quick-city="">全部${util.esc(state.region)} <small class="mono-num" style="opacity:.78">${countByRegion.get(state.region) ?? currentTotal}</small></button>` +
        subCities.map(c => `<button class="chip ${state.city === c.city ? 'active' : ''}" type="button" data-quick-city="${util.esc(c.city)}">${util.esc(c.city)} <small class="mono-num" style="opacity:.72">${c.count}</small></button>`).join('');

      util.$('[data-quick-back]', host)?.addEventListener('click', () => {
        state.region = '';
        state.city = '';
        state.nearbyMode = null;
        state.viewBounds = null;
        void runQuery();
      });
      util.$$<HTMLElement>('[data-quick-city]', host).forEach(btn => btn.addEventListener('click', () => {
        state.city = btn.dataset.quickCity || '';
        state.nearbyMode = null;
        state.viewBounds = null;
        void runQuery();
      }));
      return;
    }

    // Level 2: inside a Country -> show its regions
    if (state.country) {
      const isCn = state.country === 'CN' || state.country === '中国';
      const pills = isCn
        ? QUICK_REGION_BAR.filter(r => (countByRegion.get(r) || 0) > 0)
        : latestRegions.filter(r => r.countryCode === state.country || r.country === state.country).map(r => r.region);
      host.innerHTML = `<button class="chip chip-back" type="button" data-quick-global="1">← 全球</button>` +
        `<button class="chip active" type="button" data-quick-region="">全部${util.esc(isCn ? '中国' : (latestCountries.find(c => c.code === state.country)?.name || state.country))}</button>` +
        pills.map(reg => `<button class="chip" type="button" data-quick-region="${util.esc(reg)}">${util.esc(reg)}<small class="chip-cnt mono-num">${countByRegion.get(reg) || 0}</small></button>`).join('');

      util.$('[data-quick-global]', host)?.addEventListener('click', () => {
        state.country = '';
        state.region = '';
        state.city = '';
        state.nearbyMode = null;
        state.viewBounds = null;
        void runQuery();
      });
      util.$$<HTMLElement>('[data-quick-region]', host).forEach(btn => btn.addEventListener('click', () => {
        state.region = btn.dataset.quickRegion || '';
        state.city = '';
        state.nearbyMode = null;
        state.viewBounds = null;
        void runQuery();
      }));
      return;
    }

    // Level 1: Global overview -> show Countries directly (when > 1 country available!)
    if (latestCountries.length > 1) {
      host.innerHTML = `<button class="chip active" type="button" data-quick-country="">全部</button>` +
        latestCountries.map(c =>
          `<button class="chip" type="button" data-quick-country="${util.esc(c.code)}">${util.esc(c.name)}<small class="chip-cnt mono-num">${c.count}</small></button>`
        ).join('');
      util.$$<HTMLElement>('[data-quick-country]', host).forEach(btn => btn.addEventListener('click', () => {
        state.country = btn.dataset.quickCountry || '';
        state.region = '';
        state.city = '';
        state.nearbyMode = null;
        state.viewBounds = null;
        void runQuery();
      }));
      return;
    }

    const available = QUICK_REGION_BAR.filter(r => (countByRegion.get(r) || 0) > 0);
    const pills = available.length ? available : latestRegions.slice(0, 10).map(r => r.region);
    host.innerHTML = `<button class="chip active" type="button" data-quick-region="">全部</button>` +
      pills.map(reg => `<button class="chip" type="button" data-quick-region="${util.esc(reg)}">${util.esc(reg)}<small class="chip-cnt mono-num">${countByRegion.get(reg) || 0}</small></button>`).join('');
    util.$$<HTMLElement>('[data-quick-region]', host).forEach(btn => btn.addEventListener('click', () => {
      state.region = btn.dataset.quickRegion || '';
      state.city = '';
      state.nearbyMode = null;
      state.viewBounds = null;
      void runQuery();
    }));
  };

  const syncToolbarUI = () => {
    const clearBtn = util.$<HTMLElement>('#qClear');
    if (clearBtn) clearBtn.hidden = !state.q.trim();

    const atlasLabel = util.$('#regionAtlasLabel');
    const countryName = latestCountries.find(c => c.code === state.country || c.name === state.country)?.name || (state.country === 'CN' ? '中国' : state.country);
    if (atlasLabel) {
      if (state.region && state.city) atlasLabel.textContent = `${countryName || '中国'} · ${state.region} · ${state.city}`;
      else if (state.region) atlasLabel.textContent = `${countryName || '中国'} · ${state.region}`;
      else if (countryName) atlasLabel.textContent = `${countryName} · 全部地区`;
      else atlasLabel.textContent = latestRegions.length ? `国家 / 地区 (${latestRegions.length})` : '国家 / 地区';
    }
    atlasBtn.classList.toggle('has-active', Boolean(state.country || state.region || state.city));

    util.$('#quickReal')?.classList.toggle('active', state.source === 'real');
    util.$('#quickNearby')?.classList.toggle('active', Boolean(state.nearbyMode));
    util.$('#quickFavorites')?.classList.toggle('active', state.favoritesOnly);
    const fc = activeFilterCount();
    util.$('#btnFilterPopover')?.classList.toggle('has-active', fc > 0);
    const badge = util.$<HTMLElement>('#filterCountBadge');
    if (badge) { badge.hidden = fc === 0; badge.textContent = String(fc); }
    const sortSel = util.$<HTMLSelectElement>('#sortSelect');
    if (sortSel) sortSel.value = state.sort;
    const layerBtn = util.$('#layerBtn');
    if (layerBtn) {
      layerBtn.classList.toggle('active', state.colorMode === 'source');
      layerBtn.innerHTML = `${icon('layers', 15)}<span>${state.colorMode === 'source' ? '按来源着色' : '按难度着色'}</span>`;
    }
    util.$$<HTMLElement>('#diffSeg button').forEach(b => b.classList.toggle('active', b.dataset.d === state.difficulty));
    util.$$<HTMLElement>('#sourceSeg button').forEach(b => b.classList.toggle('active', (b.dataset.src || '') === state.source));
    util.$$<HTMLInputElement>('[data-surface]').forEach(c => { c.checked = state.surfaces.includes(c.dataset.surface || ''); });
    rangeFilters.forEach(({ key, max, step, format }) => {
      const el = util.$<HTMLInputElement>('#range-' + key);
      const out = util.$('#range-' + key + '-value');
      if (!el || !out) return;
      el.value = String(state[key] ?? (max + step));
      out.textContent = state[key] === null ? '不限' : format(state[key]!);
    });
  };

  const runQuery = async (opts?: { append?: boolean; preserveCamera?: boolean }) => {
    const seq = ++querySeq;
    const append = Boolean(opts?.append);
    syncToolbarUI();

    if (state.nearbyMode) {
      let radius = state.nearbyMode.radiusKm;
      let items = await routeRepo.nearby(state.nearbyMode.lng, state.nearbyMode.lat, radius, 20);
      if (destroyed || seq !== querySeq) return;
      if (!items.length && radius < 400) {
        radius = 400;
        items = await routeRepo.nearby(state.nearbyMode.lng, state.nearbyMode.lat, radius, 20);
        if (destroyed || seq !== querySeq) return;
        if (items.length && state.nearbyMode) state.nearbyMode.radiusKm = radius;
      }
      // If user's GPS/proxy has zero trails within 400km, gracefully fall back to active map center / GBA
      if (!items.length && state.nearbyMode && state.nearbyMode.label === '我的位置') {
        const b = map?.getViewBoundsWgs();
        const fbLng = b && (b[2] - b[0]) < 8 ? (b[0] + b[2]) / 2 : 114.1975;
        const fbLat = b && (b[3] - b[1]) < 8 ? (b[1] + b[3]) / 2 : 22.2577;
        state.nearbyMode = { lng: fbLng, lat: fbLat, label: '热门步道区', radiusKm: 30 };
        items = await routeRepo.nearby(fbLng, fbLat, 30, 20);
        if (destroyed || seq !== querySeq) return;
        toast('当前定位 400 km 内暂无已收录路线，已为您切换至热门步道区');
      }
      currentList = items;
      currentTotal = items.length;
      hasMore = false;
      activeEngine = routeRepo.activeEngine === 'postgis' ? 'postgis' : 'static';
    } else {
      const res = await routeRepo.queryRoutes({
        q: state.q,
        country: state.country,
        region: state.region,
        city: state.city,
        difficulty: state.difficulty,
        source: state.source,
        maxDistance: state.distance,
        maxGain: state.gain,
        maxDuration: state.duration,
        surfaces: state.surfaces,
        favoritesOnly: state.favoritesOnly,
        bbox: state.viewBounds,
        sort: state.sort,
        offset: append ? currentList.length : 0,
        limit: PAGE_LIMIT,
      });
      if (destroyed || seq !== querySeq) return;
      activeEngine = res.engine;
      currentList = append ? currentList.concat(res.items) : res.items;
      currentTotal = res.total;
      hasMore = res.hasMore;
      if (res.facets.countries.length) latestCountries = res.facets.countries;
      if (res.facets.regions.length) latestRegions = res.facets.regions;
      latestCities = res.facets.cities;
      const realTotal = (res.facets.sources.afcd || 0) + (res.facets.sources.osm || 0);
      const realBtn = util.$('#quickReal');
      if (realBtn && realTotal) realBtn.textContent = `真实轨迹 ${realTotal}`;
    }

    if (state.selectedId && !currentList.some(r => r.id === state.selectedId)) state.selectedId = null;

    syncToolbarUI();
    renderQuickStrip();
    if (!atlasPopover.hidden) renderAtlasPopover();

    const engineTag = activeEngine === 'postgis'
      ? '<span class="engine-pill postgis" title="当前由 PostgreSQL/PostGIS 空间引擎实时检索">PostGIS</span>'
      : '<span class="engine-pill static" title="离线静态目录回退模式">静态目录</span>';
    const summary = util.$('#listSummary');
    if (summary) summary.innerHTML = `找到 <b class="mono-num">${currentTotal}</b> 条路线 ${engineTag}`;
    const mobList = util.$('#mobListBtn');
    if (mobList) mobList.innerHTML = `${icon('list', 15)} 列表 (${currentTotal})`;
    const footBtn = util.$('#filterApply');
    if (footBtn) footBtn.textContent = `查看 ${currentTotal} 条路线`;

    updateMapPill();
    paintList();
    renderMap(Boolean(opts?.preserveCamera || append));
  };

  const resetAll = () => {
    Object.assign(state, defaultState());
    const qInput = util.$<HTMLInputElement>('#qInput');
    if (qInput) qInput.value = '';
    const viewBtn = util.$<HTMLElement>('#btnSearchInView');
    if (viewBtn) viewBtn.hidden = true;
    toggleAtlas(false);
    void runQuery();
    toast('已重置全部筛选条件');
  };

  map = mapEngine.create(util.$('#searchMap')!, {
    center: [108.5, 33.5],
    zoom: 5,
    onTrackClick: id => selectRoute(id),
    onViewChange: bbox => {
      pendingViewBounds = bbox;
      if (!state.selectedId && !state.nearbyMode) {
        const viewBtn = util.$<HTMLElement>('#btnSearchInView');
        if (viewBtn) viewBtn.hidden = false;
      }
    },
  });

  // 搜索框（防抖）
  const qInput = util.$<HTMLInputElement>('#qInput')!;
  const debouncedSearch = util.debounce(() => { void runQuery(); }, 180);
  qInput.addEventListener('input', () => {
    state.q = qInput.value;
    state.nearbyMode = null;
    syncToolbarUI();
    debouncedSearch();
  });
  util.$('#qClear')?.addEventListener('click', () => {
    state.q = '';
    qInput.value = '';
    qInput.focus();
    void runQuery();
  });

  // 地区图谱弹出层控制
  atlasBtn.addEventListener('click', e => { e.stopPropagation(); toggleAtlas(); });
  util.$('#closeAtlasPopover')?.addEventListener('click', () => toggleAtlas(false));
  util.$('#atlasResetAll')?.addEventListener('click', () => {
    state.country = '';
    state.region = '';
    state.city = '';
    state.nearbyMode = null;
    state.viewBounds = null;
    toggleAtlas(false);
    void runQuery();
  });

  util.$('#quickReal')?.addEventListener('click', () => {
    state.source = state.source === 'real' ? '' : 'real';
    state.nearbyMode = null;
    void runQuery();
  });
  util.$('#quickFavorites')?.addEventListener('click', () => {
    state.favoritesOnly = !state.favoritesOnly;
    void runQuery();
  });
  util.$('#quickNearby')?.addEventListener('click', () => {
    if (state.nearbyMode) {
      state.nearbyMode = null;
      void runQuery();
      return;
    }
    const usePoint = (lng: number, lat: number, label: string, radiusKm = 30) => {
      state.nearbyMode = { lng, lat, label, radiusKm };
      state.viewBounds = null;
      state.region = '';
      state.city = '';
      toast(`正在检索「${label}」附近的路线…`);
      void runQuery();
    };
    const fallbackToMapCenter = () => {
      const b = map?.getViewBoundsWgs();
      if (b && (b[2] - b[0]) < 4 && (b[3] - b[1]) < 4) {
        usePoint((b[0] + b[2]) / 2, (b[1] + b[3]) / 2, '当前地图中心', 30);
      } else {
        usePoint(114.1975, 22.2577, '大湾区 / 香港岛中心', 30);
      }
    };
    if ('geolocation' in navigator) {
      navigator.geolocation.getCurrentPosition(
        pos => usePoint(pos.coords.longitude, pos.coords.latitude, '我的位置', 30),
        () => fallbackToMapCenter(),
        { timeout: 3500, maximumAge: 60000 }
      );
    } else {
      fallbackToMapCenter();
    }
  });

  const popover = util.$<HTMLElement>('#filterPopover')!;
  const popBtn = util.$<HTMLElement>('#btnFilterPopover')!;
  const togglePopover = (open?: boolean) => {
    const show = open == null ? popover.hidden : open;
    popover.hidden = !show;
    popBtn.setAttribute('aria-expanded', show ? 'true' : 'false');
    if (show) {
      atlasPopover.hidden = true;
      atlasBtn.setAttribute('aria-expanded', 'false');
    }
  };
  popBtn.addEventListener('click', e => { e.stopPropagation(); togglePopover(); });
  util.$('#closeFilterPopover')?.addEventListener('click', () => togglePopover(false));
  util.$('#filterApply')?.addEventListener('click', () => togglePopover(false));
  const onOutsideClick = (e: MouseEvent) => {
    const target = e.target as Node;
    if (!popover.hidden && !popover.contains(target) && !popBtn.contains(target)) togglePopover(false);
    if (!atlasPopover.hidden && !atlasPopover.contains(target) && !atlasBtn.contains(target)) toggleAtlas(false);
  };
  const onEsc = (e: KeyboardEvent) => {
    if (e.key === 'Escape') {
      if (!popover.hidden) togglePopover(false);
      if (!atlasPopover.hidden) toggleAtlas(false);
    }
  };
  document.addEventListener('click', onOutsideClick);
  document.addEventListener('keydown', onEsc);

  const debouncedQuery = util.debounce(() => { void runQuery(); }, 140);
  rangeFilters.forEach(({ key, format }) => {
    const el = util.$<HTMLInputElement>('#range-' + key)!;
    const out = util.$('#range-' + key + '-value')!;
    el.addEventListener('input', () => {
      state[key] = el.value === el.max ? null : Number(el.value);
      out.textContent = state[key] === null ? '不限' : format(state[key]!);
      el.setAttribute('aria-valuetext', out.textContent);
      debouncedQuery();
    });
  });

  util.$$<HTMLElement>('#diffSeg button').forEach(b => b.addEventListener('click', () => {
    state.difficulty = (b.dataset.d as DifficultyLevel | 'all') || 'all';
    void runQuery();
  }));
  util.$$<HTMLElement>('#sourceSeg button').forEach(b => b.addEventListener('click', () => {
    state.source = (b.dataset.src as SearchState['source']) || '';
    state.nearbyMode = null;
    void runQuery();
  }));
  util.$$<HTMLInputElement>('[data-surface]').forEach(c => c.addEventListener('change', () => {
    const t = c.dataset.surface || '';
    if (c.checked) { if (!state.surfaces.includes(t)) state.surfaces.push(t); }
    else state.surfaces = state.surfaces.filter(x => x !== t);
    void runQuery();
  }));
  util.$('#filterReset')?.addEventListener('click', resetAll);
  util.$<HTMLSelectElement>('#sortSelect')?.addEventListener('change', e => {
    state.sort = (e.currentTarget as HTMLSelectElement).value as SearchState['sort'];
    void runQuery();
  });

  util.$('#locBtn')?.addEventListener('click', () => {
    state.selectedId = null;
    state.viewBounds = null;
    state.nearbyMode = null;
    const viewBtn = util.$<HTMLElement>('#btnSearchInView');
    if (viewBtn) viewBtn.hidden = true;
    void runQuery();
    toast('已回到全部结果视野');
  });
  util.$('#layerBtn')?.addEventListener('click', () => {
    state.colorMode = state.colorMode === 'difficulty' ? 'source' : 'difficulty';
    syncToolbarUI();
    paintList();
    renderMap(true);
    toast(state.colorMode === 'source' ? '已切换：按路线来源着色（蓝=OSM实测 / 绿=香港官方 / 橙=模拟）' : '已切换：按难度着色（绿=轻松 / 蓝=适中 / 红=困难）');
  });
  util.$('#btnSearchInView')?.addEventListener('click', () => {
    if (!pendingViewBounds) return;
    state.viewBounds = pendingViewBounds;
    state.nearbyMode = null;
    const viewBtn = util.$<HTMLElement>('#btnSearchInView');
    if (viewBtn) viewBtn.hidden = true;
    void runQuery({ preserveCamera: true });
    toast('已按当前地图视野筛选路线');
  });

  util.$('#mobListBtn')?.addEventListener('click', () => setMobileView('list'));
  util.$('#mobMapBtn')?.addEventListener('click', () => setMobileView('map'));

  void runQuery();

  return () => {
    destroyed = true;
    document.removeEventListener('click', onOutsideClick);
    document.removeEventListener('keydown', onEsc);
    if (map) { map.destroy(); map = null; }
  };
}
