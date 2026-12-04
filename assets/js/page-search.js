/* ============================================================
   page-search.js — 路线搜索页（地图 + 列表 + 左侧筛选）
   ============================================================ */
(function (global) {
  'use strict';
  const WE = global.WE, util = WE.util, data = WE.data;

  const defaultState = () => ({
    q: '', distance: null, gain: null, duration: null,
    difficulty: 'all', hasTrack: false, officialOnly: false, favoritesOnly: false, city: '', surfaces: [],
    sort: 'recommend', hoverId: null, selectedId: null
  });
  const state = defaultState();
  const rangeFilters = [
    { key: 'distance', label: '距离上限', min: 2, max: 30, step: 1, format: v => v + ' km' },
    { key: 'gain', label: '累计爬升', min: 100, max: 2000, step: 50, format: v => v + ' m' },
    { key: 'duration', label: '预计耗时', min: 1, max: 12, step: 0.5, format: v => util.fmtH(v) }
  ];
  const diffLabel = { easy: '轻松', moderate: '适中', hard: '困难', unknown: '未提供' };
  const diffColor = { easy: '#4db894', moderate: '#3d7ff2', hard: '#e2584e', unknown: '#87928b' };
  let map = null, listEl = null, countEl = null;

  function rangeFilterHTML({ key, label, min, max, step, format }) {
    const largest = data.routes.reduce((limit, r) => Number.isFinite(r[key]) ? Math.max(limit, r[key]) : limit, max);
    const unlimited = Math.ceil(largest / step) * step + step;
    const value = state[key];
    const display = value === null ? '不限' : format(value);
    return `<div class="filter-group">
      <div class="filter-group-title"><label for="range-${key}">${label}</label><span class="val" id="range-${key}-value">${display}</span></div>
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

  function syncCityChips() {
    const query = state.q.trim();
    util.$$('.city-chip').forEach(button => {
      const city = button.dataset.city;
      const active = city ? query === city : !query;
      button.classList.toggle('active', active);
      button.setAttribute('aria-pressed', active ? 'true' : 'false');
    });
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
    if (state.sort === 'distance') list = list.slice().sort((a, b) => a.distance - b.distance);
    else if (state.sort === 'rating') list = list.slice().sort((a, b) => (b.rating ?? -Infinity) - (a.rating ?? -Infinity));
    else if (state.sort === 'gain') list = list.slice().sort((a, b) => (b.gain ?? -Infinity) - (a.gain ?? -Infinity));
    else if (state.sort === 'hot') list = list.slice().sort((a, b) => (b.heat || b.reviews || 0) - (a.heat || a.reviews || 0));
    else list = list.slice().sort((a, b) => data.recommendScore(b) - data.recommendScore(a) || a.name.localeCompare(b.name, 'zh-CN'));
    return list;
  }

  function renderMap(list) {
    if (!map) return;
    const show = list.slice(0, 10);
    const activeId = state.selectedId || state.hoverId;
    const activeRoute = list.find(r => r.id === activeId);
    if (activeRoute && !show.includes(activeRoute)) show.push(activeRoute);
    if (activeRoute && state.selectedId === activeRoute.id && !data.hasFullTrack(activeRoute)) {
      data.ensureTrack(activeRoute).then(loaded => {
        if (state.selectedId === loaded.id && data.hasFullTrack(loaded)) renderMap(filtered());
      }).catch(() => {});
    }
    const tracks = show.map(r => {
      const active = activeId === r.id;
      return {
        points: active && data.hasFullTrack(r) ? r.points : data.displayPoints(r),
        // 选中/悬停的路线用深绿加粗描白边，其余淡化，形成清晰高亮
        color: active ? '#0d4536' : diffColor[r.difficulty],
        width: active ? 10 : (state.selectedId ? 3.5 : 5),
        borderWidth: active ? 2.5 : 0,
        opacity: active ? 1 : (state.selectedId ? 0.28 : 1),
        showEndpoints: active || list.indexOf(r) < 6
      };
    });
    map.setTracks(tracks);
    // 选中路线自动放大到可见范围；否则恢复整体视野
    // 注意：从完整 list 查找选中项，而非仅前 10 条（列表渲染全部结果，点第 11 条以后也要能定位）
    if (state.selectedId) {
      const sel = list.find(r => r.id === state.selectedId);
      if (sel) map.focus(data.hasFullTrack(sel) ? sel.points : data.displayPoints(sel));
    } else if (show.length) {
      map.focusAll ? map.focusAll() : map.focus(data.displayPoints(show[0]));
    }
  }

  function sectionOf(r) {
    if (r.featured || r.source === 'demo') return 'featured';
    if (r.source === 'afcd') return 'official';
    return 'other';
  }
  function renderList(list) {
    if (state.sort !== 'recommend') return list.map(itemHTML).join('');
    const titles = { featured: '精选与演示路线', official: '香港渔护署公开步道', other: '其他路线' };
    const order = ['featured', 'official', 'other'];
    const groups = { featured: [], official: [], other: [] };
    list.forEach(r => groups[sectionOf(r)].push(r));
    return order.filter(key => groups[key].length).map(key =>
      `<div class="list-section-title">${titles[key]} · ${groups[key].length}</div>` + groups[key].map(itemHTML).join('')
    ).join('');
  }
  function itemHTML(r) {
    const thumb = WE.art.trackThumb(data.displayPoints(r), 176, 176, diffColor[r.difficulty], '#eaf2ec');
    const selected = state.selectedId === r.id;
    return `<article class="route-item ${selected ? 'selected' : ''} ${state.hoverId === r.id ? 'hovering' : ''}" data-id="${r.id}" tabindex="0" role="button" aria-pressed="${selected}">
      <div class="route-thumb">${thumb}${r.featured ? '<span class="thumb-badge">精选</span>' : ''}</div>
      <div class="route-info">
        <div class="route-title">${util.esc(r.name)}</div>
        <div class="route-loc">${WE.icon('pin', 12)} ${util.esc(r.location)}</div>
        <div class="route-rating">${r.source === 'afcd' ? '香港渔护署 · 官方路线' : r.source === 'demo' ? '模拟轨迹 · ' : r.source === '2bulu' ? 'KML 导入 · 两步路轨迹 · ' : ''}${r.rating == null ? '' : WE.icon('star', 12) + ' ' + r.rating} <span class="muted" style="font-weight:500">${r.reviews == null ? '' : '(' + r.reviews + ')'}</span>${r.heat > 0 ? ` · 热度 ${Number(r.heat).toLocaleString('zh-CN')}` : ''}</div>
        <div class="route-stats">
          <span class="route-stat"><b>${r.distance}</b> km</span>
          <span class="route-stat">${r.gain == null ? '爬升未提供' : '↑ <b>' + r.gain + '</b> m'}</span>
          <span class="route-stat">${r.duration == null ? '用时未提供' : util.fmtH(r.duration)}</span>
          <span class="badge ${r.difficulty === 'easy' ? 'badge-green' : r.difficulty === 'hard' ? 'badge-red' : 'badge-blue'}" style="padding:1px 6px">${diffLabel[r.difficulty]}</span>
        </div>
        <div class="route-actions">
          <span class="route-located">${WE.icon('crosshair', 11)} 地图已定位</span>
          <button class="route-detail-btn" type="button" data-detail="${r.id}">查看详情 ${WE.icon('chevron', 12)}</button>
        </div>
      </div>
    </article>`;
  }

  function refresh() {
    const list = filtered();
    // 选中项被筛掉后清除高亮，避免指向不存在的路线
    if (state.selectedId && !list.some(r => r.id === state.selectedId)) state.selectedId = null;
    if (countEl) countEl.innerHTML = `已找到 <span class="count">${list.length}</span> 条路线`;
    if (listEl) {
      listEl.innerHTML = list.length
        ? renderList(list)
        : `<div class="empty-state">${WE.icon('route', 38)}<div class="h3" style="margin-bottom:6px">没有匹配的路线</div><div class="tiny">试试更换关键词，或放宽距离、爬升和耗时条件</div></div>`;
      bindItems();
    }
    const footBtn = util.$('#filterApply');
    if (footBtn) footBtn.textContent = `查看 ${list.length} 条路线`;
    const rc = util.$('#resultCount');
    if (rc) rc.textContent = state.selectedId
      ? '已定位 1 条 · 点击其它路线可切换'
      : `${list.length} 条结果 · 点击路线在地图上定位`;
    renderMap(list);
  }

  function goDetail(id) { location.hash = '#/route/' + id; }

  function selectRoute(id) {
    if (state.selectedId === id) return; // 重复点击当前路线不重复聚焦
    state.selectedId = id;
    state.hoverId = null;
    util.$$('.route-item', listEl).forEach(el => {
      const on = el.dataset.id === id;
      el.classList.toggle('selected', on);
      el.classList.remove('hovering');
      el.setAttribute('aria-pressed', on ? 'true' : 'false');
    });
    const rc = util.$('#resultCount');
    if (rc) rc.textContent = '已定位 1 条 · 点击其它路线可切换';
    const target = filtered().find(r => r.id === id);
    renderMap(filtered());
    if (target) WE.toast(`已在地图上定位：${target.name}`);
  }

  function bindItems() {
    util.$$('.route-item', listEl).forEach(el => {
      const id = el.dataset.id;
      el.addEventListener('mouseenter', () => {
        state.hoverId = id; el.classList.add('hovering');
        if (!state.selectedId) renderMap(filtered()); // 选中态下 hover 不打断聚焦视野
      });
      el.addEventListener('mouseleave', () => {
        state.hoverId = null; el.classList.remove('hovering');
        if (!state.selectedId) renderMap(filtered());
      });
      el.addEventListener('click', e => {
        if (e.target.closest('[data-detail]')) return; // 详情按钮单独处理
        selectRoute(id);
      });
      el.addEventListener('dblclick', e => { if (!e.target.closest('[data-detail]')) goDetail(id); });
      el.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); selectRoute(id); } });
    });
    util.$$('[data-detail]', listEl).forEach(btn => {
      btn.addEventListener('click', e => { e.stopPropagation(); goDetail(btn.dataset.detail); });
    });
  }

  WE.pages = WE.pages || {};
  WE.pages.search = function () {
    const app = util.$('#app');
    app.innerHTML = `<div class="page search-page">
      <div class="search-layout">
        <aside class="filter-panel">
          <div class="filter-head">
            <div class="eyebrow">徒步路线库</div>
            <h1 class="h2" style="margin:6px 0 2px">找到有人走过的路</h1>
            <div class="tiny muted">地图、数据与动作同屏，先看路线再决定出发</div>
            <label class="search-input-wrap">
              ${WE.icon('pin', 17)}
              <input id="qInput" type="search" placeholder="搜索城市、路线或标签，如「武功山」" value="${util.esc(state.q)}" />
            </label>
            <div class="quick-chips-label">热门目的地</div>
            <div class="quick-chips">
              <button class="chip city-chip ${state.q === '' ? 'active' : ''}" type="button" data-city="" aria-pressed="${state.q === ''}">全部</button>
              ${popularCities().map(c => `<button class="chip city-chip ${state.q === c ? 'active' : ''}" type="button" data-city="${util.esc(c)}" aria-pressed="${state.q === c}">${util.esc(c)}</button>`).join('')}
            </div>
          </div>

          <div class="filter-scroll">
            ${rangeFilters.map(rangeFilterHTML).join('')}
            <div class="filter-group">
              <div class="filter-group-title"><span>难度</span></div>
              <div class="seg" id="diffSeg">
                <button data-d="all" class="${state.difficulty === 'all' ? 'active' : ''}">全部</button>
                <button data-d="easy" class="${state.difficulty === 'easy' ? 'active' : ''}">轻松</button>
                <button data-d="moderate" class="${state.difficulty === 'moderate' ? 'active' : ''}">适中</button>
                <button data-d="hard" class="${state.difficulty === 'hard' ? 'active' : ''}">困难</button>
              </div>
            </div>
            <div class="filter-group">
              <div class="filter-group-title"><span>路面类型</span><span class="val">可多选</span></div>
              ${Object.keys(WE.SURFACES).slice(0, 5).map(t => `<label class="check-row"><input type="checkbox" data-surface="${t}" ${state.surfaces.indexOf(t) >= 0 ? 'checked' : ''}/><span class="wb-layer-swatch" style="background:${WE.SURFACES[t]}"></span>${t}</label>`).join('')}
            </div>
            <div class="filter-group">
              <div class="filter-group-title"><span>轨迹与专题</span></div>
              <label class="check-row"><input type="checkbox" id="favoritesOnly" ${state.favoritesOnly ? 'checked' : ''}/> 仅看我的收藏</label>
              <label class="check-row"><input type="checkbox" id="officialOnly" ${state.officialOnly ? 'checked' : ''}/> 仅看官方公开步道</label>
              <label class="check-row"><input type="checkbox" id="hasTrack" ${state.hasTrack ? 'checked' : ''}/> 仅看含 GPX 轨迹的路线</label>
            </div>
          </div>

          <div class="filter-foot">
            <button class="btn btn-ghost" id="filterReset">重置</button>
            <button class="btn btn-primary btn-block" id="filterApply">查看路线</button>
          </div>
        </aside>

        <section class="result-pane">
          <div class="map-canvas" id="searchMap"></div>
          <div class="map-overlay-top">
            <div class="map-pill">${WE.icon('layers', 15)} <span id="countPill">已找到路线</span></div>
            <div class="map-tools">
              <button class="map-tool" id="locBtn" title="回到路线区域">${WE.icon('crosshair', 18)}</button>
              <button class="map-tool active" id="layerBtn" title="按难度着色">${WE.icon('route', 18)}</button>
            </div>
          </div>
          <div class="result-sheet">
            <div class="sheet-head">
              <div><div class="h3">路线结果</div><div class="tiny muted" id="resultCount"></div></div>
              <button class="sort-btn" id="sortBtn">${state.sort === 'recommend' ? '综合推荐' : state.sort === 'hot' ? '热度最高' : state.sort === 'distance' ? '距离最短' : state.sort === 'rating' ? '评分最高' : '爬升最多'} ${WE.icon('chevron', 13)}</button>
            </div>
            <div class="route-list" id="routeList"></div>
          </div>
        </section>
      </div>
    </div>`;

    listEl = util.$('#routeList');
    countEl = util.$('#countPill');
    const resultCount = util.$('#resultCount');
    map = WE.map.create(util.$('#searchMap'), { zoom: 9, center: [112, 32] });

    /* 事件绑定 */
    const q = util.$('#qInput');
    const updateQuery = () => {
      state.q = q.value.trim();
      state.city = '';
      syncCityChips();
      refresh();
    };
    q.addEventListener('input', updateQuery);
    q.addEventListener('search', updateQuery);
    q.addEventListener('keydown', e => {
      if (e.key === 'Enter' && !e.isComposing) {
        e.preventDefault();
        updateQuery();
        q.blur();
      }
    });

    util.$$('[data-city]').forEach(b => b.addEventListener('click', () => {
      state.city = b.dataset.city;
      state.q = state.city;
      q.value = state.q;
      syncCityChips();
      refresh();
    }));

    rangeFilters.forEach(({ key, format }) => {
      const el = util.$('#range-' + key), out = util.$('#range-' + key + '-value');
      el.addEventListener('input', () => {
        state[key] = el.value === el.max ? null : Number(el.value);
        out.textContent = state[key] === null ? '不限' : format(state[key]);
        el.setAttribute('aria-valuetext', out.textContent);
        refresh();
      });
    });

    util.$$('#diffSeg button').forEach(b => b.addEventListener('click', () => {
      state.difficulty = b.dataset.d;
      util.$$('#diffSeg button').forEach(x => x.classList.toggle('active', x === b));
      refresh();
    }));
    util.$$('[data-surface]').forEach(c => c.addEventListener('change', () => {
      const t = c.dataset.surface;
      if (c.checked) { if (state.surfaces.indexOf(t) < 0) state.surfaces.push(t); }
      else state.surfaces = state.surfaces.filter(x => x !== t);
      refresh();
    }));
    util.$('#favoritesOnly').addEventListener('change', e => { state.favoritesOnly = e.target.checked; refresh(); });
    util.$('#officialOnly').addEventListener('change', e => { state.officialOnly = e.target.checked; refresh(); });
    util.$('#hasTrack').addEventListener('change', e => { state.hasTrack = e.target.checked; refresh(); });

    util.$('#filterReset').addEventListener('click', () => {
      Object.assign(state, defaultState());
      if (map) map.destroy();
      WE.pages.search();
    });
    util.$('#filterApply').addEventListener('click', () => WE.toast(`已按当前条件筛出 ${filtered().length} 条路线`));
    util.$('#sortBtn').addEventListener('click', () => {
      const order = ['recommend', 'hot', 'distance', 'rating', 'gain'];
      state.sort = order[(order.indexOf(state.sort) + 1) % order.length];
      const labels = { recommend: '综合推荐', hot: '热度最高', distance: '距离最短', rating: '评分最高', gain: '爬升最多' };
      util.$('#sortBtn').innerHTML = labels[state.sort] + ' ' + WE.icon('chevron', 13);
      refresh();
    });
    util.$('#locBtn').addEventListener('click', () => {
      state.selectedId = null; state.hoverId = null;
      util.$$('.route-item', listEl).forEach(el => { el.classList.remove('selected', 'hovering'); el.setAttribute('aria-pressed', 'false'); });
      const rc = util.$('#resultCount');
      if (rc) rc.textContent = `${filtered().length} 条结果 · 点击路线在地图上定位`;
      renderMap(filtered());
      WE.toast('已回到全部路线视野');
    });
    util.$('#layerBtn').addEventListener('click', e => { e.currentTarget.classList.toggle('active'); WE.toast('难度着色：绿=轻松 / 蓝=适中 / 红=困难'); });

    refresh();

    return function destroy() { if (map) { map.destroy(); map = null; } };
  };

})(window);
