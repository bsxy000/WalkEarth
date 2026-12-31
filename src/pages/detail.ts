/* ============================================================
   pages/detail.ts — 路线详情页（统一遥测 + DEM 来源标注 + 多段支持 + 灯箱）
   ============================================================ */
import { geo, icon, lightbox, modal, SURFACES, toast, util } from '../core';
import { mapEngine } from '../map';
import { routeRepo } from '../repository';
import { trackStorage } from '../storage';
import type { DifficultyLevel, MapController, RouteSummary, SceneryPhoto } from '../types';

const diffLabel: Record<DifficultyLevel, string> = { easy: '轻松', moderate: '适中', hard: '困难', unknown: '未评级' };

function drawElevation(
  el: SVGSVGElement,
  tipEl: HTMLElement,
  r: RouteSummary,
  onHover: (idx: number | null) => void
): { moveTo: (index: number) => void; destroy: () => void } {
  const pts = r.points || [];
  const n = pts.length;
  if (n < 2 || !r.elevationRange) return { moveTo: () => {}, destroy: () => {} };

  const cum = [0];
  for (let i = 1; i < n; i++) cum.push(cum[i - 1] + geo.haversine(pts[i - 1], pts[i]));
  const total = cum[n - 1] || 1;
  const minE = r.elevationRange[0] - 20;
  const maxE = r.elevationRange[1] + 20;
  const H = 156;
  const pad = { l: 44, r: 14, t: 12, b: 22 };
  let W = Math.max(el.clientWidth || 720, 280);
  let cursor: SVGLineElement | null = null;
  let dot: SVGCircleElement | null = null;

  const X = (i: number) => pad.l + (cum[i] / total) * (W - pad.l - pad.r);
  const Y = (e: number) => H - pad.b - ((e - minE) / Math.max(1, maxE - minE)) * (H - pad.t - pad.b);

  const renderSvg = () => {
    W = Math.max(el.clientWidth || 720, 280);
    const step = Math.max(1, Math.floor(n / 360));
    let bands = '', segs = '', area = `M${X(0).toFixed(1)} ${H - pad.b}`;
    let prevIdx = 0;
    for (let i = 0; i < n; i += step) {
      const ele = pts[i][2] as number;
      const x = X(i), y = Y(ele);
      area += ` L${x.toFixed(1)} ${y.toFixed(1)}`;
      if (i > 0) {
        const distKm = (cum[i] - cum[prevIdx]) / 1000;
        const slope = distKm > 0 ? (ele - (pts[prevIdx][2] as number)) / distKm : 0;
        const up = slope > 0 ? slope : 0;
        const color = up > 220 ? '#cf463d' : up > 110 ? '#d96b27' : up > 40 ? '#6d9e56' : '#278468';
        bands += `<rect x="${X(prevIdx).toFixed(1)}" y="${pad.t}" width="${Math.max(1, x - X(prevIdx)).toFixed(1)}" height="${H - pad.t - pad.b}" fill="${color}" opacity=".10"/>`;
        segs += `<line x1="${X(prevIdx).toFixed(1)}" y1="${Y(pts[prevIdx][2] as number).toFixed(1)}" x2="${x.toFixed(1)}" y2="${y.toFixed(1)}" stroke="${color}" stroke-width="2.4" stroke-linecap="round"/>`;
      }
      prevIdx = i;
    }
    if (prevIdx !== n - 1) {
      const x = X(n - 1), y = Y(pts[n - 1][2] as number);
      area += ` L${x.toFixed(1)} ${y.toFixed(1)}`;
      segs += `<line x1="${X(prevIdx).toFixed(1)}" y1="${Y(pts[prevIdx][2] as number).toFixed(1)}" x2="${x.toFixed(1)}" y2="${y.toFixed(1)}" stroke="#278468" stroke-width="2.4" stroke-linecap="round"/>`;
    }
    area += ` L${X(n - 1).toFixed(1)} ${H - pad.b} Z`;

    const grid = [0, 0.25, 0.5, 0.75, 1].map(f => {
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
  };

  const showIndex = (best: number) => {
    if (!cursor || !dot) return;
    const ele = pts[best][2] as number;
    const x = X(best), y = Y(ele);
    cursor.setAttribute('x1', String(x)); cursor.setAttribute('x2', String(x)); cursor.setAttribute('opacity', '1');
    dot.setAttribute('cx', String(x)); dot.setAttribute('cy', String(y)); dot.setAttribute('opacity', '1');
    const km = (cum[best] / 1000).toFixed(1);
    const prevE = best ? (pts[best - 1][2] as number) : ele;
    const dkm = best ? (cum[best] - cum[best - 1]) / 1000 : 1;
    const slope = dkm > 0 ? Math.round((ele - prevE) / dkm) : 0;
    tipEl.innerHTML = `<b class="mono-num">${km} km</b> · 海拔 <b class="mono-num">${Math.round(ele)} m</b><br/>坡度 ${slope > 0 ? '+' : ''}${slope} m/km`;
    tipEl.style.left = util.clamp(x / W * 100, 12, 88) + '%';
    tipEl.style.top = (y / H * 100) + '%';
    tipEl.classList.add('show');
    onHover(best);
  };

  const move = (clientX: number) => {
    const box = el.getBoundingClientRect();
    if (!box.width) return;
    const sx = (clientX - box.left) / box.width * W;
    let best = 0, bd = Infinity;
    for (let i = 0; i < n; i++) { const d = Math.abs(X(i) - sx); if (d < bd) { bd = d; best = i; } }
    showIndex(best);
  };

  const leave = () => {
    cursor?.setAttribute('opacity', '0');
    dot?.setAttribute('opacity', '0');
    tipEl.classList.remove('show');
    onHover(null);
  };

  renderSvg();
  el.addEventListener('mousemove', e => move(e.clientX));
  el.addEventListener('mouseleave', leave);
  el.addEventListener('touchstart', e => move(e.touches[0].clientX), { passive: true });
  el.addEventListener('touchmove', e => move(e.touches[0].clientX), { passive: true });
  el.addEventListener('touchend', leave);

  let ro: ResizeObserver | null = null;
  if (typeof ResizeObserver === 'function') {
    ro = new ResizeObserver(util.debounce(renderSvg, 120));
    ro.observe(el);
  }
  return {
    moveTo: (idx: number) => showIndex(util.clamp(idx, 0, n - 1)),
    destroy: () => { ro?.disconnect(); },
  };
}

function miniSpark(r: RouteSummary): string {
  const e = r.elevation || [];
  if (e.length < 2 || !r.elevationRange) return '';
  const W = 140, H = 28;
  const span = Math.max(1, r.elevationRange[1] - r.elevationRange[0]);
  let d = '';
  const step = Math.max(1, Math.floor(e.length / 45));
  for (let i = 0; i < e.length; i += step) {
    d += (i ? ' L' : 'M') + (i / (e.length - 1) * W).toFixed(1) + ' ' + (H - 2 - (e[i] - r.elevationRange[0]) / span * (H - 4)).toFixed(1);
  }
  return `<svg class="spark" viewBox="0 0 ${W} ${H}" style="width:100%;height:28px"><path d="${d}" fill="none" stroke="#1a6953" stroke-width="2" stroke-linejoin="round"/></svg>`;
}

function waypointsOf(r: RouteSummary) {
  const pts = r.points || [];
  const n = pts.length;
  const isDemo = r.source === 'demo';
  const items = [
    { name: r.start ? `起点 · ${r.start}` : (isDemo ? '起点（模拟）' : '线路起点'), sub: r.location, idx: 0, ico: 'flag' },
  ];
  if (r.elevationRange && n > 4) {
    let peakIdx = 0, peakEle = -Infinity, cumDist = 0, peakDist = 0;
    for (let i = 0; i < n; i++) {
      if (i) cumDist += geo.haversine(pts[i - 1], pts[i]);
      const e = pts[i][2];
      if (e !== undefined && Number.isFinite(e) && e > peakEle) { peakEle = e; peakIdx = i; peakDist = cumDist; }
    }
    if (peakIdx > 0 && peakIdx < n - 1) {
      items.push({ name: `路线最高点 · ${Math.round(peakEle)} m`, sub: `位于全程约 ${(peakDist / 1000).toFixed(1)} km 处`, idx: peakIdx, ico: 'mountain' });
    }
  }
  items.push({ name: r.end ? `终点 · ${r.end}` : (isDemo ? '终点（模拟）' : '线路终点'), sub: r.location, idx: Math.max(0, n - 1), ico: 'flag' });
  return items;
}

function bentoGallery(photos: SceneryPhoto[]): string {
  const slides = photos.slice(0, 3);
  if (!slides.length) return '';
  return `<section class="detail-bento-wrap" aria-label="路线实景图">
    <div class="detail-bento count-${slides.length}">
      ${slides.map((photo, i) => {
        const image = photo.variants[photo.variants.length - 1];
        const srcset = photo.variants.map(v => `${v.url} ${v.width}w`).join(', ');
        return `<figure class="detail-bento-item" data-lightbox="${i}" tabindex="0" role="button" aria-label="查看大图：${util.esc(photo.alt || photo.caption)}">
          <img src="${util.esc(image.url)}" srcset="${util.esc(srcset)}" sizes="${i === 0 ? '(max-width: 760px) 100vw, 56vw' : '34vw'}"
            width="${image.width}" height="${image.height}" alt="${util.esc(photo.alt || photo.place || '')}"
            ${i === 0 ? 'fetchpriority="high"' : 'loading="lazy"'} />
          ${i === 0 ? `<span class="detail-bento-zoom-hint">${icon('image', 13)} 查看大图 (${photos.length})</span>` : ''}
          <figcaption class="detail-bento-cap">
            <strong>${util.esc(photo.caption || photo.place || '')}</strong>
            <span>摄影 ${util.esc(photo.author || '见原图')}</span>
          </figcaption>
        </figure>`;
      }).join('')}
    </div>
  </section>`;
}

function photoGallery(photos: SceneryPhoto[]): string {
  if (!photos.length) return '';
  const cards = photos.map((photo, idx) => {
    const image = photo.variants[photo.variants.length - 1];
    const srcset = photo.variants.map(v => `${v.url} ${v.width}w`).join(', ');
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

export function renderDetailPage(params: { id: string }): () => void {
  const app = util.$('#app')!;
  const controller = new AbortController();
  let active = true;
  let innerDestroy: (() => void) | null = null;
  const timer = setTimeout(() => controller.abort(), 5000);

  app.innerHTML = '<div class="page my-page"><div class="empty-state">正在加载路线与海拔数据…</div></div>';

  routeRepo.getRouteDetail(params.id, controller.signal).then(r => {
    if (!active) return;
    innerDestroy = mountDetail(r);
  }).catch(() => {
    if (active) app.innerHTML = '<div class="page my-page"><div class="empty-state"><h2>路线暂时无法显示</h2><a class="btn btn-primary" href="#/search">返回发现路线</a></div></div>';
  }).finally(() => clearTimeout(timer));

  return () => { active = false; controller.abort(); clearTimeout(timer); innerDestroy?.(); };
}

function mountDetail(r: RouteSummary | null): () => void {
  const app = util.$('#app')!;
  if (!r) {
    app.innerHTML = '<div class="page my-page"><div class="empty-state"><h2>找不到这条路线</h2><a class="btn btn-primary" href="#/search">返回路线库</a></div></div>';
    return () => {};
  }

  const segs = routeRepo.displaySegments(r);
  const pts = r.points?.length ? r.points : geo.flattenSegments(segs);
  const wp = waypointsOf(r);
  const official = r.source === 'afcd';
  const isOsm = r.source === 'osm';
  const fullTrack = routeRepo.hasFullTrack(r);
  const gpxUrl = r.downloads?.gpx || ((official || isOsm) && fullTrack ? routeRepo.staticTrackUrl(r, 'gpx') : '');
  const kmlUrl = r.downloads?.kml || ((official || isOsm) && fullTrack ? routeRepo.staticTrackUrl(r, 'kml') : '');
  const saved = trackStorage.favoriteIds().includes(r.id);
  const hasElevation = Boolean(r.elevationRange && pts.length > 1 && pts.every(p => p.length > 2 && Number.isFinite(p[2])));
  const galleryPhotos = r.galleryPhotos || [];
  const gallery = photoGallery(galleryPhotos);
  const hasReferencePhotos = galleryPhotos.some(p => ['destination', 'region', 'nearby'].includes(p.locationMatch));
  const gcjStart = geo.wgs2gcj(pts[0][0], pts[0][1]);
  const gcjEnd = geo.wgs2gcj(pts[pts.length - 1][0], pts[pts.length - 1][1]);
  const diffColorVar = r.difficulty === 'unknown' ? 'var(--muted)' : r.difficulty === 'hard' ? 'var(--red-500)' : r.difficulty === 'easy' ? 'var(--green-700)' : 'var(--blue-500)';
  const sourceBadgeClass = official ? 'badge-green' : isOsm ? 'badge-blue' : 'badge-orange';
  const sourceBadgeText = official ? '香港渔护署公开步道' : isOsm ? 'OpenStreetMap 开源实测' : '非实测 · 模拟轨迹';
  const safeSourceUrl = util.safeUrl(r.sourceUrl);

  app.innerHTML = `<div class="page detail-page">
    <header class="detail-header">
      <div class="detail-header-inner">
        <div class="crumb"><a href="#/search">发现路线</a>${icon('chevron', 12)}<a href="#/search?country=${encodeURIComponent(r.countryCode)}">${util.esc(r.country)}</a>${icon('chevron', 12)}<a href="#/search?country=${encodeURIComponent(r.countryCode)}&region=${encodeURIComponent(r.adminRegion)}">${util.esc(r.adminRegion)}</a>${r.city && r.city !== r.adminRegion ? `${icon('chevron', 12)}<a href="#/search?country=${encodeURIComponent(r.countryCode)}&region=${encodeURIComponent(r.adminRegion)}&city=${encodeURIComponent(r.city)}">${util.esc(r.city)}</a>` : ''}</div>
        <div class="detail-title-row">
          <div>
            <h1 class="detail-title">${util.esc(r.name)}</h1>
            <div class="detail-sub">
              <span>${icon('pin', 13)} ${util.esc(r.location)}</span>
              <span>${icon('route', 13)} ${util.esc(r.tags[0] || '徒步路线')}</span>
              <span class="badge ${sourceBadgeClass}">${sourceBadgeText} · WGS-84</span>
            </div>
          </div>
          <div class="detail-hero-actions">
            <button class="btn ${saved ? 'btn-soft' : 'btn-ghost'} btn-sm" type="button" id="btnFav" aria-pressed="${saved}">${icon(saved ? 'heartFill' : 'heart', 15)} ${saved ? '已收藏' : '收藏'}</button>
            <a class="btn btn-ghost btn-sm" href="#/workbench?add=${encodeURIComponent(r.id)}">${icon('layers', 15)} 工作台对比</a>
            <button class="btn btn-ghost btn-sm" type="button" id="btnShareHero">${icon('share', 15)} 分享</button>
          </div>
        </div>
      </div>
    </header>

    ${bentoGallery(galleryPhotos)}

    <div class="detail-grid">
      <div class="detail-main">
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
              <div class="legend-items">${Object.keys(SURFACES).filter(t => r.surfaceTypes.includes(t)).map(t => `<span class="legend-item"><i class="legend-swatch" style="background:${SURFACES[t]}"></i>${t}</span>`).join('')}</div>
            </div>
            <div class="map-zoom-hint">滚动缩放 · 拖动查看</div>
          </div>

          ${hasElevation ? `
          <div class="elev-dock">
            <div class="elev-dock-head">
              <div class="tiny muted">滑动剖面联动上方地图${r.elevationSource ? ` · 数据源：<b>${util.esc(r.elevationSource)}</b>` : ''}</div>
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
              <div>最高点<b>${Math.round(r.elevationRange![1])} m</b></div>
              <div>最低点<b>${Math.round(r.elevationRange![0])} m</b></div>
              <div>累计爬升<b>${r.gain ?? '--'} m</b></div>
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
              ${r.highlights!.map(h => `<div class="feature-item"><span class="feature-ico">${icon('info', 14)}</span><span>${util.esc(h)}</span></div>`).join('')}
            </div>` : ''}
            ${(r.tags || []).length ? `<div class="tag-row">${r.tags.filter(Boolean).map(t => `<span class="badge badge-green"># ${util.esc(t)}</span>`).join('')}</div>` : ''}
          </div>
        </section>
      </div>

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
                <div class="stat-label">累计爬升${r.elevationSource && r.source !== 'demo' ? '（DEM估算）' : ''}</div>
                <div class="stat-value mono-num ${r.gain == null ? 'is-empty' : ''}">${r.gain == null ? '未提供' : r.gain + '<small>m</small>'}</div>
                <div class="difficulty-bar">${[0, 1, 2, 3, 4].map(i => `<i class="${i < (r.difficulty === 'unknown' ? 0 : r.difficulty === 'easy' ? 2 : r.difficulty === 'moderate' ? 3 : 5) ? 'on' : ''}"></i>`).join('')}</div>
              </div>
              <div class="stat-cell">
                <div class="stat-label">参考耗时</div>
                <div class="stat-value mono-num ${r.duration == null ? 'is-empty' : ''}">${r.duration == null ? '未提供' : util.fmtH(r.duration)}</div>
              </div>
              <div class="stat-cell">
                <div class="stat-label">难度评级</div>
                <div class="stat-value" style="font-size:18px;color:${diffColorVar}">${util.esc(r.grade && r.grade !== '未提供' ? r.grade : diffLabel[r.difficulty])}</div>
              </div>
            </div>

            <div class="cta-stack">
              ${gpxUrl
                ? `<a class="btn btn-primary btn-lg btn-block" href="${util.esc(gpxUrl)}" download>${icon('download', 17)} 下载 GPX 轨迹</a>`
                : `<button class="btn btn-primary btn-lg btn-block" type="button" id="btnGpx" ${fullTrack ? '' : 'disabled'}>${icon('download', 17)} 下载 GPX 轨迹</button>`}
              <div class="download-fmt-pills" aria-label="其他轨迹格式">
                ${kmlUrl
                  ? `<a href="${util.esc(kmlUrl)}" download>导出 KML</a>`
                  : `<button type="button" id="btnKml" ${fullTrack ? '' : 'disabled'}>导出 KML</button>`}
                <button type="button" id="btnOffline" ${fullTrack || r.downloads?.geojson ? '' : 'disabled'}>导出 GeoJSON</button>
              </div>
              <div class="cta-pair">
                <button class="btn btn-soft btn-block" type="button" id="btnFollow">${icon('route', 16)} 存入轨迹</button>
                <button class="btn btn-orange btn-block" type="button" id="btnNavigate">${icon('navigate', 16)} 起点导航</button>
              </div>
            </div>
          </div>
        </section>

        <section class="panel">
          <div class="panel-body">
            <div class="eyebrow">WAYPOINTS</div>
            <h3 class="h3" style="margin:4px 0 8px">关键节点</h3>
            <div id="waypointList">
              ${wp.map(w => `<button class="waypoint-btn" type="button" data-wp="${w.idx}">
                <span class="feature-ico">${icon(w.ico, 14)}</span>
                <span style="flex:1;min-width:0"><b style="font-size:13px;display:block">${util.esc(w.name)}</b><span class="tiny muted">${util.esc(w.sub)}</span></span>
              </button>`).join('')}
            </div>
          </div>
        </section>

        <section class="panel">
          <div class="panel-body">
            <div class="eyebrow">DATA &amp; LICENSE</div>
            <h3 class="h3" style="margin:4px 0 8px">坐标与数据来源</h3>
            <p class="tiny muted" style="line-height:1.7;margin:0">${r.countryCode === 'CN'
              ? '原始轨迹以 <b>WGS-84</b> 存储，国内底图叠加前自动转换 <b>GCJ-02</b>，全球地形图直接使用 WGS-84。导出 GPX / KML / GeoJSON 保持 WGS-84。'
              : '海外轨迹原生采用国际标准 <b>WGS-84</b> 存储，全球地形/等高线底图直接无偏移叠加。导出 GPX / KML / GeoJSON 保持 WGS-84。'}</p>
            ${r.elevationSource ? `<p class="tiny muted" style="margin:6px 0 0;line-height:1.7">海拔来源：<b>${util.esc(r.elevationSource)}</b>。</p>` : ''}
            ${r.credit ? `<p class="tiny" style="margin:8px 0 0;line-height:1.7">${util.esc(r.credit)}${safeSourceUrl ? ` · <a href="${util.esc(safeSourceUrl)}" target="_blank" rel="noopener noreferrer" style="color:var(--green-700);text-decoration:underline">原始来源</a>` : ''}</p>` : ''}
          </div>
        </section>
      </aside>
    </div>
  </div>`;

  util.$$<HTMLElement>('[data-lightbox]', app).forEach(el => {
    const open = () => lightbox(galleryPhotos, Number(el.dataset.lightbox) || 0);
    el.addEventListener('click', open);
    el.addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); open(); } });
  });

  const map: MapController | null = mapEngine.create(util.$('#detailMap'), { center: [pts[0][0], pts[0][1]], zoom: 12 });
  map?.setTracks([{ id: r.id, countryCode: r.countryCode, segments: segs, surfaces: r.surfaces, width: 6 }]);
  map?.focus(segs);

  const elevApi = hasElevation
    ? drawElevation(util.$<SVGSVGElement>('#elevChart')!, util.$('#elevTip')!, r, idx => {
        if (idx == null) map?.clearHighlight(); else map?.highlight(pts, idx);
      })
    : null;

  util.$$<HTMLElement>('[data-wp]', app).forEach(b => b.addEventListener('click', () => {
    const idx = Number(b.dataset.wp);
    if (elevApi) elevApi.moveTo(idx); else map?.highlight(pts, idx);
    toast('已定位到关键节点');
  }));

  util.$('#btnGpx')?.addEventListener('click', () => {
    if (!fullTrack) return;
    util.download(geo.buildGPX(segs, r.name, `${r.location} · ${r.distance}km`), r.name.replace(/[\\/:*?"<>|·\s]+/g, '_') + '.gpx', 'application/gpx+xml');
    toast('GPX 已导出（WGS-84 坐标）');
  });
  util.$('#btnKml')?.addEventListener('click', () => {
    if (!fullTrack) return;
    util.download(geo.buildKML(segs, r.name, `${r.location} · ${r.distance}km`), r.name.replace(/[\\/:*?"<>|·\s]+/g, '_') + '.kml', 'application/vnd.google-earth.kml+xml');
    toast('KML 已导出（WGS-84 坐标）');
  });
  util.$('#btnOffline')?.addEventListener('click', () => {
    if (r.downloads?.geojson) { location.assign(r.downloads.geojson); return; }
    if (!fullTrack) return;
    const geometry = segs.length > 1 ? { type: 'MultiLineString', coordinates: segs } : { type: 'LineString', coordinates: segs[0] };
    const fc = { type: 'FeatureCollection', features: [{ type: 'Feature', properties: { name: r.name, credit: r.credit, source: r.source, elevationSource: r.elevationSource, crs: 'WGS-84' }, geometry }] };
    util.download(JSON.stringify(fc), r.name.replace(/[\\/:*?"<>|·\s]+/g, '_') + '_offline.geojson', 'application/geo+json');
    toast('GeoJSON 已导出（WGS-84 坐标）');
  });
  util.$('#btnFollow')?.addEventListener('click', async () => {
    const list = trackStorage.read();
    if (!list.some(t => t.routeId === r.id || t.id === r.id || t.id === 'follow_' + r.id)) {
      const ok = await trackStorage.add({
        id: 'follow_' + r.id, routeId: r.id, name: r.name + ' · 我的副本', city: r.city,
        distance: r.distance, gain: r.gain, credit: r.credit, date: Date.now(), source: 'follow',
      });
      if (!ok) return;
    }
    toast('已存入「我的轨迹」（IndexedDB）');
    setTimeout(() => { location.hash = '#/my-tracks'; }, 450);
  });
  util.$('#btnNavigate')?.addEventListener('click', () => {
    const isOverseas = r.countryCode !== 'CN';
    const dispStart = isOverseas ? pts[0] : gcjStart;
    const dispEnd = isOverseas ? pts[pts.length - 1] : gcjEnd;
    const crsLabel = isOverseas ? 'WGS-84' : 'GCJ-02';
    const startCoordStr = `${dispStart[1].toFixed(6)}, ${dispStart[0].toFixed(6)}`;
    const primaryUrl = isOverseas
      ? `https://www.google.com/maps/dir/?api=1&destination=${pts[0][1].toFixed(6)},${pts[0][0].toFixed(6)}`
      : `https://map.qq.com/?c=${gcjStart[1].toFixed(6)},${gcjStart[0].toFixed(6)}&z=15`;
    const secondaryUrl = isOverseas
      ? `https://www.openstreetmap.org/?mlat=${pts[0][1].toFixed(6)}&mlon=${pts[0][0].toFixed(6)}#map=14/${pts[0][1].toFixed(6)}/${pts[0][0].toFixed(6)}`
      : `https://uri.amap.com/marker?position=${gcjStart[0].toFixed(6)},${gcjStart[1].toFixed(6)}&name=${encodeURIComponent(r.start || r.name)}`;
    modal({
      title: '起点导航与坐标',
      body: `<div class="section-text" style="font-size:13px">
        <p>该轨迹包含 <b class="mono-num">${pts.length}</b> 个航点。以下为 <b>${crsLabel}</b> 坐标，可直接唤起地图导航至起点。</p>
        <div class="stat-grid" style="margin-top:12px">
          <div class="stat-cell"><div class="stat-label">${util.esc(r.start ? '起点 · ' + r.start : '起点 · ' + crsLabel)}</div><div class="tiny mono-num" style="font-weight:700;margin-top:3px">${startCoordStr}</div></div>
          <div class="stat-cell"><div class="stat-label">${util.esc(r.end ? '终点 · ' + r.end : '终点 · ' + crsLabel)}</div><div class="tiny mono-num" style="font-weight:700;margin-top:3px">${dispEnd[1].toFixed(6)}, ${dispEnd[0].toFixed(6)}</div></div>
        </div>
        <div style="margin-top:12px"><button class="btn btn-soft btn-sm" type="button" id="copyStartCoord">复制起点坐标 (${crsLabel})</button></div>
      </div>`,
      foot: `<button class="btn btn-ghost" type="button" data-close>关闭</button>
        <a class="btn btn-ghost" target="_blank" rel="noopener noreferrer" href="${util.esc(secondaryUrl)}">${isOverseas ? '打开 OpenStreetMap' : '打开高德地图'}</a>
        <a class="btn btn-primary" target="_blank" rel="noopener noreferrer" href="${util.esc(primaryUrl)}">${isOverseas ? '打开 Google Maps' : '打开腾讯地图'}</a>`,
      onMount(root) {
        util.$('#copyStartCoord', root)?.addEventListener('click', async () => {
          try { await navigator.clipboard.writeText(startCoordStr); toast(`已复制起点 ${crsLabel} 坐标`); }
          catch { toast('复制失败，请手动复制'); }
        });
      },
    });
  });
  util.$('#btnFav')?.addEventListener('click', e => {
    const active = trackStorage.toggleFavorite(r.id);
    if (active === null) return;
    const btn = e.currentTarget as HTMLButtonElement;
    btn.classList.toggle('btn-soft', active);
    btn.classList.toggle('btn-ghost', !active);
    btn.setAttribute('aria-pressed', active ? 'true' : 'false');
    btn.innerHTML = icon(active ? 'heartFill' : 'heart', 15) + (active ? ' 已收藏' : ' 收藏');
    toast(active ? '已收藏该路线' : '已取消收藏');
  });
  util.$('#btnShareHero')?.addEventListener('click', async () => {
    try { await navigator.clipboard.writeText(location.href); toast('已复制这条路线的链接'); }
    catch {
      modal({
        title: '分享这条路线',
        body: `<input class="field-input" readonly value="${util.esc(location.href)}" aria-label="路线链接"/>`,
        onMount(root) { root.querySelector('input')?.select(); },
      });
    }
  });

  return () => {
    elevApi?.destroy();
    map?.destroy();
  };
}
