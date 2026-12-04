/* ============================================================
   page-detail.js — 路线详情页
   地图 / 参数卡 / 海拔剖面（双向联动）/ 照片 / GPX / 导航
   ============================================================ */
(function (global) {
  'use strict';
  const WE = global.WE, util = WE.util, geo = WE.geo;

  const diffLabel = { easy: '轻松', moderate: '适中', hard: '困难' };
  let map = null, route = null, chart = null;

  /* -------- 海拔剖面（色块区分陡缓段 + 地图联动） -------- */
  function drawElevation(el, tipEl, r, onHover) {
    const W = Math.max(el.clientWidth || 800, 320), H = 168;
    const pad = { l: 42, r: 14, t: 14, b: 24 };
    const pts = r.points, n = pts.length;
    const cum = [0];
    for (let i = 1; i < n; i++) cum.push(cum[i - 1] + geo.haversine(pts[i - 1], pts[i]));
    const total = cum[n - 1] || 1;
    const minE = r.elevationRange[0] - 20, maxE = r.elevationRange[1] + 20;
    const X = i => pad.l + (cum[i] / total) * (W - pad.l - pad.r);
    const Y = e => H - pad.b - ((e - minE) / (maxE - minE)) * (H - pad.t - pad.b);

    let bands = '', segs = '', area = `M${X(0)} ${H - pad.b}`;
    for (let i = 0; i < n; i++) {
      const x = X(i), y = Y(pts[i][2]);
      area += ` L${x.toFixed(1)} ${y.toFixed(1)}`;
      if (i) {
        const distKm = (cum[i] - cum[i - 1]) / 1000;
        const slope = distKm > 0 ? (pts[i][2] - pts[i - 1][2]) / distKm : 0;
        const up = slope > 0 ? slope : 0;
        const color = up > 220 ? '#e2584e' : up > 110 ? '#ed8b3c' : up > 40 ? '#7bb45e' : '#4db894';
        bands += `<rect x="${X(i - 1).toFixed(1)}" y="${pad.t}" width="${Math.max(1, x - X(i - 1)).toFixed(1)}" height="${H - pad.t - pad.b}" fill="${color}" opacity=".10"/>`;
        segs += `<line x1="${X(i - 1).toFixed(1)}" y1="${Y(pts[i - 1][2]).toFixed(1)}" x2="${x.toFixed(1)}" y2="${y.toFixed(1)}" stroke="${color}" stroke-width="2.6" stroke-linecap="round"/>`;
      }
    }
    area += ` L${X(n - 1)} ${H - pad.b} Z`;

    const grid = [0, .25, .5, .75, 1].map(f => {
      const e = minE + (maxE - minE) * f, y = Y(e);
      return `<line x1="${pad.l}" y1="${y.toFixed(1)}" x2="${W - pad.r}" y2="${y.toFixed(1)}" stroke="#e8eeea" stroke-width="1"/>
              <text x="${pad.l - 7}" y="${(y + 3.5).toFixed(1)}" text-anchor="end" font-size="10" fill="#9daaa3">${Math.round(e)}</text>`;
    }).join('');

    el.setAttribute('viewBox', `0 0 ${W} ${H}`);
    el.style.height = H + 'px';
    el.innerHTML = `<rect x="0" y="0" width="${W}" height="${H}" fill="#fff"/>
      ${bands}${grid}
      <path d="${area}" fill="#2e9e7b" opacity=".09"/>
      ${segs}
      <path d="M${X(0)} ${H - pad.b} L${X(n - 1)} ${H - pad.b}" stroke="#d8e2db" stroke-width="1"/>
      <line id="elevCursor" x1="0" y1="${pad.t}" x2="0" y2="${H - pad.b}" stroke="#17241f" stroke-width="1" stroke-dasharray="3 3" opacity="0"/>
      <circle id="elevDot" cx="0" cy="0" r="5" fill="#e2584e" stroke="#fff" stroke-width="2" opacity="0"/>`;

    const cursor = el.querySelector('#elevCursor'), dot = el.querySelector('#elevDot');
    function move(clientX) {
      const box = el.getBoundingClientRect();
      const sx = (clientX - box.left) / box.width * W;
      let best = 0, bd = Infinity;
      for (let i = 0; i < n; i++) { const d = Math.abs(X(i) - sx); if (d < bd) { bd = d; best = i; } }
      const x = X(best), y = Y(pts[best][2]);
      cursor.setAttribute('x1', x); cursor.setAttribute('x2', x); cursor.setAttribute('opacity', '1');
      dot.setAttribute('cx', x); dot.setAttribute('cy', y); dot.setAttribute('opacity', '1');
      const km = (cum[best] / 1000).toFixed(1);
      const prevE = best ? pts[best - 1][2] : pts[0][2];
      const dkm = best ? (cum[best] - cum[best - 1]) / 1000 : 1;
      const slope = dkm > 0 ? Math.round((pts[best][2] - prevE) / dkm) : 0;
      tipEl.innerHTML = `<b>${km} km</b> · 海拔 <b>${Math.round(pts[best][2])} m</b><br/>坡度 ${slope > 0 ? '+' : ''}${slope} m/km`;
      tipEl.style.left = util.clamp(x / W * 100, 12, 88) + '%';
      tipEl.style.top = (y / H * 100) + '%';
      tipEl.classList.add('show');
      onHover(best);
    }
    function leave() {
      cursor.setAttribute('opacity', '0'); dot.setAttribute('opacity', '0');
      tipEl.classList.remove('show'); onHover(null);
    }
    el.addEventListener('mousemove', e => move(e.clientX));
    el.addEventListener('mouseleave', leave);
    el.addEventListener('touchstart', e => move(e.touches[0].clientX), { passive: true });
    el.addEventListener('touchmove', e => move(e.touches[0].clientX), { passive: true });
    el.addEventListener('touchend', leave);

    chart = { moveTo(index) {
      const x = X(index), y = Y(pts[index][2]);
      move(el.getBoundingClientRect().left + x / W * el.getBoundingClientRect().width);
    } };
  }

  function miniSpark(r) {
    const e = r.elevation, n = e.length, W = 140, H = 30;
    let d = '';
    for (let i = 0; i < n; i += 4) d += (i ? ' L' : 'M') + (i / (n - 1) * W).toFixed(1) + ' ' + (H - (e[i] - r.elevationRange[0]) / (r.elevationRange[1] - r.elevationRange[0] + 1) * H).toFixed(1);
    return `<svg class="spark" viewBox="0 0 ${W} ${H}" style="width:100%;height:30px"><path d="${d}" fill="none" stroke="#2e9e7b" stroke-width="2" stroke-linejoin="round"/></svg>`;
  }

  function waypoints(r) {
    const n = r.points.length;
    return [
      { name: r.source === 'demo' ? '起点（模拟）' : '线路首点', sub: r.location, idx: 0, ico: 'flag' },
      { name: r.source === 'demo' ? '终点（模拟）' : '线路末点', sub: r.location, idx: Math.max(0, n - 1), ico: 'flag' }
    ];
  }

  function galleryURL(value) {
    try {
      const url = new URL(value, location.href);
      if (url.origin === location.origin || (url.protocol === 'https:' && !url.username && !url.password)) return url.href;
    } catch { /* 无效图片链接 */ }
    return '';
  }

  function photoBanner(photos) {
    const slides = (photos || []).flatMap(photo => {
      const variants = (photo.variants || []).map(v => ({ ...v, url: galleryURL(v.url) })).filter(v => v.url);
      return variants.length ? [{ ...photo, variants }] : [];
    });
    if (!slides.length) return '';
    return `<section class="route-banner" aria-label="路线风景">
      <div class="route-banner-slides" tabindex="0" aria-label="风景照片，使用方向键切换">
        ${slides.map((photo, i) => {
          const image = photo.variants.at(-1);
          const srcset = photo.variants.map(v => v.url + ' ' + v.width + 'w').join(', ');
          return `<figure>
            <img src="${util.esc(image.url)}" srcset="${util.esc(srcset)}" sizes="100vw"
              width="${image.width}" height="${image.height}" alt="${util.esc(photo.alt)}"
              ${i ? 'loading="lazy"' : 'fetchpriority="high"'} />
            <figcaption>
              <strong>${util.esc(photo.caption)}</strong>
              <span>摄影 ${util.esc(photo.author)} · <a href="${util.esc(galleryURL(photo.sourceUrl))}" target="_blank" rel="noopener">原图</a>
              · <a href="${util.esc(galleryURL(photo.licenseUrl))}" target="_blank" rel="noopener">许可</a>
              ${photo.changes ? ' · ' + util.esc(photo.changes) : ''}</span>
            </figcaption>
          </figure>`;
        }).join('')}
      </div>
      ${slides.length > 1 ? `<button type="button" class="route-banner-prev" aria-label="上一张">${WE.icon('chevron', 20)}</button>
        <button type="button" class="route-banner-next" aria-label="下一张">${WE.icon('chevron', 20)}</button>` : ''}
    </section>`;
  }

  function photoGallery(photos) {
    const cards = (photos || []).flatMap(photo => {
      const variants = (photo.variants || []).map(v => ({ ...v, url: galleryURL(v.url) })).filter(v => v.url);
      if (!variants.length) return [];
      const image = variants.at(-1);
      const srcset = variants.map(v => v.url + ' ' + v.width + 'w').join(', ');
      const sourceUrl = galleryURL(photo.sourceUrl), licenseUrl = galleryURL(photo.licenseUrl);
      const credit = `摄影 ${util.esc(photo.author || '作者见原图页')}` +
        (sourceUrl ? ` · <a href="${util.esc(sourceUrl)}" target="_blank" rel="noopener noreferrer">原图与来源</a>` : '') +
        (licenseUrl ? ` · <a href="${util.esc(licenseUrl)}" target="_blank" rel="noopener noreferrer">${util.esc(photo.licenseName || '许可')}</a>` : '');
      return `<figure class="photo-tile">
        <div class="photo-tile-media"><img src="${util.esc(image.url)}" srcset="${util.esc(srcset)}" sizes="(max-width: 760px) 48vw, 28vw"
          width="${image.width}" height="${image.height}" alt="${util.esc(photo.alt || photo.place)}" loading="lazy" decoding="async" /></div>
        <figcaption class="cap"><strong>${util.esc(photo.caption || photo.place)}</strong><span>${credit}${photo.changes ? ' · ' + util.esc(photo.changes) : ''}</span></figcaption>
      </figure>`;
    });
    if (!cards.length) return '';
    return `<div class="photo-strip" id="routePhotoStrip" role="region" aria-label="沿途照片卡片">${cards.join('')}</div>`;
  }

  function bindPhotoGallery() {
    const strip = util.$('#routePhotoStrip');
    if (!strip || strip.children.length < 3) return;
    const controls = util.$('.photo-gallery-controls');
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
        behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth'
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

  function bindPhotoBanner() {
    const slides = util.$('.route-banner-slides');
    if (!slides || slides.children.length < 2) return;
    function move(step) {
      const current = Math.round(slides.scrollLeft / slides.clientWidth);
      const next = (current + step + slides.children.length) % slides.children.length;
      slides.scrollTo({ left: next * slides.clientWidth, behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth' });
    }
    util.$('.route-banner-prev').onclick = () => move(-1);
    util.$('.route-banner-next').onclick = () => move(1);
    slides.addEventListener('keydown', e => {
      if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
      e.preventDefault();
      move(e.key === 'ArrowLeft' ? -1 : 1);
    });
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
      let points = null;
      try {
        const track = await json(routeURL + '/track?detail=full');
        if (track.geometry?.type === 'MultiLineString' && track.geometry.coordinates.length === 1) {
          points = track.geometry.coordinates[0];
        } else if (track.geometry?.type === 'LineString') {
          points = track.geometry.coordinates;
        }
      } catch (error) {
        /* 下面走静态完整轨迹回退 */
      }
      if ((!points || points.length < 2) && fallback) {
        const loaded = await WE.data.ensureTrack(fallback);
        points = loaded?.points;
      }
      if (!points?.length) throw new Error('路线轨迹不可用');
      return { surfaces: [], surfaceTypes: [], highlights: [], tags: [], ...fallback, ...data,
        points, previewOnly: false, trackLoaded: true, elevation: points.map(point => point[2]) };
    }).catch(async () => fallback ? WE.data.ensureTrack(fallback).catch(() => fallback) : null);
    routeRequest.then(async r => {
      if (r) {
        const published = r.bannerPhotos || [];
        const galleryPhotos = published.length
          ? published
          : WE.scenery.select(await WE.scenery.load(), r, { limit: Infinity });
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
      return;
    }
    route = r;
    const app = util.$('#app');
    const wp = waypoints(r);
    const official = r.source === 'afcd';
    const fullTrack = WE.data.hasFullTrack(r);
    const gpxUrl = r.downloads?.gpx || (official && r.fileKey && fullTrack ? WE.data.afcdTrackUrl(r.fileKey, 'gpx') : '');
    const kmlUrl = r.downloads?.kml || (official && r.fileKey && fullTrack ? WE.data.afcdTrackUrl(r.fileKey, 'kml') : '');
    let sourceUrl = '';
    try {
      const parsedSourceUrl = new URL(r.sourceUrl || '');
      if (parsedSourceUrl.protocol === 'https:' && (parsedSourceUrl.hostname === '2bulu.com' || parsedSourceUrl.hostname.endsWith('.2bulu.com'))) sourceUrl = parsedSourceUrl.href;
    } catch { /* Ignore invalid or non-2bulu source links. */ }
    const saved = WE.storage.favoriteIds().includes(r.id);
    const hasElevation = !!r.elevationRange;
    const gallery = photoGallery(r.galleryPhotos);
    const hasReferencePhotos = r.galleryPhotos.some(photo => ['destination', 'region', 'nearby'].includes(photo.locationMatch));
    const gcjStart = geo.wgs2gcj(r.points[0][0], r.points[0][1]);
    const gcjEnd = geo.wgs2gcj(r.points[r.points.length - 1][0], r.points[r.points.length - 1][1]);

    app.innerHTML = `<div class="page detail-page">
      ${photoBanner(r.bannerPhotos)}
      <div class="detail-hero">
        <div class="detail-hero-inner">
          <div class="crumb"><a href="#/search">路线库</a>${WE.icon('chevron', 12)}<span>${util.esc(r.province)}</span>${WE.icon('chevron', 12)}<span>${util.esc(r.city)}</span></div>
          <div class="detail-title-row">
            <div>
              <h1 class="detail-title">${util.esc(r.name)}</h1>
              <div class="detail-sub">
                ${r.rating == null ? '' : `<span>${WE.icon('star', 14)} <b>${r.rating}</b> (${r.reviews} 人评价)</span>`}
                <span>${WE.icon('pin', 14)} ${util.esc(r.location)}</span>
                <span>${WE.icon('route', 14)} ${!r.shape ? util.esc(r.tags[0]) : r.shape === 'loop' ? '环线' : r.shape === 'point' ? '单程穿越' : '往返线'}</span>
                <span class="badge badge-outline" style="background:rgba(255,255,255,.12);border-color:rgba(255,255,255,.3);color:#fff">${official ? '渔护署公开步道' : r.source === 'demo' ? '非实测 · 模拟轨迹' : '导入轨迹'} · WGS-84</span>
              </div>
            </div>
            <div class="detail-hero-actions">
              <button class="btn btn-ghost ${saved ? 'btn-soft' : ''}" id="btnFav" aria-pressed="${saved}">${WE.icon('heart', 16)} ${saved ? '已收藏' : '收藏'}</button>
              <button class="btn btn-ghost" id="btnShareHero">${WE.icon('share', 16)} 分享</button>
            </div>
          </div>
        </div>
      </div>

      <div class="detail-grid">
        <div class="detail-main">
          <!-- 地图 -->
          <section class="panel">
            <div class="panel-head"><div><div class="eyebrow">MAP</div><h2 class="h2" style="margin-top:4px">路线地图</h2></div><span class="badge ${r.source === 'demo' || !fullTrack ? 'badge-orange' : 'badge-green'}">${!fullTrack ? '仅显示预览' : r.source === 'demo' ? '非实测 · 模拟轨迹' : '可下载轨迹'}</span></div>
            ${r.source === 'demo' ? '<div class="sim-banner" role="note"><strong>非实测 / 模拟轨迹</strong>这条路线由程序生成，仅供界面交互演示，不能作为出行、导航或沿途设施依据。</div>' : ''}
            <div class="detail-map-wrap" style="margin-top:14px">
              <div class="map-canvas" id="detailMap"></div>
              <div class="map-legend" ${r.surfaceTypes.length ? '' : 'hidden'}>
                <div class="legend-title">路面类型 · komoot 分层</div>
                <div class="legend-items">${Object.keys(WE.SURFACES).filter(t => r.surfaceTypes.indexOf(t) >= 0).map(t => `<span class="legend-item"><i class="legend-swatch" style="background:${WE.SURFACES[t]}"></i>${t}</span>`).join('')}</div>
              </div>
              <div class="map-zoom-hint">滚动缩放 · 拖动查看</div>
            </div>
          </section>

          ${hasElevation ? `
          <section class="panel">
            <div class="panel-head"><div><div class="eyebrow">ELEVATION</div><h2 class="h2" style="margin-top:4px">海拔剖面</h2></div><div class="tiny muted">划到曲线任意点，地图同步高亮</div></div>
            <div class="panel-body">
              <div class="elev-chart-wrap">
                <svg class="elev-chart" id="elevChart" role="img" aria-label="海拔剖面图"></svg>
                <div class="elev-tip" id="elevTip"></div>
              </div>
              <div class="elev-summary">
                <div>最高点<b>${Math.round(r.elevationRange[1])} m</b></div>
                <div>最低点<b>${Math.round(r.elevationRange[0])} m</b></div>
                <div>累计爬升<b>${r.gain} m</b></div>
                <div>总里程<b>${r.distance} km</b></div>
              </div>
            </div>
          </section>

          ` : ''}
          ${gallery ? `
          <section class="panel">
            <div class="panel-head"><div><div class="eyebrow">GALLERY</div><h2 class="h2" style="margin-top:4px">沿途照片</h2></div>
              <div class="photo-gallery-actions">
                <span class="tiny muted">${hasReferencePhotos ? '路线关联与拍摄地点见图注' : '拍摄地点见图注'}</span>
                <div class="photo-gallery-controls" hidden>
                  <button type="button" class="icon-btn" aria-label="向左查看照片" aria-controls="routePhotoStrip">${WE.icon('chevron', 16)}</button>
                  <button type="button" class="icon-btn" aria-label="向右查看照片" aria-controls="routePhotoStrip">${WE.icon('chevron', 16)}</button>
                </div>
              </div>
            </div>
            <div class="panel-body">${gallery}</div>
          </section>

          ` : ''}
          <section class="panel">
            <div class="panel-body">
              <div class="eyebrow">OVERVIEW</div>
              <h2 class="h2" style="margin:6px 0 12px">路线介绍</h2>
              <div class="section-text"><p>${util.esc(r.desc)}</p></div>
              <div class="feature-list">
                ${(r.highlights || []).map(h => `<div class="feature-item"><span class="feature-ico">${WE.icon('info', 14)}</span><span>${util.esc(h)}</span></div>`).join('')}
              </div>
              <div class="tag-row">${r.tags.map(t => `<span class="badge badge-green"># ${util.esc(t)}</span>`).join('')}</div>
            </div>
          </section>
        </div>

        <!-- 右侧参数卡 -->
        <aside class="detail-side">
          <section class="panel">
            <div class="panel-body">
              <div class="stat-grid">
                <div class="stat-cell"><div class="stat-label">距离</div><div class="stat-value mono-num">${r.distance}<small>km</small></div>${hasElevation ? miniSpark(r) : ''}</div>
                <div class="stat-cell"><div class="stat-label">累计爬升</div><div class="stat-value mono-num">${r.gain == null ? '未提供' : r.gain + '<small>m</small>'}</div><div class="difficulty-bar">${[0,1,2,3,4].map(i => `<i class="${i < (r.difficulty === 'unknown' ? 0 : r.difficulty === 'easy' ? 2 : r.difficulty === 'moderate' ? 3 : 5) ? 'on' : ''}"></i>`).join('')}</div></div>
                <div class="stat-cell"><div class="stat-label">预计耗时</div><div class="stat-value mono-num">${r.duration == null ? '未提供' : util.fmtH(r.duration)}</div></div>
                <div class="stat-cell"><div class="stat-label">难度</div><div class="stat-value" style="font-size:18px;color:${r.difficulty === 'unknown' ? 'var(--ink-500)' : r.difficulty === 'hard' ? 'var(--red-500)' : r.difficulty === 'easy' ? 'var(--green-600)' : 'var(--blue-500)'}">${util.esc(r.grade || diffLabel[r.difficulty])}</div></div>
              </div>
              <div style="display:flex;flex-direction:column;gap:9px;margin-top:16px">
                <button class="btn btn-orange btn-lg btn-block" id="btnNavigate">${WE.icon('navigate', 18)} 在地图中查看起点</button>
                <button class="btn btn-primary btn-block" id="btnFollow">${WE.icon('route', 17)} 存入我的轨迹</button>
                ${gpxUrl ? `<a class="btn btn-ghost btn-block" href="${util.esc(gpxUrl)}" download>下载 GPX</a>` : `<button class="btn btn-ghost btn-block" id="btnGpx" ${fullTrack ? '' : 'disabled'}>${WE.icon('download', 16)} 下载 GPX</button>`}
                ${kmlUrl ? `<a class="btn btn-ghost btn-block" href="${util.esc(kmlUrl)}" download>下载 KML</a>` : `<button class="btn btn-ghost btn-block" id="btnKml" ${fullTrack ? '' : 'disabled'}>${WE.icon('download', 16)} 下载 KML</button>`}
                <button class="btn btn-ghost btn-block" id="btnOffline" ${fullTrack || r.downloads?.geojson ? '' : 'disabled'}>${WE.icon('layers', 16)} 下载 GeoJSON</button>
                ${fullTrack ? '' : '<p class="tiny muted" role="status">完整轨迹暂时无法加载。请刷新页面重试。</p>'}
              </div>
            </div>
          </section>

          <section class="panel">
            <div class="panel-body">
              <div class="eyebrow">WAYPOINTS</div><h3 class="h3" style="margin:5px 0 10px">沿途节点</h3>
              <div id="waypointList">
                ${wp.map((w, i) => `<button class="check-row" data-wp="${w.idx}" style="width:100%;text-align:left;border-radius:8px;padding:8px 6px">
                  <span class="feature-ico">${WE.icon(w.ico, 14)}</span>
                  <span style="flex:1"><b style="font-size:12.5px">${w.name}</b><br/><span class="tiny muted">${w.sub}</span></span>
                </button>`).join('')}
              </div>
            </div>
          </section>

          <section class="panel">
            <div class="panel-body">
              <div class="eyebrow">DATA NOTE</div><h3 class="h3" style="margin:5px 0 8px">坐标与授权</h3>
              <p class="tiny muted" style="line-height:1.7;margin:0">原始轨迹以 <b>WGS-84</b> 存储，叠加快照前转换为 <b>GCJ-02</b>。导出 GPX 保持 WGS-84，可直接导入 GPS 设备。</p>
              ${official ? `<p class="tiny">${util.esc(r.credit)} <a href="https://portal.csdi.gov.hk/geoportal/?datasetId=afcd_rcd_1665568199103_4360">原始数据</a> · <a href="https://portal.csdi.gov.hk/csdi-webpage/doc/TNC">使用条款</a>。此图层提供平面线路，未提供海拔和爬升。</p>` : r.credit ? `<p class="tiny">${util.esc(r.credit)}${sourceUrl ? ` · <a href="${util.esc(sourceUrl)}" target="_blank" rel="noopener noreferrer">来源页面</a>` : ''}</p>` : ''}
            </div>
          </section>
        </aside>
      </div>
    </div>`;

    bindPhotoBanner();
    const destroyGallery = bindPhotoGallery();
    map = WE.map.create(util.$('#detailMap'), { center: [r.points[0][0], r.points[0][1]], zoom: 12 });
    map.setTracks([{ points: r.points, surfaces: r.surfaces, width: 6 }]);
    map.focus(r.points);

    if (hasElevation) drawElevation(util.$('#elevChart'), util.$('#elevTip'), r, idx => {
      if (idx == null) map.clearHighlight(); else map.highlight(r.points, idx);
    });

    util.$$('[data-wp]').forEach(b => b.addEventListener('click', () => {
      const idx = +b.dataset.wp;
      if (chart) chart.moveTo(idx); else map.highlight(r.points, idx);
      WE.toast('已定位到沿途节点');
    }));

    util.$('#btnGpx')?.addEventListener('click', () => {
      if (!fullTrack) return;
      util.download(geo.buildGPX(r.points, r.name, `${r.source === 'demo' ? '模拟轨迹，仅作演示。' : ''}${r.location} · ${r.distance}km / 爬升${r.gain == null ? '未提供' : r.gain + 'm'}`), r.name.replace(/[\\/:*?"<>|·\s]+/g, '_') + '.gpx', 'application/gpx+xml');
      WE.toast('GPX 已导出（WGS-84 坐标）');
    });
    util.$('#btnKml')?.addEventListener('click', () => {
      if (!fullTrack) return;
      util.download(geo.buildKML(r.points, r.name, `${r.location} · ${r.distance}km / 爬升${r.gain == null ? '未提供' : r.gain + 'm'}`), r.name.replace(/[\\/:*?"<>|·\s]+/g, '_') + '.kml', 'application/vnd.google-earth.kml+xml');
      WE.toast('KML 已导出（WGS-84 坐标）');
    });
    util.$('#btnOffline').addEventListener('click', () => {
      if (r.downloads?.geojson) {
        location.assign(r.downloads.geojson);
        return;
      }
      if (!fullTrack) return;
      const fc = { type: 'FeatureCollection', features: [{ type: 'Feature', properties: { name: r.name, credit: r.credit, source: r.source, sourceUrl: r.sourceUrl, distance: r.distance, gain: r.gain, crs: 'WGS-84' }, geometry: { type: 'LineString', coordinates: r.points } }] };
      util.download(JSON.stringify(fc), r.name.replace(/[\\/:*?"<>|·\s]+/g, '_') + '_offline.geojson', 'application/geo+json');
      WE.toast('离线数据包已生成（GeoJSON）');
    });
    util.$('#btnFollow').addEventListener('click', () => {
      const list = WE.storage.read();
      if (!list.some(t => t.routeId === r.id || t.id === r.id || t.id === 'follow_' + r.id)) {
        const saved = WE.storage.add({
          id: 'follow_' + r.id, routeId: r.id, name: r.name + ' · 我的副本', city: r.city,
          distance: r.distance, gain: r.gain, credit: r.credit || (r.source === 'demo' ? '模拟轨迹，仅作演示。' : undefined),
          date: Date.now(), source: 'follow'
        });
        if (saved === false) return;
      }
      WE.toast('已存入「我的轨迹」');
      setTimeout(() => { location.hash = '#/my-tracks'; }, 600);
    });
    util.$('#btnNavigate').addEventListener('click', () => {
      WE.modal({
        title: '在地图中查看起点',
        body: `<div class="section-text" style="font-size:13px">
          <p>这条轨迹包含 <b>${r.points.length}</b> 个航点。将下方坐标粘贴到腾讯地图或高德地图，可查看对应位置。</p>
          <div class="stat-grid" style="margin-top:12px">
            <div class="stat-cell"><div class="stat-label">起点 · GCJ-02</div><div class="tiny mono-num" style="font-weight:700">${gcjStart[1].toFixed(6)}, ${gcjStart[0].toFixed(6)}</div></div>
            <div class="stat-cell"><div class="stat-label">终点 · GCJ-02</div><div class="tiny mono-num" style="font-weight:700">${gcjEnd[1].toFixed(6)}, ${gcjEnd[0].toFixed(6)}</div></div>
          </div>
          <p class="tiny muted" style="margin-top:12px">原始轨迹保持 WGS-84，仅在展示与唤起地图时转换为 GCJ-02，避免位置偏移。</p>
        </div>`,
        foot: `<button class="btn btn-ghost" data-close>取消</button><a class="btn btn-primary" target="_blank" rel="noopener" href="https://map.qq.com/?c=${gcjStart[1].toFixed(6)},${gcjStart[0].toFixed(6)}&z=15">打开腾讯地图</a>`
      });
    });
    util.$('#btnFav').addEventListener('click', e => {
      try {
        const active = WE.storage.toggleFavorite(r.id);
        if (active === null) return;
        e.currentTarget.classList.toggle('btn-soft', active);
        e.currentTarget.setAttribute('aria-pressed', active);
        e.currentTarget.innerHTML = WE.icon('heart', 16) + (active ? ' 已收藏' : ' 收藏');
      } catch { WE.toast('收藏未保存，浏览器存储不可用'); }
    });
    util.$('#btnShareHero').addEventListener('click', async () => {
      try {
        await navigator.clipboard.writeText(location.href);
        WE.toast('已复制这条路线的链接');
      } catch {
        WE.modal({ title: '分享这条路线', body: `<input class="field-input" readonly value="${util.esc(location.href)}" aria-label="路线链接"/>`,
          onMount(root) { root.querySelector('input').select(); } });
      }
    });

    return function destroy() { destroyGallery?.(); if (map) { map.destroy(); map = null; } chart = null; };
  }

})(window);
