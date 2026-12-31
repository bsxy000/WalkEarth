/* ============================================================
   page-search.js — 路线发现页
   顶置单行筛选栏 + 40/60 无遮挡双分屏 + 独立 Hover 高亮层 + 实景卡面
   ============================================================ */
(function (global) {
  'use strict';
  const WE = global.WE, util = WE.util, geo = WE.geo, data = WE.data;

  const defaultState = () => ({
    q: '', distance: null, gain: null, duration: null,
    difficulty: 'all', hasTrack: false, officialOnly: false, favoritesOnly: false,
    city: '', surfaces: [], sort: 'recommend',
    colorMode: 'difficulty', // 'difficulty' | 'source'
    viewBounds: null,
    selectedId: null,
    mobileView: 'list'
  });
  const state = defaultState();

  const rangeFilters = [
    { key: 'distance', label: '距离上限', min: 2, max: 30, step: 1, format: v => v + ' km' },
    { key: 'gain', label: '累计爬升上限', min: 100, max: 2000, step: 50, format: v => v + ' m' },
    { key: 'duration', label: '预计耗时上限', min: 1, max: 12, step: 0.5, format: v => util.fmtH(v) }
  ];
  const diffLabel = { easy: '轻松', moderate: '适中', hard: '困难', unknown: '未评级' };
  const diffColor = { easy: '#278468', moderate: '#2f6fd6', hard: '#cf463d', unknown: '#66756e' };
  const sourceColor = { afcd: '#1a6953', demo: '#d96b27', custom: '#2f6fd6' };

  const PAGE_CHUNK = 36;
  let map = null, listEl = null, countEl = null, rootEl = null;
  let sceneryCatalog = null;
  let renderedCount = PAGE_CHUNK;
  let currentList = [];

  function trackColor(r) {
    if (state.colorMode === 'source') {
      return r.source === 'afcd' ? sourceColor.afcd : r.source === 'demo' ? sourceColor.demo : sourceColor.custom;
    }
    return diffColor[r.difficulty] || diffColor.unknown;
  }

  function directPhotoFor(route) {
    if (!sceneryCatalog || !sceneryCatalog.length || !WE.scenery) return null;
    // 仅展示与该路线直接关联或关键词命中的实景图，避免区域默认图在列表里大面积重复
    const picks = WE.scenery.select(sceneryCatalog, route, { limit: 1 });
    if (!picks.length || picks[0].locationMatch === 'region') return null;
    return picks[0];
  }

  function rangeMaxOf(key, fallbackMax, step) {
    const largest = data.routes.reduce((limit, r) => Number.isFinite(r[key]) ? Math.max(limit, r[key]) : limit, fallbackMax);
    return Math.ceil(largest / step) * step + step;
  }

  function rangeFilterHTML({ key, label, min, max, step, format }) {
    const unlimited = rangeMaxOf(key, max, step);
    const value = state[key];
    const display = value === null ? '不限' : format(value);
    return `<div class="filter-group">
      <div class="filter-group-title"><label for="range-${key}">${label}</label><span class="val mono-num" id="range-${key}-value">${display}</span></div>
      <div class="range-row"><input type="range" id="range-${key}" min="${min}" max="${unlimited}" step="${step}" value="${value ?? unlimited}" aria-valuetext="${display}"/></div>
    </div>`;
  }

  function popularCities(limit = 10) {
    const scores = new Map();
    data.routes.forEach(route => {
      const city = String(route.city || '').trim();
      if (!city) return;
      const score = scores.get(city) || { city, routes: 0, popularity: 0 };
      score.routes += 1;
      score.popularity += (Number(route.heat) || 0) + (Number(route.reviews) || 0) + (route.featured ? 100 : 0);
      scores.set(city, score);
    });
    return Array.from(scores.values())
      .sort((a, b) => b.routes - a.routes || b.popularity - a.popularity || a.city.localeCompare(b.city, 'zh-CN'))
      .slice(0, limit)
      .map(item => item.city);
  }

  function activeFilterCount() {
    let n = 0;
    if (state.distance != null) n++;
    if (state.gain != null) n++;
    if (state.duration != null) n++;
    if (state.difficulty !== 'all') n++;
    if (state.surfaces.length) n += state.surfaces.length;
    if (state.hasTrack) n++;
    return n;
  }

  function filtered() {
    let list = data.filter(state);
    if (state.surfaces.length) {
      list = list.filter(r => state.surfaces.every(s => r.surfaceTypes.indexOf(s) >= 0));
    }
    if (state.officialOnly) list = list.filter(r => r.source === 'afcd');
    if (state.favoritesOnly) {
      const ids = new Set(WE.storage.favoriteIds());
      list = list.filter(r => ids.has(r.id));
    }
    if (state.viewBounds) {
      list = list.filter(r => geo.bboxIntersects(r.bbox || geo.boundsOf(data.displaySegments(r)), state.viewBounds));
    }
    if (state.sort === 'official') {
      list = list.slice().sort((a, b) => (b.source === 'afcd') - (a.source === 'afcd') || a.distance - b.distance);
    } else if (state.sort === 'distance') {
      list = list.slice().sort((a, b) => a.distance - b.distance);
    } else if (state.sort === 'rating') {
      list = list.slice().sort((a, b) => (b.rating ?? -Infinity) - (a.rating ?? -Infinity));
    } else if (state.sort === 'gain') {
      list = list.slice().sort((a, b) => (b.gain ?? -Infinity) - (a.gain ?? -Infinity));
    } else if (state.sort === 'hot') {
      list = list.slice().sort((a, b) => (b.heat || b.reviews || 0) - (a.heat || a.reviews || 0));
    } else {
      list = list.slice().sort((a, b) => data.recommendScore(b) - data.recommendScore(a) || a.name.localeCompare(b.name, 'zh-CN'));
    }
    return list;
  }

  function renderMapLegend() {
    const el = util.$('#mapLegendMini');
    if (!el) return;
    if (state.colorMode === 'source') {
      el.innerHTML = `<span><i style="background:${sourceColor.afcd}"></i>官方步道</span>
        <span><i style="background:${sourceColor.demo}"></i>模拟演示</span>`;
    } else {
      el.innerHTML = `<span><i style="background:${diffColor.easy}"></i>轻松</span>
        <span><i style="background:${diffColor.moderate}"></i>适中</span>
        <span><i style="background:${diffColor.hard}"></i>困难</span>`;
    }
  }

  function renderMap(list, opts) {
    if (!map) return;
    const preserveCamera = !!(opts && opts.preserveCamera);
    const show = list.slice(0, 14);
    const activeRoute = state.selectedId ? list.find(r => r.id === state.selectedId) : null;
    if (activeRoute && !show.includes(activeRoute)) show.push(activeRoute);

    if (activeRoute && !data.hasFullTrack(activeRoute)) {
      data.ensureTrack(activeRoute).then(loaded => {
        if (state.selectedId === loaded.id && data.hasFullTrack(loaded)) {
          renderMap(currentList, { preserveCamera: false });
        }
      }).catch(() => {});
    }

    const tracks = show.map(r => {
      const active = state.selectedId === r.id;
      const segs = active && data.hasFullTrack(r) ? (r.segments || [r.points]) : data.displaySegments(r);
      return {
        id: r.id,
        label: active || show.indexOf(r) < 9 ? (r.city === '中国香港' && !active ? '' : r.city) : '',
        segments: segs,
        color: active ? '#0c3127' : trackColor(r),
        width: active ? 9 : (state.selectedId ? 4 : 5),
        borderWidth: active ? 2 : 1,
        opacity: active ? 1 : (state.selectedId ? 0.3 : 0.92),
        showEndpoints: active || (!state.selectedId && show.indexOf(r) < 9)
      };
    });
    map.setTracks(tracks);

    if (!preserveCamera) {
      if (activeRoute) {
        map.focus(data.hasFullTrack(activeRoute) ? (activeRoute.segments || activeRoute.points) : data.displaySegments(activeRoute));
      } else if (show.length) {
        map.focusAll();
      }
    }
    renderMapLegend();
  }

  function sectionOf(r) {
    if (r.featured || r.source === 'demo') return 'featured';
    if (r.source === 'afcd') return 'official';
    return 'other';
  }

  function thumbHTML(r) {
    const segs = data.displaySegments(r);
    const photo = directPhotoFor(r);
    if (photo && photo.variants && photo.variants.length) {
      const small = photo.variants[0];
      const src = util.safeUrl(small.url);
      if (src) {
        return `<img src="${util.esc(src)}" alt="${util.esc(r.name)}" loading="lazy" decoding="async" />
          <span class="thumb-sil" title="路线轮廓">${WE.art.trackSilhouette(segs, 30, 30, '#ffffff')}</span>
          ${r.featured ? '<span class="thumb-badge">精选</span>' : ''}`;
      }
    }
    return `${WE.art.trackThumb(segs, 192, 192, trackColor(r), '#efede6')}${r.featured ? '<span class="thumb-badge">精选</span>' : ''}`;
  }

  function itemHTML(r, favSet) {
    const selected = state.selectedId === r.id;
    const isFav = favSet.has(r.id);
    const sourceBadge = r.source === 'afcd'
      ? '<span class="route-source-tag official">渔护署官方</span>'
      : r.source === 'demo'
        ? '<span class="route-source-tag demo">模拟轨迹</span>'
        : '<span class="route-source-tag custom">导入轨迹</span>';
    const ratingPart = r.rating != null
      ? `<span class="route-rating-inline">${WE.icon('star', 11)} ${r.rating}<span class="muted" style="font-weight:500">(${r.reviews})</span></span>`
      : '';
    const diffBadgeClass = r.difficulty === 'easy' ? 'badge-green' : r.difficulty === 'hard' ? 'badge-red' : r.difficulty === 'moderate' ? 'badge-blue' : 'badge-outline';
    const diffText = r.grade && r.grade !== '未提供' ? r.grade : diffLabel[r.difficulty];

    return `<article class="route-item ${selected ? 'selected' : ''}" data-id="${util.esc(r.id)}" tabindex="0" role="button" aria-pressed="${selected}">
      <div class="route-thumb">${thumbHTML(r)}</div>
      <div class="route-info">
        <div class="route-head-row">
          <h3 class="route-title">${util.esc(r.name)}</h3>
          <button class="route-fav-btn ${isFav ? 'active' : ''}" type="button" data-fav="${util.esc(r.id)}" aria-label="${isFav ? '取消收藏' : '收藏路线'}" aria-pressed="${isFav}">
            ${WE.icon(isFav ? 'heartFill' : 'heart', 15)}
          </button>
        </div>
        <div class="route-loc">${WE.icon('pin', 12)} <span>${util.esc(r.location)}</span></div>
        <div class="route-meta-line">
          ${sourceBadge}
          ${ratingPart}
          ${r.heat > 0 ? `<span class="tiny muted">热度 ${Number(r.heat).toLocaleString('zh-CN')}</span>` : ''}
        </div>
        <div class="route-stats mono-num">
          <span class="route-stat"><b>${r.distance}</b> km</span>
          ${r.gain != null ? `<span class="route-stat">↑ <b>${r.gain}</b> m</span>` : ''}
          ${r.duration != null ? `<span class="route-stat">${util.fmtH(r.duration)}</span>` : ''}
          <span class="badge ${diffBadgeClass}">${util.esc(diffText)}</span>
        </div>
        <div class="route-actions">
          <span class="route-located">${WE.icon('crosshair', 11)} 地图已定位</span>
          <span class="route-hint-idle">点击定位路线</span>
          <button class="route-detail-btn" type="button" data-detail="${util.esc(r.id)}">查看详情 ${WE.icon('chevron', 12)}</button>
        </div>
      </div>
    </article>`;
  }

  function renderListHTML(list, limit) {
    const favSet = new Set(WE.storage.favoriteIds());
    const visible = list.slice(0, limit);
    let html = '';
    if (state.sort === 'recommend') {
      const titles = {
        featured: ['精选与演示路线（非实测）', list.filter(r => sectionOf(r) === 'featured').length],
        official: ['香港渔护署公开步道（实测 2D）', list.filter(r => sectionOf(r) === 'official').length],
        other: ['其他路线', list.filter(r => sectionOf(r) === 'other').length]
      };
      const groups = { featured: [], official: [], other: [] };
      visible.forEach(r => groups[sectionOf(r)].push(r));
      html = ['featured', 'official', 'other']
        .filter(key => groups[key].length)
        .map(key => `<div class="list-section-title"><span>${titles[key][0]}</span><span class="mono-num">${titles[key][1]}</span></div>` +
          groups[key].map(r => itemHTML(r, favSet)).join(''))
        .join('');
    } else {
      html = visible.map(r => itemHTML(r, favSet)).join('');
    }
    if (list.length > visible.length) {
      html += `<div style="padding:10px 0 6px;text-align:center">
        <button class="btn btn-ghost btn-sm" type="button" id="btnLoadMore">加载更多路线（剩余 ${list.length - visible.length} 条）</button>
      </div>`;
    }
    return html;
  }

  function syncToolbarUI() {
    const query = state.q.trim();
    const clearBtn = util.$('#qClear');
    if (clearBtn) clearBtn.hidden = !query;

    util.$$('.city-chip').forEach(btn => {
      const city = btn.dataset.city;
      const active = city ? query === city : !query;
      btn.classList.toggle('active', active);
      btn.setAttribute('aria-pressed', active ? 'true' : 'false');
    });

    const offBtn = util.$('#quickOfficial');
    if (offBtn) {
      offBtn.classList.toggle('active', state.officialOnly);
      offBtn.setAttribute('aria-pressed', state.officialOnly ? 'true' : 'false');
    }
    const favBtn = util.$('#quickFavorites');
    if (favBtn) {
      favBtn.classList.toggle('active', state.favoritesOnly);
      favBtn.setAttribute('aria-pressed', state.favoritesOnly ? 'true' : 'false');
    }

    const filterCount = activeFilterCount();
    const filterBtn = util.$('#btnFilterPopover');
    if (filterBtn) {
      filterBtn.classList.toggle('has-active', filterCount > 0);
      const badge = util.$('#filterCountBadge');
      if (badge) {
        badge.hidden = filterCount === 0;
        badge.textContent = String(filterCount);
      }
    }

    const sortSel = util.$('#sortSelect');
    if (sortSel) sortSel.value = state.sort;

    const layerBtn = util.$('#layerBtn');
    if (layerBtn) {
      layerBtn.classList.toggle('active', state.colorMode === 'source');
      layerBtn.innerHTML = `${WE.icon('layers', 15)}<span>${state.colorMode === 'source' ? '按来源着色' : '按难度着色'}</span>`;
    }
  }

  function syncPopoverControls() {
    rangeFilters.forEach(({ key, max, step, format }) => {
      const el = util.$('#range-' + key);
      const out = util.$('#range-' + key + '-value');
      if (!el || !out) return;
      const unlimited = rangeMaxOf(key, max, step);
      el.value = state[key] ?? unlimited;
      out.textContent = state[key] === null ? '不限' : format(state[key]);
      el.setAttribute('aria-valuetext', out.textContent);
    });
    util.$$('#diffSeg button').forEach(b => b.classList.toggle('active', b.dataset.d === state.difficulty));
    util.$$('[data-surface]').forEach(c => { c.checked = state.surfaces.includes(c.dataset.surface); });
    const ht = util.$('#hasTrack');
    if (ht) ht.checked = state.hasTrack;
  }

  function updateMapPill(list) {
    if (!countEl) return;
    if (state.selectedId) {
      const sel = list.find(r => r.id === state.selectedId);
      countEl.innerHTML = `已聚焦 <span class="count">${util.esc(sel ? sel.name : '1 条路线')}</span> <button class="map-pill-clear" type="button" id="pillClearFocus">查看全部</button>`;
      const clr = util.$('#pillClearFocus');
      if (clr) clr.addEventListener('click', clearSelection);
    } else if (state.viewBounds) {
      countEl.innerHTML = `当前视野 <span class="count mono-num">${list.length}</span> 条 <button class="map-pill-clear" type="button" id="pillClearBounds">取消范围</button>`;
      const clr = util.$('#pillClearBounds');
      if (clr) clr.addEventListener('click', () => { state.viewBounds = null; refresh(); });
    } else {
      countEl.innerHTML = `地图展示 <span class="count mono-num">${Math.min(list.length, 14)}</span> / <span class="mono-num">${list.length}</span> 条路线`;
    }
  }

  function refresh(opts) {
    renderedCount = PAGE_CHUNK;
    currentList = filtered();
    if (state.selectedId && !currentList.some(r => r.id === state.selectedId)) {
      state.selectedId = null;
    }
    syncToolbarUI();
    updateMapPill(currentList);

    const summary = util.$('#listSummary');
    if (summary) {
      summary.innerHTML = `找到 <b class="mono-num">${currentList.length}</b> 条路线${state.viewBounds ? '（视野内）' : ''}`;
    }
    const mobileListBtn = util.$('#mobListBtn');
    if (mobileListBtn) mobileListBtn.innerHTML = `${WE.icon('list', 15)} 列表 (${currentList.length})`;

    const footBtn = util.$('#filterApply');
    if (footBtn) footBtn.textContent = `查看 ${currentList.length} 条路线`;

    paintList();
    renderMap(currentList, opts);
  }

  function paintList() {
    if (!listEl) return;
    if (!currentList.length) {
      listEl.innerHTML = `<div class="empty-state">
        ${WE.icon('route', 36)}
        <div class="h3" style="margin-bottom:6px">没有匹配的路线</div>
        <div class="tiny">试试更换关键词，或放宽筛选条件</div>
        <button class="btn btn-soft btn-sm" type="button" id="emptyReset" style="margin-top:14px">重置所有条件</button>
      </div>`;
      const emptyReset = util.$('#emptyReset', listEl);
      if (emptyReset) emptyReset.addEventListener('click', resetAll);
      return;
    }
    listEl.innerHTML = renderListHTML(currentList, renderedCount);
    bindItems();
  }

  function goDetail(id) { location.hash = '#/route/' + encodeURIComponent(id); }

  function clearSelection() {
    state.selectedId = null;
    util.$$('.route-item.selected', listEl).forEach(el => {
      el.classList.remove('selected');
      el.setAttribute('aria-pressed', 'false');
    });
    updateMapPill(currentList);
    renderMap(currentList);
  }

  function selectRoute(id) {
    if (state.selectedId === id) {
      // 移动端如果正在列表视图点击已选中项，切到地图方便查看
      if (window.innerWidth <= 760 && state.mobileView === 'list') setMobileView('map');
      return;
    }
    state.selectedId = id;
    if (map) map.setHoverTrack(null);
    util.$$('.route-item', listEl).forEach(el => {
      const on = el.dataset.id === id;
      el.classList.toggle('selected', on);
      el.classList.remove('hovering');
      el.setAttribute('aria-pressed', on ? 'true' : 'false');
      if (on && el.scrollIntoView) {
        el.scrollIntoView({ block: 'nearest', behavior: util.prefersReducedMotion() ? 'instant' : 'smooth' });
      }
    });
    updateMapPill(currentList);
    renderMap(currentList);
    const target = currentList.find(r => r.id === id);
    if (target) {
      WE.toast(`已定位：${target.name}`);
      if (window.innerWidth <= 760) setMobileView('map');
    }
  }

  function setMobileView(view) {
    state.mobileView = view;
    if (rootEl) rootEl.setAttribute('data-mobile-view', view);
    const lb = util.$('#mobListBtn'), mb = util.$('#mobMapBtn');
    if (lb) lb.classList.toggle('active', view === 'list');
    if (mb) mb.classList.toggle('active', view === 'map');
    if (view === 'map' && map) {
      // 切到地图时触发一次重绘适配新尺寸
      setTimeout(() => { if (map) renderMap(currentList, { preserveCamera: true }); }, 40);
    }
  }

  function resetAll() {
    const keepMobile = state.mobileView;
    Object.assign(state, defaultState(), { mobileView: keepMobile });
    const q = util.$('#qInput');
    if (q) q.value = '';
    syncPopoverControls();
    const pop = util.$('#filterPopover');
    if (pop) pop.hidden = true;
    const viewBtn = util.$('#btnSearchInView');
    if (viewBtn) viewBtn.hidden = true;
    refresh();
    WE.toast('已重置全部筛选条件');
  }

  function bindItems() {
    util.$$('.route-item', listEl).forEach(el => {
      const id = el.dataset.id;
      el.addEventListener('mouseenter', () => {
        el.classList.add('hovering');
        // 独立 Hover 高亮层：零重绘底图图层，零镜头跳动！
        if (!state.selectedId && map) {
          const r = currentList.find(item => item.id === id);
          if (r) map.setHoverTrack({ segments: data.displaySegments(r), color: '#0c3127', width: 9 });
        }
      });
      el.addEventListener('mouseleave', () => {
        el.classList.remove('hovering');
        if (!state.selectedId && map) map.setHoverTrack(null);
      });
      el.addEventListener('click', e => {
        if (e.target.closest('[data-detail], [data-fav]')) return;
        selectRoute(id);
      });
      el.addEventListener('dblclick', e => {
        if (!e.target.closest('[data-detail], [data-fav]')) goDetail(id);
      });
      el.addEventListener('keydown', e => {
        if (e.key === 'Enter') { e.preventDefault(); selectRoute(id); }
      });
    });

    util.$$('[data-detail]', listEl).forEach(btn => {
      btn.addEventListener('click', e => { e.stopPropagation(); goDetail(btn.dataset.detail); });
    });

    util.$$('[data-fav]', listEl).forEach(btn => {
      btn.addEventListener('click', e => {
        e.stopPropagation();
        const id = btn.dataset.fav;
        const active = WE.storage.toggleFavorite(id);
        if (active === null) return;
        btn.classList.toggle('active', active);
        btn.setAttribute('aria-pressed', active ? 'true' : 'false');
        btn.innerHTML = WE.icon(active ? 'heartFill' : 'heart', 15);
        WE.toast(active ? '已加入收藏' : '已取消收藏');
        if (state.favoritesOnly) refresh();
      });
    });

    const loadMore = util.$('#btnLoadMore', listEl);
    if (loadMore) {
      loadMore.addEventListener('click', () => {
        renderedCount += PAGE_CHUNK;
        paintList();
      });
    }
  }

  WE.pages = WE.pages || {};
  WE.pages.search = function () {
    const app = util.$('#app');
    const officialCount = data.routes.filter(r => r.source === 'afcd').length;

    app.innerHTML = `<div class="page search-page" id="searchPageRoot" data-mobile-view="${state.mobileView}">
      <!-- 顶置单行筛选栏 -->
      <section class="search-toolbar" aria-label="路线搜索与筛选">
        <label class="search-box">
          ${WE.icon('search', 16)}
          <input id="qInput" type="search" placeholder="搜索城市、步道名或标签，如「大潭」「武功山」" value="${util.esc(state.q)}" />
          <button class="search-box-clear" id="qClear" type="button" aria-label="清空搜索" ${state.q ? '' : 'hidden'}>${WE.icon('close', 13)}</button>
        </label>

        <div class="toolbar-cities" role="group" aria-label="热门目的地">
          <button class="chip city-chip" type="button" data-city="">全部</button>
          ${popularCities().map(c => `<button class="chip city-chip" type="button" data-city="${util.esc(c)}">${util.esc(c)}</button>`).join('')}
        </div>

        <div class="toolbar-controls">
          <button class="chip" type="button" id="quickOfficial" title="只看香港渔护署真实公开步道">官方步道 ${officialCount}</button>
          <button class="chip" type="button" id="quickFavorites">${WE.icon('heart', 13)} 收藏</button>
          <button class="filter-trigger" type="button" id="btnFilterPopover" aria-expanded="false" aria-controls="filterPopover">
            ${WE.icon('sliders', 15)}<span>筛选</span><span class="filter-badge" id="filterCountBadge" hidden>0</span>
          </button>
        </div>

        <!-- 弹出式高级筛选抽屉 -->
        <div class="filter-popover" id="filterPopover" hidden role="region" aria-label="更多筛选条件">
          <div class="filter-popover-head">
            <h2 class="h3">精细筛选</h2>
            <button class="icon-btn" type="button" id="closeFilterPopover" aria-label="关闭筛选">${WE.icon('close', 16)}</button>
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
              <div class="filter-group-title"><span>路面类型</span><span class="val">可多选</span></div>
              <div class="check-grid">
                ${Object.keys(WE.SURFACES).slice(0, 6).map(t => `<label class="check-row"><input type="checkbox" data-surface="${t}"/><span class="wb-layer-swatch" style="background:${WE.SURFACES[t]}"></span>${t}</label>`).join('')}
              </div>
            </div>
            <div class="filter-group">
              <div class="filter-group-title"><span>数据要求</span></div>
              <label class="check-row"><input type="checkbox" id="hasTrack"/> 仅看含可下载 GPX 轨迹的路线</label>
            </div>
          </div>
          <div class="filter-popover-foot">
            <button class="btn btn-ghost btn-sm" type="button" id="filterReset">重置全部</button>
            <button class="btn btn-primary btn-sm" type="button" id="filterApply">查看路线</button>
          </div>
        </div>
      </section>

      <!-- 40/60 无遮挡双分屏 -->
      <div class="search-split">
        <aside class="search-list-pane" aria-label="路线结果列表">
          <div class="search-list-head">
            <div class="search-list-summary" id="listSummary">正在加载路线…</div>
            <select class="sort-select" id="sortSelect" aria-label="排序方式">
              <option value="recommend">综合推荐</option>
              <option value="official">官方步道优先</option>
              <option value="hot">热度最高</option>
              <option value="distance">距离最短</option>
              <option value="gain">爬升最多</option>
              <option value="rating">评分最高</option>
            </select>
          </div>
          <div class="route-list" id="routeList"></div>
        </aside>

        <section class="result-pane" aria-label="路线交互地图">
          <div class="map-canvas" id="searchMap"></div>
          <div class="map-overlay-top">
            <div class="map-pill">${WE.icon('map', 15)} <span id="countPill">加载地图…</span></div>
            <div class="map-tools">
              <button class="map-tool" type="button" id="locBtn" title="回到当前结果全部视野">${WE.icon('crosshair', 16)}<span>全览</span></button>
              <button class="map-tool" type="button" id="layerBtn" title="切换着色方式">${WE.icon('layers', 15)}<span>按难度着色</span></button>
            </div>
          </div>
          <div class="map-legend-mini" id="mapLegendMini"></div>
          <button class="map-view-search-btn" type="button" id="btnSearchInView" hidden>${WE.icon('search', 14)} 在此地图视野筛选</button>
        </section>
      </div>

      <!-- 移动端底部切换胶囊 -->
      <div class="mobile-view-switch" role="tablist" aria-label="切换列表与地图">
        <button type="button" id="mobListBtn" class="${state.mobileView === 'list' ? 'active' : ''}">${WE.icon('list', 15)} 列表</button>
        <button type="button" id="mobMapBtn" class="${state.mobileView === 'map' ? 'active' : ''}">${WE.icon('map', 15)} 地图</button>
      </div>
    </div>`;

    rootEl = util.$('#searchPageRoot');
    listEl = util.$('#routeList');
    countEl = util.$('#countPill');

    let pendingViewBounds = null;
    map = WE.map.create(util.$('#searchMap'), {
      zoom: 9,
      center: [114.18, 22.35],
      onTrackClick(id) { selectRoute(id); },
      onViewChange(bounds) {
        pendingViewBounds = bounds;
        const btn = util.$('#btnSearchInView');
        if (btn && bounds && !state.selectedId) btn.hidden = false;
      }
    });

    /* 异步加载实景图库，用于为直接匹配的路线卡片升级真实缩略图 */
    if (!sceneryCatalog && WE.scenery) {
      WE.scenery.load().then(items => {
        sceneryCatalog = items;
        if (listEl && listEl.isConnected && items.length) paintList();
      });
    }

    /* 搜索框（150ms 防抖） */
    const q = util.$('#qInput');
    const applyQuery = () => {
      state.q = q.value.trim();
      state.city = '';
      state.viewBounds = null;
      refresh();
    };
    const debouncedQuery = util.debounce(applyQuery, 150);
    q.addEventListener('input', () => {
      const clr = util.$('#qClear');
      if (clr) clr.hidden = !q.value.trim();
      debouncedQuery();
    });
    q.addEventListener('search', applyQuery);
    q.addEventListener('keydown', e => {
      if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); applyQuery(); q.blur(); }
    });
    util.$('#qClear').addEventListener('click', () => {
      q.value = '';
      applyQuery();
      q.focus();
    });

    /* 热门城市胶囊 */
    util.$$('.city-chip').forEach(btn => btn.addEventListener('click', () => {
      state.city = btn.dataset.city;
      state.q = state.city;
      state.viewBounds = null;
      q.value = state.q;
      refresh();
    }));

    /* 快捷来源与收藏开关 */
    util.$('#quickOfficial').addEventListener('click', () => {
      state.officialOnly = !state.officialOnly;
      refresh();
    });
    util.$('#quickFavorites').addEventListener('click', () => {
      state.favoritesOnly = !state.favoritesOnly;
      refresh();
    });

    /* 弹出式筛选面板开关 */
    const popover = util.$('#filterPopover');
    const popBtn = util.$('#btnFilterPopover');
    const togglePopover = open => {
      const show = open == null ? popover.hidden : open;
      popover.hidden = !show;
      popBtn.setAttribute('aria-expanded', show ? 'true' : 'false');
    };
    popBtn.addEventListener('click', e => { e.stopPropagation(); togglePopover(); });
    util.$('#closeFilterPopover').addEventListener('click', () => togglePopover(false));
    util.$('#filterApply').addEventListener('click', () => togglePopover(false));
    const onOutsideClick = e => {
      if (!popover.hidden && !popover.contains(e.target) && !popBtn.contains(e.target)) togglePopover(false);
    };
    const onEsc = e => { if (e.key === 'Escape' && !popover.hidden) togglePopover(false); };
    document.addEventListener('click', onOutsideClick);
    document.addEventListener('keydown', onEsc);

    /* 筛选面板内控件（滑块防抖避免频繁重建） */
    const debouncedRefresh = util.debounce(() => refresh(), 120);
    rangeFilters.forEach(({ key, format }) => {
      const el = util.$('#range-' + key), out = util.$('#range-' + key + '-value');
      el.addEventListener('input', () => {
        state[key] = el.value === el.max ? null : Number(el.value);
        out.textContent = state[key] === null ? '不限' : format(state[key]);
        el.setAttribute('aria-valuetext', out.textContent);
        debouncedRefresh();
      });
    });
    util.$$('#diffSeg button').forEach(b => b.addEventListener('click', () => {
      state.difficulty = b.dataset.d;
      util.$$('#diffSeg button').forEach(x => x.classList.toggle('active', x === b));
      refresh();
    }));
    util.$$('[data-surface]').forEach(c => c.addEventListener('change', () => {
      const t = c.dataset.surface;
      if (c.checked) { if (!state.surfaces.includes(t)) state.surfaces.push(t); }
      else state.surfaces = state.surfaces.filter(x => x !== t);
      refresh();
    }));
    util.$('#hasTrack').addEventListener('change', e => { state.hasTrack = e.target.checked; refresh(); });
    util.$('#filterReset').addEventListener('click', resetAll);

    /* 排序 */
    util.$('#sortSelect').addEventListener('change', e => {
      state.sort = e.target.value;
      refresh();
    });

    /* 地图工具栏 */
    util.$('#locBtn').addEventListener('click', () => {
      state.selectedId = null;
      state.viewBounds = null;
      const viewBtn = util.$('#btnSearchInView');
      if (viewBtn) viewBtn.hidden = true;
      refresh();
      WE.toast('已回到全部结果视野');
    });
    util.$('#layerBtn').addEventListener('click', () => {
      state.colorMode = state.colorMode === 'difficulty' ? 'source' : 'difficulty';
      syncToolbarUI();
      paintList();
      renderMap(currentList, { preserveCamera: true });
      WE.toast(state.colorMode === 'source' ? '已切换：按路线来源着色（绿=官方 / 橙=模拟）' : '已切换：按难度着色（绿=轻松 / 蓝=适中 / 红=困难）');
    });
    util.$('#btnSearchInView').addEventListener('click', () => {
      if (!pendingViewBounds) return;
      state.viewBounds = pendingViewBounds;
      util.$('#btnSearchInView').hidden = true;
      refresh({ preserveCamera: true });
    });

    /* 移动端切换 */
    util.$('#mobListBtn').addEventListener('click', () => setMobileView('list'));
    util.$('#mobMapBtn').addEventListener('click', () => setMobileView('map'));

    syncPopoverControls();
    refresh();

    return function destroy() {
      document.removeEventListener('click', onOutsideClick);
      document.removeEventListener('keydown', onEsc);
      if (map) { map.destroy(); map = null; }
      listEl = null; countEl = null; rootEl = null;
    };
  };

})(window);
