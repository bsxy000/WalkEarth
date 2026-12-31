/* ============================================================
   page-detail.js — 路线详情页
   杂志级合一页头 / 实景 Bento + 灯箱 / 地图与海拔一体化遥测台 / 真实节点
   ============================================================ */
(function (global) {
  'use strict';
  const WE = global.WE, util = WE.util, geo = WE.geo;

  const diffLabel = { easy: '轻松', moderate: '适中', hard: '困难', unknown: '未评级' };
  let map = null, chart = null;

  /* -------- 海拔剖面（色块区分陡缓段 + 地图联动 + ResizeObserver 自适应） -------- */
  function drawElevation(el, tipEl, r, onHover) {
    const pts = r.points, n = pts.length;
    if (!pts || n < 2 || !r.elevationRange) return () => {};

    const cum = [0];
    for (let i = 1; i < n; i++) cum.push(cum[i - 1] + geo.haversine(pts[i - 1], pts[i]));
    const total = cum[n - 1] || 1;
    const minE = r.elevationRange[0] - 20, maxE = r.elevationRange[1] + 20;
    const H = 156;
    const pad = { l: 42, r: 14, t: 12, b: 22 };
    let W = Math.max(el.clientWidth || 720, 280);
    let cursor = null, dot = null;

    const X = i => pad.l + (cum[i] / total) * (W - pad.l - pad.r);
    const Y = e => H - pad.b - ((e - minE) / Math.max(1, maxE - minE)) * (H - pad.t - pad.b);

    function renderSvg() {
      W = Math.max(el.clientWidth || 720, 280);
      let bands = '', segs = '', area = `M${X(0).toFixed(1)} ${H - pad.b}`;
      for (let i = 0; i < n; i++) {
        const x = X(i), y = Y(pts[i][2]);
        area += ` L${x.toFixed(1)} ${y.toFixed(1)}`;
        if (i) {
          const distKm = (cum[i] - cum[i - 1]) / 1000;
          const slope = distKm > 0 ? (pts[i][2] - pts[i - 1][2]) / distKm : 0;
          const up = slope > 0 ? slope : 0;
          const color = up > 220 ? '#cf463d' : up > 110 ? '#d96b27' : up > 40 ? '#6d9e56' : '#278468';
          bands += `<rect x="${X(i - 1).toFixed(1)}" y="${pad.t}" width="${Math.max(1, x - X(i - 1)).toFixed(1)}" height="${H - pad.t - pad.b}" fill="${color}" opacity=".10"/>`;
          segs += `<line x1="${X(i - 1).toFixed(1)}" y1="${Y(pts[i - 1][2]).toFixed(1)}" x2="${x.toFixed(1)}" y2="${y.toFixed(1)}" stroke="${color}" stroke-width="2.4" stroke-linecap="round"/>`;
        }
      }
      area += ` L${X(n - 1).toFixed(1)} ${H - pad.b} Z`;

      const grid = [0, .25, .5, .75, 1].map(f => {
        const e = minE + (maxE - minE) * f, y = Y(e);
        return `<line x1="${pad.l}" y1="${y.toFixed(1)}" x2="${W - pad.r}" y2="${y.toFixed(1)}" stroke="#e6e3d9" stroke-width="1"/>
                <text x="${pad.l - 7}" y="${(y + 3.5).toFixed(1)}" text-anchor="end" font-size="10" fill="#8b9790">${Math.round(e)}</text>`;
      }).join('');

      el.setAttribute('viewBox', `0 0 ${W} ${H}`);
      el.style.height = H + 'px';
      el.innerHTML = `<rect x="0" y="0" width="${W}" height="${H}" fill="#fdfcf9"/>
        ${bands}${grid}
        <path d="${area}" fill="#1a6953" opacity=".08"/>
        ${segs}
        <path d="M${X(0).toFixed(1)} ${H - pad.b} L${X(n - 1).toFixed(1)} ${H - pad.b}" stroke="#d5d1c5" stroke-width="1"/>
        <line id="elevCursor" x1="0" y1="${pad.t}" x2="0" y2="${H - pad.b}" stroke="#16241f" stroke-width="1" stroke-dasharray="3 3" opacity="0"/>
        <circle id="elevDot" cx="0" cy="0" r="5" fill="#d96b27" stroke="#fff" stroke-width="2" opacity="0"/>`;
      cursor = el.querySelector('#elevCursor');
      dot = el.querySelector('#elevDot');
    }

    function showIndex(best) {
      if (!cursor || !dot) return;
      const x = X(best), y = Y(pts[best][2]);
      cursor.setAttribute('x1', x); cursor.setAttribute('x2', x); cursor.setAttribute('opacity', '1');
      dot.setAttribute('cx', x); dot.setAttribute('cy', y); dot.setAttribute('opacity', '1');
      const km = (cum[best] / 1000).toFixed(1);
      const prevE = best ? pts[best - 1][2] : pts[0][2];
      const dkm = best ? (cum[best] - cum[best - 1]) / 1000 : 1;
      const slope = dkm > 0 ? Math.round((pts[best][2] - prevE) / dkm) : 0;
      tipEl.innerHTML = `<b class="mono-num">${km} km</b> · 海拔 <b class="mono-num">${Math.round(pts[best][2])} m</b><br/>坡度 ${slope > 0 ? '+' : ''}${slope} m/km`;
      tipEl.style.left = util.clamp(x / W * 100, 12, 88) + '%';
      tipEl.style.top = (y / H * 100) + '%';
      tipEl.classList.add('show');
      onHover(best);
    }

    function move(clientX) {
      const box = el.getBoundingClientRect();
      if (!box.width) return;
      const sx = (clientX - box.left) / box.width * W;
      let best = 0, bd = Infinity;
      for (let i = 0; i < n; i++) { const d = Math.abs(X(i) - sx); if (d < bd) { bd = d; best = i; } }
      showIndex(best);
    }

    function leave() {
      if (cursor) cursor.setAttribute('opacity', '0');
      if (dot) dot.setAttribute('opacity', '0');
      tipEl.classList.remove('show');
      onHover(null);
    }

    renderSvg();
    el.addEventListener('mousemove', e => move(e.clientX));
    el.addEventListener('mouseleave', leave);
    el.addEventListener('touchstart', e => move(e.touches[0].clientX), { passive: true });
    el.addEventListener('touchmove', e => move(e.touches[0].clientX), { passive: true });
    el.addEventListener('touchend', leave);

    let ro = null;
    if (typeof ResizeObserver === 'function') {
      const rerender = util.debounce(renderSvg, 120);
      ro = new ResizeObserver(rerender);
      ro.observe(el);
    }

    chart = { moveTo(index) { showIndex(util.clamp(index, 0, n - 1)); } };
    return () => { if (ro) ro.disconnect(); };
  }

  function miniSpark(r) {
    const e = r.elevation, n = e.length, W = 140, H = 28;
    if (!e || n < 2 || !r.elevationRange) return '';
    let d = '';
    const span = Math.max(1, r.elevationRange[1] - r.elevationRange[0]);
    for (let i = 0; i < n; i += Math.max(1, Math.floor(n / 45))) {
      d += (i ? ' L' : 'M') + (i / (n - 1) * W).toFixed(1) + ' ' + (H - 2 - (e[i] - r.elevationRange[0]) / span * (H - 4)).toFixed(1);
    }
    return `<svg class="spark" viewBox="0 0 ${W} ${H}" style="width:100%;height:28px"><path d="${d}" fill="none" stroke="#1a6953" stroke-width="2" stroke-linejoin="round"/></svg>`;
  }

  /** 使用路线真实起终点名称，并在存在海拔数据时自动计算最高点 */
  function waypoints(r) {
    const pts = r.points || [];
    const n = pts.length;
    const isDemo = r.source === 'demo';
    const startLabel = r.start ? `起点 · ${r.start}` : (isDemo ? '起点（模拟）' : '线路起点');
    const endLabel = r.end ? `终点 · ${r.end}` : (isDemo ? '终点（模拟）' : '线路终点');
    const items = [
      { name: startLabel, sub: r.location, idx: 0, ico: 'flag' }
    ];

    if (r.elevationRange && n > 4) {
      let peakIdx = 0, peakEle = -Infinity, cumDist = 0, peakDist = 0;
      for (let i = 0; i < n; i++) {
        if (i) cumDist += geo.haversine(pts[i - 1], pts[i]);
        if (Number.isFinite(pts[i][2]) && pts[i][2] > peakEle) {
          peakEle = pts[i][2];
          peakIdx = i;
          peakDist = cumDist;
        }
      }
      if (peakIdx > 0 && peakIdx < n - 1) {
        items.push({
          name: `路线最高点 · ${Math.round(peakEle)} m`,
          sub: `位于全程约 ${(peakDist / 1000).toFixed(1)} km 处`,
          idx: peakIdx,
          ico: 'mountain'
        });
      }
    }

    items.push({ name: endLabel, sub: r.location, idx: Math.max(0, n - 1), ico: 'flag' });
    return items;
  }

  function sanitizePhotos(photos) {
    return (photos || []).flatMap(photo => {
      const variants = (photo.variants || [])
        .map(v => ({ ...v, url: util.safeUrl(v.url) }))
        .filter(v => v.url);
      return variants.length ? [{ ...photo, variants }] : [];
    });
  }

  /** 克制的顶部 Bento 实景图（点击唤起全屏灯箱） */
  function bentoGallery(photos) {
    const slides = photos.slice(0, 3);
    if (!slides.length) return '';
    const count = slides.length;
    return `<section class="detail-bento-wrap" aria-label="路线实景图">
      <div class="detail-bento count-${count}">
        ${slides.map((photo, i) => {
          const image = photo.variants.at(-1);
          const srcset = photo.variants.map(v => v.url + ' ' + v.width + 'w').join(', ');
          return `<figure class="detail-bento-item" data-lightbox="${i}" tabindex="0" role="button" aria-label="查看大图：${util.esc(photo.alt || photo.caption || '')}">
            <img src="${util.esc(image.url)}" srcset="${util.esc(srcset)}" sizes="${i === 0 ? '(max-width: 760px) 100vw, 56vw' : '34vw'}"
              width="${image.width}" height="${image.height}" alt="${util.esc(photo.alt || photo.place || '')}"
              ${i === 0 ? 'fetchpriority="high"' : 'loading="lazy"'} />
            ${i === 0 ? `<span class="detail-bento-zoom-hint">${WE.icon('image', 13)} 查看大图 (${photos.length})</span>` : ''}
            <figcaption class="detail-bento-cap">
              <strong>${util.esc(photo.caption || photo.place || '')}</strong>
              <span>摄影 ${util.esc(photo.author || '见原图')}</span>
            </figcaption>
          </figure>`;
        }).join('')}
      </div>
    </section>`;
  }

  function photoGallery(photos) {
    if (!photos.length) return '';
    const cards = photos.map((photo, idx) => {
      const image = photo.variants.at(-1);
      const srcset = photo.variants.map(v => v.url + ' ' + v.width + 'w').join(', ');
      const sourceUrl = util.safeUrl(photo.sourceUrl), licenseUrl = util.safeUrl(photo.licenseUrl);
      const credit = `摄影 ${util.esc(photo.author || '作者见原图页')}` +
        (sourceUrl ? ` · <a href="${util.esc(sourceUrl)}" target="_blank" rel="noopener noreferrer">原图与来源</a>` : '') +
        (licenseUrl ? ` · <a href="${util.esc(licenseUrl)}" target="_blank" rel="noopener noreferrer">${util.esc(photo.licenseName || '许可')}</a>` : '');
      return `<figure class="photo-tile">
        <div class="photo-tile-media" data-lightbox="${idx}" tabindex="0" role="button" aria-label="放大查看：${util.esc(photo.alt || photo.place || '')}">
          <img src="${util.esc(image.url)}" srcset="${util.esc(srcset)}" sizes="(max-width: 760px) 48vw, 28vw"
            width="${image.width}" height="${image.height}" alt="${util.esc(photo.alt || photo.place || '')}" loading="lazy" decoding="async" />
        </div>
        <figcaption class="cap"><strong>${util.esc(photo.caption || photo.place || '')}</strong><span>${credit}${photo.changes ? ' · ' + util.esc(photo.changes) : ''}</span></figcaption>
      </figure>`;
    });
    return `<div class="photo-strip" id="routePhotoStrip" role="region" aria-label="沿途照片卡片">${cards.join('')}</div>`;
  }

  function bindPhotoGallery() {
    const strip = util.$('#routePhotoStrip');
    if (!strip || strip.children.length < 3) return () => {};
    const controls = util.$('.photo-gallery-controls');
    if (!controls) return () => {};
    const [previous, next] = controls.querySelectorAll('button');
    function update() {
      const end = strip.scrollWidth - strip.clientWidth;
      const scrollable = end > 1;
      controls.hidden = !scrollable;
      if (scrollable) strip.tabIndex = 0;
      else strip.removeAttribute('tabindex');
      previous.setAttribute('aria-disabled', strip.scrollLeft <= 1);
      next.setAttribute('aria-disabled', strip.scrollLeft >= end - 1);
    }
    function move(direction) {
      const first = strip.children[0].getBoundingClientRect();
      const second = strip.children[1].getBoundingClientRect();
      strip.scrollBy({
        left: direction * (second.left - first.left),
        behavior: util.prefersReducedMotion() ? 'instant' : 'smooth'
      });
    }
    previous.onclick = () => move(-1);
    next.onclick = () => move(1);
    strip.addEventListener('scroll', update, { passive: true });
    const observer = new ResizeObserver(update);
    observer.observe(strip);
    update();
    return () => observer.disconnect();
  }

  WE.pages = WE.pages || {};
  WE.pages.detail = function (params) {
    const fallback = WE.data.getById(params.id);
    const controller = new AbortController();
    let destroy = null;
    let active = true;
    const timer = setTimeout(() => controller.abort(), 3500);
    const routeURL = '/api/v1/routes/' + encodeURIComponent(params.id);

    async function json(url) {
      const response = await fetch(url, { signal: controller.signal });
      if (!response.ok || !response.headers.get('content-type')?.includes('json')) throw new Error('路线接口不可用');
      return response.json();
    }

    util.$('#app').innerHTML = '<div class="page my-page"><div class="empty-state">正在加载路线…</div></div>';
    const localDemo = fallback?.source === 'demo' && params.id !== 'lanzhou-easy';

    const routeRequest = localDemo ? Promise.resolve(fallback) : json(routeURL).then(async data => {
      let segments = [];
      try {
        const track = await json(routeURL + '/track?detail=full');
        segments = WE.data.extractGeoJsonSegments(track.geometry);
      } catch (error) { /* 静态完整轨迹回退 */ }
      if (!segments.length && fallback) {
        const loaded = await WE.data.ensureTrack(fallback);
        segments = geo.normalizeSegments(loaded?.segments || loaded?.points);
      }
      if (!segments.length) throw new Error('路线轨迹不可用');
      const points = geo.flattenSegments(segments);
      const elevations = points.map(point => point[2]).filter(Number.isFinite);
      return {
        surfaces: [], surfaceTypes: [], highlights: [], tags: [],
        ...fallback, ...data,
        segments, points, previewOnly: false, trackLoaded: true,
        elevation: elevations,
        elevationRange: elevations.length === points.length && elevations.length
          ? [Math.min(...elevations), Math.max(...elevations)]
          : (fallback?.elevationRange || null)
      };
    }).catch(async () => fallback ? WE.data.ensureTrack(fallback).catch(() => fallback) : null);

    routeRequest.then(async r => {
      if (r) {
        const published = sanitizePhotos(r.bannerPhotos);
        const galleryPhotos = published.length
          ? published
          : sanitizePhotos(WE.scenery.select(await WE.scenery.load(), r, { limit: Infinity }));
        r = { ...r, galleryPhotos, bannerPhotos: galleryPhotos.slice(0, 3) };
      }
      if (active) destroy = renderDetail(r);
    }).catch(error => {
      if (active) {
        console.error(error);
        util.$('#app').innerHTML = '<div class="page my-page"><div class="empty-state">路线暂时无法显示</div></div>';
      }
    }).finally(() => clearTimeout(timer));

    return () => { active = false; controller.abort(); clearTimeout(timer); destroy?.(); };
  };

  function renderDetail(r) {
    if (!r) {
      util.$('#app').innerHTML = `<div class="page my-page"><div class="empty-state"><h2>找不到这条路线</h2><a class="btn btn-primary" href="#/search">返回路线库</a></div></div>`;
      return () => {};
    }
    const app = util.$('#app');
    const segs = geo.normalizeSegments(r.segments || r.points);
    const pts = r.points && r.points.length ? r.points : geo.flattenSegments(segs);
    const wp = waypoints(r);
    const official = r.source === 'afcd';
    const fullTrack = WE.data.hasFullTrack(r);
    const gpxUrl = r.downloads?.gpx || (official && r.fileKey && fullTrack ? WE.data.afcdTrackUrl(r.fileKey, 'gpx') : '');
    const kmlUrl = r.downloads?.kml || (official && r.fileKey && fullTrack ? WE.data.afcdTrackUrl(r.fileKey, 'kml') : '');
    let sourceUrl = '';
    try {
      const parsedSourceUrl = new URL(r.sourceUrl || '');
      if (parsedSourceUrl.protocol === 'https:' && (parsedSourceUrl.hostname === '2bulu.com' || parsedSourceUrl.hostname.endsWith('.2bulu.com'))) sourceUrl = parsedSourceUrl.href;
    } catch { /* 非两步路来源链接 */ }
    const saved = WE.storage.favoriteIds().includes(r.id);
    const hasElevation = !!r.elevationRange && pts.length > 1;
    const gallery = photoGallery(r.galleryPhotos);
    const hasReferencePhotos = r.galleryPhotos.some(photo => ['destination', 'region', 'nearby'].includes(photo.locationMatch));
    const gcjStart = geo.wgs2gcj(pts[0][0], pts[0][1]);
    const gcjEnd = geo.wgs2gcj(pts[pts.length - 1][0], pts[pts.length - 1][1]);
    const diffColorVar = r.difficulty === 'unknown' ? 'var(--muted)' : r.difficulty === 'hard' ? 'var(--red-500)' : r.difficulty === 'easy' ? 'var(--green-700)' : 'var(--blue-500)';

    app.innerHTML = `<div class="page detail-page">
      <!-- 杂志级合一页头（取代原双头图堆叠，首屏直接见地图与遥测数据） -->
      <header class="detail-header">
        <div class="detail-header-inner">
          <div class="crumb"><a href="#/search">发现路线</a>${WE.icon('chevron', 12)}<span>${util.esc(r.province)}</span>${WE.icon('chevron', 12)}<span>${util.esc(r.city)}</span></div>
          <div class="detail-title-row">
            <div>
              <h1 class="detail-title">${util.esc(r.name)}</h1>
              <div class="detail-sub">
                ${r.rating == null ? '' : `<span>${WE.icon('star', 13)} <b>${r.rating}</b> <span class="muted">(${r.reviews})</span></span>`}
                <span>${WE.icon('pin', 13)} ${util.esc(r.location)}</span>
                <span>${WE.icon('route', 13)} ${!r.shape ? util.esc(r.tags[0] || '徒步路线') : r.shape === 'loop' ? '环线' : r.shape === 'point' ? '单程穿越' : '往返线'}</span>
                <span class="badge ${official ? 'badge-green' : r.source === 'demo' ? 'badge-orange' : 'badge-blue'}">${official ? '渔护署公开步道' : r.source === 'demo' ? '非实测 · 模拟轨迹' : '导入轨迹'} · WGS-84</span>
              </div>
            </div>
            <div class="detail-hero-actions">
              <button class="btn ${saved ? 'btn-soft' : 'btn-ghost'} btn-sm" type="button" id="btnFav" aria-pressed="${saved}">${WE.icon(saved ? 'heartFill' : 'heart', 15)} ${saved ? '已收藏' : '收藏'}</button>
              <a class="btn btn-ghost btn-sm" href="#/workbench?add=${encodeURIComponent(r.id)}">${WE.icon('layers', 15)} 工作台对比</a>
              <button class="btn btn-ghost btn-sm" type="button" id="btnShareHero">${WE.icon('share', 15)} 分享</button>
            </div>
          </div>
        </div>
      </header>

      ${bentoGallery(r.galleryPhotos)}

      <div class="detail-grid">
        <div class="detail-main">
          <!-- 地图 + 海拔剖面一体化遥测画板 -->
          <section class="panel">
            <div class="panel-head">
              <div>
                <div class="eyebrow">MAP &amp; TELEMETRY</div>
                <h2 class="h2" style="margin-top:3px">路线地图${hasElevation ? '与海拔剖面' : ''}</h2>
              </div>
              <span class="badge ${r.source === 'demo' || !fullTrack ? 'badge-orange' : 'badge-green'}">
                ${!fullTrack ? '仅显示预览' : r.source === 'demo' ? '非实测 · 模拟轨迹' : `${pts.length} 航点${segs.length > 1 ? ` · ${segs.length} 段` : ''}`}
              </span>
            </div>
            ${r.source === 'demo' ? '<div style="padding:0 18px"><div class="sim-banner" role="note"><strong>非实测 / 模拟轨迹</strong>这条路线由程序生成，仅供界面交互演示，不能作为出行、导航或沿途设施依据。</div></div>' : ''}
            <div class="detail-map-wrap">
              <div class="map-canvas" id="detailMap"></div>
              <div class="map-legend" ${r.surfaceTypes.length ? '' : 'hidden'}>
                <div class="legend-title">路面类型 · 分层着色</div>
                <div class="legend-items">${Object.keys(WE.SURFACES).filter(t => r.surfaceTypes.includes(t)).map(t => `<span class="legend-item"><i class="legend-swatch" style="background:${WE.SURFACES[t]}"></i>${t}</span>`).join('')}</div>
              </div>
              <div class="map-zoom-hint">滚动缩放 · 拖动查看</div>
            </div>

            ${hasElevation ? `
            <div class="elev-dock">
              <div class="elev-dock-head">
                <div class="tiny muted">在剖面图滑动指针，上方地图实时同步高亮位置</div>
                <div class="elev-slope-legend">
                  <span><i style="background:#278468"></i>平缓</span>
                  <span><i style="background:#6d9e56"></i>缓坡</span>
                  <span><i style="background:#d96b27"></i>陡坡</span>
                  <span><i style="background:#cf463d"></i>极陡</span>
                </div>
              </div>
              <div class="elev-chart-wrap">
                <svg class="elev-chart" id="elevChart" role="img" aria-label="海拔剖面图"></svg>
                <div class="elev-tip" id="elevTip"></div>
              </div>
              <div class="elev-summary mono-num">
                <div>最高点<b>${Math.round(r.elevationRange[1])} m</b></div>
                <div>最低点<b>${Math.round(r.elevationRange[0])} m</b></div>
                <div>累计爬升<b>${r.gain} m</b></div>
                <div>总里程<b>${r.distance} km</b></div>
              </div>
            </div>` : ''}
          </section>

          ${gallery ? `
          <section class="panel">
            <div class="panel-head">
              <div><div class="eyebrow">GALLERY</div><h2 class="h2" style="margin-top:3px">沿途实景与版权说明</h2></div>
              <div class="photo-gallery-actions">
                <span class="tiny muted">${hasReferencePhotos ? '点击查看大图 · 拍摄关联见图注' : '点击查看大图'}</span>
                <div class="photo-gallery-controls" hidden>
                  <button type="button" class="icon-btn" aria-label="向左查看照片" aria-controls="routePhotoStrip">${WE.icon('chevron', 16)}</button>
                  <button type="button" class="icon-btn" aria-label="向右查看照片" aria-controls="routePhotoStrip">${WE.icon('chevron', 16)}</button>
                </div>
              </div>
            </div>
            <div class="panel-body">${gallery}</div>
          </section>` : ''}

          <section class="panel">
            <div class="panel-body">
              <div class="eyebrow">OVERVIEW</div>
              <h2 class="h2" style="margin:4px 0 10px">路线介绍</h2>
              <div class="section-text"><p>${util.esc(r.desc)}</p></div>
              ${(r.highlights || []).length ? `<div class="feature-list">
                ${r.highlights.map(h => `<div class="feature-item"><span class="feature-ico">${WE.icon('info', 14)}</span><span>${util.esc(h)}</span></div>`).join('')}
              </div>` : ''}
              ${(r.tags || []).length ? `<div class="tag-row">${r.tags.filter(Boolean).map(t => `<span class="badge badge-green"># ${util.esc(t)}</span>`).join('')}</div>` : ''}
            </div>
          </section>
        </div>

        <!-- 右侧三层清晰行动卡 -->
        <aside class="detail-side">
          <section class="panel">
            <div class="panel-body">
              <div class="stat-grid">
                <div class="stat-cell">
                  <div class="stat-label">总里程</div>
                  <div class="stat-value mono-num">${r.distance}<small>km</small></div>
                  ${hasElevation ? miniSpark(r) : ''}
                </div>
                <div class="stat-cell">
                  <div class="stat-label">累计爬升</div>
                  <div class="stat-value mono-num ${r.gain == null ? 'is-empty' : ''}">${r.gain == null ? '未提供' : r.gain + '<small>m</small>'}</div>
                  <div class="difficulty-bar">${[0,1,2,3,4].map(i => `<i class="${i < (r.difficulty === 'unknown' ? 0 : r.difficulty === 'easy' ? 2 : r.difficulty === 'moderate' ? 3 : 5) ? 'on' : ''}"></i>`).join('')}</div>
                </div>
                <div class="stat-cell">
                  <div class="stat-label">预计耗时</div>
                  <div class="stat-value mono-num ${r.duration == null ? 'is-empty' : ''}">${r.duration == null ? '未提供' : util.fmtH(r.duration)}</div>
                </div>
                <div class="stat-cell">
                  <div class="stat-label">难度评级</div>
                  <div class="stat-value" style="font-size:18px;color:${diffColorVar}">${util.esc(r.grade && r.grade !== '未提供' ? r.grade : diffLabel[r.difficulty])}</div>
                </div>
              </div>

              <div class="cta-stack">
                <!-- 第一层：主下载动作 + 多格式精简切换 -->
                ${gpxUrl
                  ? `<a class="btn btn-primary btn-lg btn-block" href="${util.esc(gpxUrl)}" download>${WE.icon('download', 17)} 下载 GPX 轨迹</a>`
                  : `<button class="btn btn-primary btn-lg btn-block" type="button" id="btnGpx" ${fullTrack ? '' : 'disabled'}>${WE.icon('download', 17)} 下载 GPX 轨迹</button>`}
                <div class="download-fmt-pills" aria-label="其他轨迹格式">
                  ${kmlUrl
                    ? `<a href="${util.esc(kmlUrl)}" download>导出 KML</a>`
                    : `<button type="button" id="btnKml" ${fullTrack ? '' : 'disabled'}>导出 KML</button>`}
                  <button type="button" id="btnOffline" ${fullTrack || r.downloads?.geojson ? '' : 'disabled'}>导出 GeoJSON</button>
                </div>

                <!-- 第二层：个人工作流闭环 -->
                <div class="cta-pair">
                  <button class="btn btn-soft btn-block" type="button" id="btnFollow">${WE.icon('route', 16)} 存入轨迹</button>
                  <button class="btn btn-orange btn-block" type="button" id="btnNavigate">${WE.icon('navigate', 16)} 起点导航</button>
                </div>

                ${fullTrack ? '' : '<p class="tiny muted" role="status" style="margin:2px 0 0">完整轨迹暂时无法加载，请刷新页面重试。</p>'}
              </div>
            </div>
          </section>

          <section class="panel">
            <div class="panel-body">
              <div class="eyebrow">WAYPOINTS</div>
              <h3 class="h3" style="margin:4px 0 8px">关键节点</h3>
              <div id="waypointList">
                ${wp.map(w => `<button class="waypoint-btn" type="button" data-wp="${w.idx}">
                  <span class="feature-ico">${WE.icon(w.ico, 14)}</span>
                  <span style="flex:1;min-width:0"><b style="font-size:13px;display:block">${util.esc(w.name)}</b><span class="tiny muted">${util.esc(w.sub)}</span></span>
                </button>`).join('')}
              </div>
            </div>
          </section>

          <section class="panel">
            <div class="panel-body">
              <div class="eyebrow">DATA &amp; LICENSE</div>
              <h3 class="h3" style="margin:4px 0 8px">坐标与数据来源</h3>
              <p class="tiny muted" style="line-height:1.7;margin:0">原始轨迹以 <b>WGS-84</b> 存储，叠加底图前转换为 <b>GCJ-02</b>。导出 GPX / KML / GeoJSON 保持 WGS-84，可直接导入户外手表与 GPS 设备。</p>
              ${official
                ? `<p class="tiny" style="margin:8px 0 0;line-height:1.7">${util.esc(r.credit)} <a href="https://portal.csdi.gov.hk/geoportal/?datasetId=afcd_rcd_1665568199103_4360" target="_blank" rel="noopener noreferrer" style="color:var(--green-700);text-decoration:underline">原始数据</a> · <a href="https://portal.csdi.gov.hk/csdi-webpage/doc/TNC" target="_blank" rel="noopener noreferrer" style="color:var(--green-700);text-decoration:underline">使用条款</a>。官方图层为二维线路，未提供实测海拔与用时。</p>`
                : r.credit
                  ? `<p class="tiny" style="margin:8px 0 0;line-height:1.7">${util.esc(r.credit)}${sourceUrl ? ` · <a href="${util.esc(sourceUrl)}" target="_blank" rel="noopener noreferrer" style="color:var(--green-700);text-decoration:underline">来源页面</a>` : ''}</p>`
                  : ''}
            </div>
          </section>
        </aside>
      </div>
    </div>`;

    /* 绑定全屏照片灯箱（支持点击和回车） */
    util.$$('[data-lightbox]', app).forEach(el => {
      const open = () => WE.lightbox(r.galleryPhotos, Number(el.dataset.lightbox) || 0);
      el.addEventListener('click', open);
      el.addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); open(); } });
    });

    const destroyGallery = bindPhotoGallery();

    map = WE.map.create(util.$('#detailMap'), { center: [pts[0][0], pts[0][1]], zoom: 12 });
    map.setTracks([{ segments: segs, surfaces: r.surfaces, width: 6 }]);
    map.focus(segs);

    let destroyElev = null;
    if (hasElevation) {
      destroyElev = drawElevation(util.$('#elevChart'), util.$('#elevTip'), r, idx => {
        if (idx == null) map.clearHighlight(); else map.highlight(pts, idx);
      });
    }

    util.$$('[data-wp]').forEach(b => b.addEventListener('click', () => {
      const idx = +b.dataset.wp;
      if (chart) chart.moveTo(idx); else map.highlight(pts, idx);
      WE.toast('已定位到关键节点');
    }));

    util.$('#btnGpx')?.addEventListener('click', () => {
      if (!fullTrack) return;
      util.download(geo.buildGPX(segs, r.name, `${r.source === 'demo' ? '模拟轨迹，仅作演示。' : ''}${r.location} · ${r.distance}km / 爬升${r.gain == null ? '未提供' : r.gain + 'm'}`), r.name.replace(/[\\/:*?"<>|·\s]+/g, '_') + '.gpx', 'application/gpx+xml');
      WE.toast('GPX 已导出（WGS-84 坐标）');
    });
    util.$('#btnKml')?.addEventListener('click', () => {
      if (!fullTrack) return;
      util.download(geo.buildKML(segs, r.name, `${r.location} · ${r.distance}km / 爬升${r.gain == null ? '未提供' : r.gain + 'm'}`), r.name.replace(/[\\/:*?"<>|·\s]+/g, '_') + '.kml', 'application/vnd.google-earth.kml+xml');
      WE.toast('KML 已导出（WGS-84 坐标）');
    });
    util.$('#btnOffline')?.addEventListener('click', () => {
      if (r.downloads?.geojson) {
        location.assign(r.downloads.geojson);
        return;
      }
      if (!fullTrack) return;
      const geometry = segs.length > 1
        ? { type: 'MultiLineString', coordinates: segs }
        : { type: 'LineString', coordinates: segs[0] };
      const fc = { type: 'FeatureCollection', features: [{ type: 'Feature', properties: { name: r.name, credit: r.credit, source: r.source, sourceUrl: r.sourceUrl, distance: r.distance, gain: r.gain, crs: 'WGS-84' }, geometry }] };
      util.download(JSON.stringify(fc), r.name.replace(/[\\/:*?"<>|·\s]+/g, '_') + '_offline.geojson', 'application/geo+json');
      WE.toast('GeoJSON 已导出（WGS-84 坐标）');
    });
    util.$('#btnFollow').addEventListener('click', () => {
      const list = WE.storage.read();
      if (!list.some(t => t.routeId === r.id || t.id === r.id || t.id === 'follow_' + r.id)) {
        const savedOk = WE.storage.add({
          id: 'follow_' + r.id, routeId: r.id, name: r.name + ' · 我的副本', city: r.city,
          distance: r.distance, gain: r.gain, credit: r.credit || (r.source === 'demo' ? '模拟轨迹，仅作演示。' : undefined),
          date: Date.now(), source: 'follow'
        });
        if (savedOk === false) return;
      }
      WE.toast('已存入「我的轨迹」');
      setTimeout(() => { location.hash = '#/my-tracks'; }, 500);
    });
    util.$('#btnNavigate').addEventListener('click', () => {
      const startCoordStr = `${gcjStart[1].toFixed(6)}, ${gcjStart[0].toFixed(6)}`;
      const amapUrl = `https://uri.amap.com/marker?position=${gcjStart[0].toFixed(6)},${gcjStart[1].toFixed(6)}&name=${encodeURIComponent(r.start || r.name)}`;
      const tmapUrl = `https://map.qq.com/?c=${gcjStart[1].toFixed(6)},${gcjStart[0].toFixed(6)}&z=15`;
      WE.modal({
        title: '起点导航与坐标',
        body: `<div class="section-text" style="font-size:13px">
          <p>该轨迹包含 <b class="mono-num">${pts.length}</b> 个航点。以下坐标已转为 <b>GCJ-02</b>，可直接唤起国内地图导航至起点。</p>
          <div class="stat-grid" style="margin-top:12px">
            <div class="stat-cell">
              <div class="stat-label">${util.esc(r.start ? '起点 · ' + r.start : '起点 · GCJ-02')}</div>
              <div class="tiny mono-num" style="font-weight:700;margin-top:3px">${startCoordStr}</div>
            </div>
            <div class="stat-cell">
              <div class="stat-label">${util.esc(r.end ? '终点 · ' + r.end : '终点 · GCJ-02')}</div>
              <div class="tiny mono-num" style="font-weight:700;margin-top:3px">${gcjEnd[1].toFixed(6)}, ${gcjEnd[0].toFixed(6)}</div>
            </div>
          </div>
          <div style="margin-top:12px;display:flex;gap:8px;flex-wrap:wrap">
            <button class="btn btn-soft btn-sm" type="button" id="copyStartCoord">复制起点坐标 (GCJ-02)</button>
          </div>
        </div>`,
        foot: `<button class="btn btn-ghost" type="button" data-close>关闭</button>
          <a class="btn btn-ghost" target="_blank" rel="noopener noreferrer" href="${util.esc(amapUrl)}">打开高德地图</a>
          <a class="btn btn-primary" target="_blank" rel="noopener noreferrer" href="${util.esc(tmapUrl)}">打开腾讯地图</a>`,
        onMount(root) {
          util.$('#copyStartCoord', root)?.addEventListener('click', async () => {
            try { await navigator.clipboard.writeText(startCoordStr); WE.toast('已复制起点 GCJ-02 坐标'); }
            catch { WE.toast('复制失败，请手动选中复制'); }
          });
        }
      });
    });
    util.$('#btnFav').addEventListener('click', e => {
      try {
        const active = WE.storage.toggleFavorite(r.id);
        if (active === null) return;
        e.currentTarget.classList.toggle('btn-soft', active);
        e.currentTarget.classList.toggle('btn-ghost', !active);
        e.currentTarget.setAttribute('aria-pressed', active ? 'true' : 'false');
        e.currentTarget.innerHTML = WE.icon(active ? 'heartFill' : 'heart', 15) + (active ? ' 已收藏' : ' 收藏');
        WE.toast(active ? '已收藏该路线' : '已取消收藏');
      } catch { WE.toast('收藏未保存，浏览器存储不可用'); }
    });
    util.$('#btnShareHero').addEventListener('click', async () => {
      try {
        await navigator.clipboard.writeText(location.href);
        WE.toast('已复制这条路线的链接');
      } catch {
        WE.modal({
          title: '分享这条路线',
          body: `<input class="field-input" readonly value="${util.esc(location.href)}" aria-label="路线链接"/>`,
          onMount(root) { root.querySelector('input').select(); }
        });
      }
    });

    return function destroy() {
      destroyGallery?.();
      destroyElev?.();
      if (map) { map.destroy(); map = null; }
      chart = null;
    };
  }

})(window);
