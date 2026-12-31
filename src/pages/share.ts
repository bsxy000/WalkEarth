/* ============================================================
   pages/share.ts — 行程故事 & 个人行迹明信片海报生成器（TypeScript 统一仓库版）
   ============================================================ */
import { art, geo, icon, lightbox, toast, util } from '../core';
import { compareRegions } from '../regions';
import { routeRepo } from '../repository';
import { trackStorage } from '../storage';
import { DESTINATION_STORIES } from '../stories-data';
import type { DestinationStory, PhotoVariant, RouteSummary, SceneryPhoto, TrackSegment } from '../types';

const curatedStories = new Map<string, DestinationStory>(DESTINATION_STORIES.map(story => [story.routeId, story]));

function destinationFor(route: RouteSummary): string {
  const reg = route.adminRegion || route.province || route.city || '其他地区';
  if (reg === '香港' && route.city && route.city !== '香港') {
    return `${route.country || '中国'} · 香港 · ${route.city}`;
  }
  return `${route.country || '中国'} · ${reg}`;
}

function storyFor(route: RouteSummary, photos?: SceneryPhoto[]): DestinationStory {
  const curated = curatedStories.get(route.id);
  if (curated) return curated;
  const start = route.start || '路线起点';
  const end = route.end || '路线终点';
  const distance = route.distance == null ? '长度未提供' : (route.source === 'afcd' ? '官方标示 ' : '轨迹里程 ') + route.distance + ' 公里';
  const creditUrl = (route.credit || '').match(/https?:\/\/[^\s)）]+/)?.[0];
  let sections: DestinationStory['sections'];
  if (route.source === 'afcd') {
    const photo = (photos || [])[0];
    const photoLabel = photo ? (photo.caption || photo.place) : '';
    sections = [
      { title: '步道名片：' + route.name, body: `渔护署公开的郊野公园远足径资料将这条路线归入“${(route.tags || []).slice(0, 1).join('')}”，由“${start}”前往“${end}”，${distance}${route.gain != null ? `，DEM 地形估算爬升约 ${route.gain} 米` : ''}。详情页地图用于查看公开轨迹范围；出发前请再确认现场开放与改道信息。`, tag: '路线信息' },
      { title: '在地名之间观察地形', body: `从“${start}”走向“${end}”，请留意路线沿途的高低变化、林荫、水岸或开阔处，并将当日天气与步道状态记下来。目录信息说明线路范围，现场体验则由出发当天补全。`, tag: '途中观察' },
      { title: '配图标注的是哪里', body: photoLabel
        ? `本页配图标注为“${photoLabel}”。请按图注区分沿线实景、目的地参考景观和所在区域参考景观；参考照片用于补充地方风貌，不代表已经核实位于这条轨迹线上。`
        : '目前还没有找到可用的实景照片。本条记录保留公开路线资料，后续可以补充已确认地点并获得许可的影像。', tag: '影像说明' },
    ];
  } else {
    sections = [
      { title: '路线说明', body: route.desc || `从${start}出发，沿线路抵达${end}。距离 ${route.distance ?? '未提供'} 公里。`, tag: '路线信息' },
      ...(route.highlights || []).slice(0, 3).map((body, idx) => ({
        title: ['沿途看点', '行走提示', '出发前记录'][idx] || '沿途提示',
        body,
        tag: route.source === 'osm' ? '实测提示' : '编辑提示',
      })),
    ];
  }
  return {
    destination: destinationFor(route),
    routeId: route.id,
    title: route.name + ' · 风景手记',
    dek: [route.location, route.distance == null ? '' : route.distance + ' 公里'].filter(Boolean).join(' · '),
    intro: route.desc || `从${start}走向${end}，沿途景观和实际路况以公开轨迹、现场路牌及当天开放信息为准。`,
    sections,
    references: creditUrl
      ? [{ label: route.source === 'osm' ? 'OpenStreetMap 轨迹来源 (ODbL)' : route.source === 'afcd' ? '路线数据来源' : '路线资料', url: creditUrl }]
      : route.source === 'afcd'
        ? [
          { label: '渔护署郊野公园远足径数据（CSDI）', url: 'https://portal.csdi.gov.hk/csdi-webpage/dataset/afcd_rcd_1665568199103_4360' },
          { label: '渔护署郊野乐行：路线资讯与最新通告', url: 'https://www.hiking.gov.hk/trail' },
        ]
        : [],
  };
}

function largestPhotoVariant(photo: SceneryPhoto): PhotoVariant | null {
  return (photo.variants || []).reduce<PhotoVariant | null>((best, item) => (!best || item.width > best.width ? item : best), null);
}

function photoImage(photo: SceneryPhoto, className = '', sizes = '100vw', lbIndex?: number): string {
  const largest = largestPhotoVariant(photo);
  if (!largest) return '';
  const srcset = (photo.variants || []).slice().sort((a, b) => a.width - b.width)
    .map(v => `${v.url} ${v.width}w`).join(', ');
  const lbAttr = lbIndex != null ? ` data-story-lb="${lbIndex}" tabindex="0" role="button"` : '';
  return `<img class="${className}" src="${util.esc(largest.url)}"${srcset ? ` srcset="${util.esc(srcset)}"` : ''} sizes="${util.esc(sizes)}" alt="${util.esc(photo.alt || photo.place || '')}" width="${largest.width}" height="${largest.height}" loading="lazy" decoding="async"${lbAttr}>`;
}

function photoCredits(photo: SceneryPhoto): string {
  const src = util.safeUrl(photo.sourceUrl);
  const lic = util.safeUrl(photo.licenseUrl);
  return '<span>摄影 ' + util.esc(photo.author || '作者见原图页') +
    (src ? ` · <a href="${util.esc(src)}" rel="noopener noreferrer" target="_blank">原图与来源</a>` : '') +
    (lic ? ` · <a href="${util.esc(lic)}" rel="noopener noreferrer" target="_blank">${util.esc(photo.licenseName || '许可')}</a>` : '') +
    (photo.changes ? ' · ' + util.esc(photo.changes) : '') + '</span>';
}

function routeCreditMarkup(credit: string): string {
  const links: string[] = [];
  const pattern = /https?:\/\/[^\s)）]+/g;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(credit)) !== null) links.push(match[0]);
  let markup = util.esc(credit);
  links.forEach((url, index) => {
    markup = markup.replace(
      util.esc(url),
      `<a href="${util.esc(url)}" target="_blank" rel="noopener noreferrer">${index === 0 ? '路线数据来源' : '使用条款'}</a>`
    );
  });
  return markup;
}

const distanceText = (route: RouteSummary) => (route.distance == null ? '长度未提供' : route.distance + ' km');
const storyUrl = (route: RouteSummary) => '#/share?article=' + encodeURIComponent(route.id) + '&destination=' + encodeURIComponent(destinationFor(route));
const routeUrl = (route: RouteSummary) => '#/route/' + encodeURIComponent(route.id);
const storyActions = (route: RouteSummary) =>
  `<div class="destination-story-actions"><a class="btn btn-soft btn-sm" href="${storyUrl(route)}">阅读故事</a><a class="btn btn-primary btn-sm" href="${routeUrl(route)}">路线详情</a></div>`;

function sourceTagLabel(route: RouteSummary): string {
  if (curatedStories.has(route.id)) return '编辑精选';
  if (route.source === 'osm') return 'OSM 开源实测';
  if (route.source === 'afcd') return '香港官方步道';
  if (route.source === 'demo') return '示例路线';
  return '路线记录';
}

/* ---------------- 目的地故事目录 ---------------- */
function browseStories(params: Record<string, string>, isDestroyed: () => boolean): void {
  const app = util.$('#app')!;
  app.innerHTML = '<div class="page destination-stories"><p class="destination-loading" role="status">正在整理目的地故事目录…</p></div>';

  void Promise.all([routeRepo.getAllRoutes(), routeRepo.loadScenery()]).then(([routes, catalog]) => {
    if (isDestroyed()) return;
    const groups = new Map<string, RouteSummary[]>();
    for (const route of routes) {
      const dest = destinationFor(route);
      if (!groups.has(dest)) groups.set(dest, []);
      groups.get(dest)!.push(route);
    }
    const destSortKey = (dest: string) => {
      const parts = dest.split('·').map(s => s.trim());
      return { isCn: parts[0] === '中国' ? 0 : 1, region: parts[1] || parts[0] || dest };
    };
    const destinations = Array.from(groups.keys()).sort((a, b) => {
      const ka = destSortKey(a), kb = destSortKey(b);
      if (ka.isCn !== kb.isCn) return ka.isCn - kb.isCn;
      if (ka.isCn === 0) return compareRegions(ka.region, kb.region) || a.localeCompare(b, 'zh-CN');
      return a.localeCompare(b, 'zh-CN');
    });
    const selected = destinations.includes(params.destination) ? params.destination : destinations[0];
    const selectedRoutes = (groups.get(selected) || []).sort((a, b) =>
      Number(curatedStories.has(b.id)) - Number(curatedStories.has(a.id)) || a.name.localeCompare(b.name, 'zh-CN')
    );
    const selectedCount = selectedRoutes.length;
    if (!selectedCount) {
      app.innerHTML = '<div class="page destination-stories"><h1 class="h1">行程故事</h1><p>暂无路线记录</p></div>';
      return;
    }

    const destinationLinks = destinations.map(city =>
      `<a href="#/share?destination=${encodeURIComponent(city)}" ${city === selected ? 'aria-current="page"' : ''}><span>${util.esc(city)}</span><small>${groups.get(city)!.length}</small></a>`
    ).join('');
    const routeLinks = selectedRoutes.map(route =>
      `<a href="${routeUrl(route)}"><span>${util.esc(route.name)}</span><small>${util.esc(distanceText(route))}</small></a>`
    ).join('');

    const entries = selectedRoutes.map(route => ({ route, story: storyFor(route) }));
    const featured = entries[0];
    const featurePhoto = routeRepo.selectScenery(catalog, featured.route)[0];
    const tags = (featured.route.tags || []).slice(0, 3);
    const featureMedia = featurePhoto
      ? `<figure class="destination-feature-media">${photoImage(featurePhoto, '', '(max-width: 860px) 100vw, 58vw')}<figcaption><strong>${util.esc(featurePhoto.caption || featurePhoto.place)}</strong>${photoCredits(featurePhoto)}</figcaption></figure>`
      : '<div class="destination-feature-placeholder" aria-hidden="true"></div>';
    const otherEntries = entries.slice(1);

    app.innerHTML = `<div class="page destination-stories">
      <header class="destination-header">
        <div>
          <span class="eyebrow">FIELD NOTES · WALK EARTH</span>
          <h1 class="h1">行程故事</h1>
          <p>路线的另一种读法：山径、河岸、建筑与途中值得记下的风景。</p>
        </div>
        <div class="destination-total"><strong>${routes.length}</strong><span>条路线记录</span></div>
      </header>
      <div class="destination-layout">
        <aside class="destination-sidebar">
          <section>
            <h2 class="destination-tabs-label">目的地 <small>${destinations.length}</small></h2>
            <nav class="destination-tabs" aria-label="按目的地浏览故事">${destinationLinks}</nav>
          </section>
          <section>
            <h2 class="destination-tabs-label">当前目的地路线 <small>${selectedCount}</small></h2>
            <nav class="destination-sidebar-routes" aria-label="${util.esc(selected)}路线详情">${routeLinks}</nav>
          </section>
        </aside>
        <details class="destination-mobile-picker">
          <summary><span>目的地分类</span><strong>${util.esc(selected)}</strong><small>${selectedCount} 条路线</small></summary>
          <div class="destination-mobile-options" aria-label="选择目的地">${destinationLinks}</div>
        </details>
        <section class="destination-articles" aria-label="${util.esc(selected)}路线故事">
          <header class="destination-section-heading">
            <div><span class="eyebrow">DESTINATION / ${entries.length} ROUTES</span><h2>${util.esc(selected)}</h2></div>
            <p>已收录路线都会生成独立记录页；资料经过核实的专题文章会标注引用来源。</p>
          </header>
          <article class="destination-feature">
            ${featureMedia}
            <div class="destination-feature-copy">
              <span class="story-editor-mark">${sourceTagLabel(featured.route)}</span>
              <h3>${util.esc(featured.story.title)}</h3>
              <p class="destination-feature-dek">${util.esc(featured.story.dek || featured.route.location || selected)}</p>
              <p class="destination-feature-intro">${util.esc(featured.story.intro)}</p>
              <div class="destination-route-meta mono-num">
                <span>${util.esc(distanceText(featured.route))}</span>
                <span>${featured.route.source === 'demo' ? '示例轨迹' : featured.route.source === 'osm' ? 'OSM 实测轨迹' : '官方公开步道'}</span>
              </div>
              ${tags.length ? `<div class="destination-tags">${tags.map(t => `<span>${util.esc(t)}</span>`).join('')}</div>` : ''}
              ${storyActions(featured.route)}
            </div>
          </article>
          ${otherEntries.length ? `<div class="destination-list-heading"><h3>更多路线记录</h3><span>${otherEntries.length} 条</span></div>
            <div class="destination-route-list">${otherEntries.map(({ route, story }) => {
              const photo = routeRepo.selectScenery(catalog, route)[0];
              return `<article class="destination-route-row">
                <a class="destination-route-thumb" href="${storyUrl(route)}" tabindex="-1" aria-hidden="true">${photo ? photoImage(photo, '', '(max-width: 700px) 36vw, 150px') : ''}</a>
                <div class="destination-route-copy">
                  <span class="story-editor-mark">${sourceTagLabel(route)}</span>
                  <h4><a href="${storyUrl(route)}">${util.esc(story.title)}</a></h4>
                  <p>${util.esc(story.dek || story.intro)}</p>
                  <span class="tiny muted mono-num">${util.esc(distanceText(route))} · ${util.esc(route.location || selected)}</span>
                </div>
                ${storyActions(route)}
              </article>`;
            }).join('')}</div>` : ''}
          <p class="destination-method-note">照片均显示作者、原图来源和许可。标注“目的地参考景观”的照片用于介绍附近景观，不代表已核实位于该条轨迹线上。</p>
        </section>
      </div>
    </div>`;

    const tabs = util.$('.destination-tabs', app);
    const selectedTab = tabs?.querySelector('[aria-current="page"]');
    if (tabs && selectedTab && tabs.clientHeight) {
      const tabsRect = tabs.getBoundingClientRect();
      const tabRect = selectedTab.getBoundingClientRect();
      if (tabRect.bottom > tabsRect.bottom) tabs.scrollTop = tabRect.bottom - tabsRect.bottom;
    }
  });
}

function articlePhotos(photos: SceneryPhoto[]): string {
  if (!photos.length) return '';
  const multiple = photos.length > 1;
  const sizes = multiple ? '(max-width: 700px) 84vw, 480px' : '(max-width: 750px) 100vw, 740px';
  const controls = multiple ? `<div class="destination-reader-gallery-controls">
    <button class="btn btn-ghost btn-sm" type="button" data-photo-step="-1" aria-label="上一张照片" aria-controls="storyPhotoStrip">←</button>
    <button class="btn btn-ghost btn-sm" type="button" data-photo-step="1" aria-label="下一张照片" aria-controls="storyPhotoStrip">→</button>
  </div>` : '';
  return `<section class="destination-reader-gallery" aria-labelledby="storyPhotosTitle">
    <div class="destination-reader-gallery-head"><h2 id="storyPhotosTitle">实景影像（点击可放大）</h2>${controls}</div>
    <div id="storyPhotoStrip" class="destination-reader-photo-strip${multiple ? ' is-scrollable' : ''}"${multiple ? ' tabindex="0" role="group" aria-label="照片卡片，可横向滚动"' : ''}>
      ${photos.map((photo, idx) => `<figure>${photoImage(photo, '', sizes, idx)}
        <figcaption><strong>${util.esc(photo.caption || photo.place)}</strong>${photoCredits(photo)}</figcaption>
      </figure>`).join('')}
    </div>
  </section>`;
}

function bindArticlePhotos(host: Element, photos: SceneryPhoto[]): void {
  let suppressClick = false;
  const strip = util.$<HTMLElement>('.destination-reader-photo-strip.is-scrollable', host);
  if (strip) {
    const [previous, next] = util.$$<HTMLButtonElement>('[data-photo-step]', host);
    let drag: { pointerId: number; startX: number; startScrollLeft: number; moved: boolean } | null = null;
    const moveDrag = (event: PointerEvent) => {
      if (!drag || event.pointerId !== drag.pointerId) return;
      const delta = event.clientX - drag.startX;
      if (!drag.moved && Math.abs(delta) > 4) drag.moved = true;
      if (!drag.moved) return;
      strip.scrollLeft = drag.startScrollLeft - delta;
      event.preventDefault();
    };
    const finishDrag = (event: PointerEvent) => {
      if (!drag || event.pointerId !== drag.pointerId) return;
      if (drag.moved) {
        suppressClick = true;
        window.setTimeout(() => { suppressClick = false; }, 30);
      }
      drag = null;
      strip.classList.remove('is-dragging');
      window.removeEventListener('pointermove', moveDrag);
      window.removeEventListener('pointerup', finishDrag);
      window.removeEventListener('pointercancel', finishDrag);
    };
    const update = () => {
      previous?.setAttribute('aria-disabled', String(strip.scrollLeft <= 1));
      next?.setAttribute('aria-disabled', String(strip.scrollLeft >= strip.scrollWidth - strip.clientWidth - 1));
    };
    [previous, next].filter(Boolean).forEach(button => button.addEventListener('click', () => {
      if (button.getAttribute('aria-disabled') === 'true') return;
      const [first, second] = strip.children;
      const step = second ? second.getBoundingClientRect().left - first.getBoundingClientRect().left : 320;
      strip.scrollBy({
        left: Number(button.dataset.photoStep) * step,
        behavior: util.prefersReducedMotion() ? 'instant' : 'smooth',
      });
    }));
    strip.addEventListener('scroll', update, { passive: true });
    strip.addEventListener('pointerdown', event => {
      if (!event.isPrimary || event.button !== 0 || event.pointerType === 'touch') return;
      drag = { pointerId: event.pointerId, startX: event.clientX, startScrollLeft: strip.scrollLeft, moved: false };
      strip.classList.add('is-dragging');
      window.addEventListener('pointermove', moveDrag, { passive: false });
      window.addEventListener('pointerup', finishDrag);
      window.addEventListener('pointercancel', finishDrag);
    });
    strip.addEventListener('dragstart', event => event.preventDefault());
    update();
  }

  util.$$<HTMLElement>('[data-story-lb]', host).forEach(img => {
    const open = () => {
      if (suppressClick) return;
      lightbox(photos, Number(img.dataset.storyLb) || 0);
    };
    img.addEventListener('click', open);
    img.addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); open(); } });
  });
}

/* ---------------- 目的地专题文章阅读 ---------------- */
function browseStoryArticle(params: Record<string, string>, isDestroyed: () => boolean): void {
  const app = util.$('#app')!;
  app.innerHTML = '<div class="page destination-story-reader"><p class="destination-loading" role="status">正在加载路线故事与实景照片…</p></div>';
  const host = util.$('.destination-story-reader', app)!;

  void routeRepo.getRouteDetail(params.article).then(route => {
    if (isDestroyed() || !host.isConnected) return;
    if (!route) {
      host.innerHTML = '<div class="empty-state"><h2>找不到这条路线记录</h2><a class="btn btn-primary" href="#/share">返回行程故事</a></div>';
      return;
    }
    const destination = destinationFor(route);
    const photos = route.galleryPhotos || [];
    const story = storyFor(route, photos);
    const references = (story.references || []).map(item =>
      `<li><a href="${util.esc(item.url)}" target="_blank" rel="noopener noreferrer">${util.esc(item.label)}</a></li>`
    ).join('');
    const facts: Array<[string, string]> = [
      ['路线', route.name],
      ['所在地区', route.location || destination],
      ['距离', distanceText(route)],
      ['累计爬升', route.gain != null ? `${route.gain} m` : '未提供'],
      ['起点', route.start || '数据未提供'],
      ['终点', route.end || '数据未提供'],
      ['数据类型', route.source === 'afcd' ? '公开步道轨迹' : route.source === 'osm' ? 'OSM 开源实测' : route.source === 'demo' ? '示例轨迹' : '路线轨迹'],
    ];
    const back = '#/share?destination=' + encodeURIComponent(destination);
    const byline = curatedStories.has(route.id)
      ? (route.source === 'demo' ? 'WALK EARTH · 风景资料专题 · 示例轨迹' : 'WALK EARTH · 编辑整理')
      : route.source === 'demo' ? 'WALK EARTH · 示例路线，非实测记录' : route.source === 'osm' ? 'WALK EARTH · OpenStreetMap 实测记录' : 'WALK EARTH · 路线目录';

    host.innerHTML = `<article class="destination-reader-layout">
      <main class="destination-reader-main">
        <nav class="destination-breadcrumb" aria-label="面包屑"><a href="#/share">行程故事</a><span>/</span><a href="${back}">${util.esc(destination)}</a></nav>
        <header class="destination-reader-heading"><h1>${util.esc(story.title)}</h1><p>${util.esc(story.dek || route.location || destination)}</p></header>
        ${articlePhotos(photos)}
        <p class="destination-reader-intro">${util.esc(story.intro)}</p>
        <div class="destination-reader-byline"><span>${byline}</span><span class="mono-num">${util.esc(distanceText(route))}</span></div>
        ${(story.sections || []).map((section, idx) => `<section class="destination-reader-section">
          <span class="destination-section-index">${String(idx + 1).padStart(2, '0')} · ${util.esc(section.tag || '途中观察')}</span>
          <h2>${util.esc(section.title)}</h2>
          <p>${util.esc(section.body)}</p>
        </section>`).join('')}
        <section class="destination-source-block">
          <h2>资料与影像来源</h2>
          ${references ? `<ul>${references}</ul>` : '<p>本条记录依据路线目录整理，路线来源详见下方数据标注。</p>'}
          ${photos.map(p => `<p class="destination-image-credit"><strong>${util.esc(p.place || p.alt)}</strong> · ${photoCredits(p)}</p>`).join('')}
          ${route.credit ? `<p class="destination-image-credit">${routeCreditMarkup(route.credit)}</p>` : ''}
        </section>
        <div class="destination-reader-actions">
          <a class="btn btn-primary" href="#/route/${encodeURIComponent(route.id)}">查看地图与路线详情</a>
          <a class="btn btn-ghost" href="${back}">返回${util.esc(destination)}故事</a>
        </div>
      </main>
      <aside class="destination-reader-aside">
        <span class="eyebrow">ROUTE NOTES</span>
        <h2>路线信息</h2>
        <dl>${facts.map(([label, val]) => `<div><dt>${util.esc(label)}</dt><dd>${util.esc(val)}</dd></div>`).join('')}</dl>
        <div class="destination-reader-map">${art.trackColored(routeRepo.displaySegments(route), route.surfaces, 560, 260)}</div>
        <p>地图用于路线概览；现场开放状况与行走条件请以管理方最新信息为准。</p>
      </aside>
    </article>`;
    bindArticlePhotos(host, photos);
  });
}

/* ---------------- 个人轨迹 3:4 行迹明信片 Canvas 渲染器 ---------------- */
function drawPostcardCanvas(
  canvas: HTMLCanvasElement,
  info: { title: string; subtitle: string; date: string; distance: number; gainText: string; segments: TrackSegment[]; note: string }
): void {
  const W = 1080, H = 1440;
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext('2d');
  if (!ctx) return;

  ctx.fillStyle = '#F6F5F0';
  ctx.fillRect(0, 0, W, H);
  ctx.strokeStyle = '#DDD8C9';
  ctx.lineWidth = 3;
  ctx.strokeRect(44, 44, W - 88, H - 88);

  ctx.fillStyle = '#145342';
  ctx.font = '700 22px -apple-system, BlinkMacSystemFont, "PingFang SC", sans-serif';
  ctx.fillText('WALK EARTH · 行迹测绘志', 84, 108);
  ctx.fillStyle = '#66756E';
  ctx.font = '600 22px ui-monospace, Menlo, monospace';
  ctx.textAlign = 'right';
  ctx.fillText(info.date, W - 84, 108);
  ctx.textAlign = 'left';

  ctx.fillStyle = '#16241F';
  ctx.font = '700 54px "Source Han Serif SC", "Noto Serif CJK SC", "Songti SC", Georgia, serif';
  const title = info.title.length > 16 ? info.title.slice(0, 16) + '…' : info.title;
  ctx.fillText(title, 84, 196);

  ctx.fillStyle = '#66756E';
  ctx.font = '500 26px -apple-system, BlinkMacSystemFont, "PingFang SC", sans-serif';
  ctx.fillText(info.subtitle, 84, 244);

  const boxX = 84, boxY = 286, boxW = W - 168, boxH = 650;
  ctx.fillStyle = '#EFECE3';
  ctx.fillRect(boxX, boxY, boxW, boxH);
  ctx.strokeStyle = '#D5D0C1';
  ctx.lineWidth = 2;
  ctx.strokeRect(boxX, boxY, boxW, boxH);

  ctx.strokeStyle = 'rgba(20, 83, 66, 0.08)';
  ctx.lineWidth = 1.5;
  for (let x = boxX + 76; x < boxX + boxW; x += 76) {
    ctx.beginPath(); ctx.moveTo(x, boxY); ctx.lineTo(x, boxY + boxH); ctx.stroke();
  }
  for (let y = boxY + 76; y < boxY + boxH; y += 76) {
    ctx.beginPath(); ctx.moveTo(boxX, y); ctx.lineTo(boxX + boxW, y); ctx.stroke();
  }

  const segs = geo.normalizeSegments(info.segments);
  const allPts = geo.flattenSegments(segs);
  if (allPts.length > 1) {
    const bounds = geo.bounds(allPts);
    const pad = 74;
    const drawSeg = (lineWidth: number, strokeColor: string) => {
      ctx.strokeStyle = strokeColor;
      ctx.lineWidth = lineWidth;
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      segs.forEach(seg => {
        const proj = geo.project(seg, boxW, boxH, pad, bounds);
        ctx.beginPath();
        proj.forEach((p, idx) => {
          if (idx === 0) ctx.moveTo(boxX + p[0], boxY + p[1]);
          else ctx.lineTo(boxX + p[0], boxY + p[1]);
        });
        ctx.stroke();
      });
    };
    drawSeg(15, 'rgba(255,255,255,0.85)');
    drawSeg(8.5, '#1A6953');

    const firstProj = geo.project(segs[0], boxW, boxH, pad, bounds);
    const lastProj = geo.project(segs[segs.length - 1], boxW, boxH, pad, bounds);
    const s = firstProj[0], e = lastProj[lastProj.length - 1];
    ctx.beginPath(); ctx.arc(boxX + s[0], boxY + s[1], 13, 0, Math.PI * 2);
    ctx.fillStyle = '#FFFFFF'; ctx.fill(); ctx.lineWidth = 5; ctx.strokeStyle = '#1A6953'; ctx.stroke();
    ctx.beginPath(); ctx.arc(boxX + e[0], boxY + e[1], 13, 0, Math.PI * 2);
    ctx.fillStyle = '#D96B27'; ctx.fill(); ctx.lineWidth = 4; ctx.strokeStyle = '#FFFFFF'; ctx.stroke();
  }

  const eles = allPts.map(p => p[2]).filter((v): v is number => Number.isFinite(v));
  let cursorY = boxY + boxH + 46;
  if (eles.length === allPts.length && eles.length > 4) {
    const eMin = Math.min(...eles), eMax = Math.max(...eles), eSpan = Math.max(1, eMax - eMin);
    const eh = 96;
    ctx.beginPath();
    ctx.moveTo(boxX, cursorY + eh);
    for (let i = 0; i < eles.length; i++) {
      const x = boxX + (i / (eles.length - 1)) * boxW;
      const y = cursorY + eh - ((eles[i] - eMin) / eSpan) * (eh - 12);
      ctx.lineTo(x, y);
    }
    ctx.lineTo(boxX + boxW, cursorY + eh);
    ctx.closePath();
    ctx.fillStyle = 'rgba(26, 105, 83, 0.12)';
    ctx.fill();

    ctx.beginPath();
    for (let i = 0; i < eles.length; i++) {
      const x = boxX + (i / (eles.length - 1)) * boxW;
      const y = cursorY + eh - ((eles[i] - eMin) / eSpan) * (eh - 12);
      if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
    }
    ctx.strokeStyle = '#1A6953';
    ctx.lineWidth = 4;
    ctx.stroke();
    cursorY += eh + 42;
  }

  ctx.strokeStyle = '#DDD8C9';
  ctx.lineWidth = 2;
  ctx.beginPath(); ctx.moveTo(boxX, cursorY); ctx.lineTo(boxX + boxW, cursorY); ctx.stroke();

  const stats: Array<[string, string]> = [
    ['DISTANCE', info.distance + ' km'],
    ['ELEVATION GAIN', info.gainText],
    ['WAYPOINTS', String(allPts.length)],
  ];
  const colW = boxW / 3;
  stats.forEach(([label, val], i) => {
    const x = boxX + i * colW;
    ctx.fillStyle = '#66756E';
    ctx.font = '700 18px -apple-system, BlinkMacSystemFont, sans-serif';
    ctx.fillText(label, x, cursorY + 42);
    ctx.fillStyle = '#16241F';
    ctx.font = '700 44px ui-monospace, Menlo, "PingFang SC", sans-serif';
    ctx.fillText(val, x, cursorY + 98);
  });

  const noteText = (info.note || '一步一步，把走过的山野留成可回看的轨迹。').trim();
  ctx.fillStyle = '#3D4E47';
  ctx.font = '400 25px "Source Han Serif SC", "Noto Serif CJK SC", "Songti SC", Georgia, serif';
  const clipped = noteText.length > 36 ? noteText.slice(0, 36) + '…' : noteText;
  ctx.fillText(clipped, boxX, H - 128);

  ctx.fillStyle = '#929E97';
  ctx.font = '600 19px ui-monospace, Menlo, sans-serif';
  ctx.fillText('WGS-84 TRACK ARCHIVE · WALKEARTH', boxX, H - 78);
}

/* ---------------- 个人轨迹故事 & 海报工坊 ---------------- */
function renderPersonalStory(params: Record<string, string>, isDestroyed: () => boolean): void {
  const app = util.$('#app')!;
  app.innerHTML = '<div class="page my-page"><div class="empty-state">正在载入个人轨迹…</div></div>';

  void trackStorage.init().then(async () => {
    if (isDestroyed()) return;
    const found = trackStorage.read().find(t => t.id === params.id);
    if (!found) {
      app.innerHTML = '<div class="page my-page"><div class="empty-state"><h2>当前浏览器没有这条轨迹</h2><p class="tiny">个人轨迹保存在本地浏览器中，请先在「我的轨迹」中打开或导入。</p><a class="btn btn-primary" href="#/my-tracks" style="margin-top:12px">返回我的轨迹</a></div></div>';
      return;
    }

    let segs = geo.normalizeSegments(found.segments || found.points);
    let surfaces = found.surfaces;
    let credit = found.credit;
    if (!segs.length && found.source === 'follow' && found.routeId) {
      try {
        const resolved = await routeRepo.resolveSavedTrack(found);
        segs = resolved.segments;
        surfaces = resolved.surfaces || surfaces;
        credit = resolved.credit || credit;
      } catch {
        if (!isDestroyed()) {
          app.innerHTML = '<div class="page my-page"><div class="empty-state"><h2>无法加载这条跟随路线的轨迹</h2><a class="btn btn-primary" href="#/my-tracks">返回我的轨迹</a></div></div>';
        }
        return;
      }
    }
    if (isDestroyed()) return;

    const pts = geo.flattenSegments(segs);
    if (pts.length < 2) {
      app.innerHTML = '<div class="page my-page"><div class="empty-state"><h2>这条记录没有可展示的轨迹点</h2><a class="btn btn-primary" href="#/my-tracks">返回我的轨迹</a></div></div>';
      return;
    }

    const gainText = found.gain == null ? '未提供' : found.gain + ' m';
    const dateStr = util.fmtDate(found.date || Date.now());
    const maxElevation = pts.reduce((max, p) => (Number.isFinite(p[2]) ? Math.max(max, p[2] as number) : max), -Infinity);
    const defaultNote = found.note || `全长 ${found.distance} km${found.gain == null ? '' : '，累计爬升 ' + found.gain + ' 米'}。这条轨迹以 WGS-84 保存于本地 IndexedDB，可自由编辑手记并导出为独立 HTML 或 3:4 行迹明信片。`;

    app.innerHTML = `<div class="page destination-story-reader">
      <article class="destination-reader-layout">
        <main class="destination-reader-main">
          <nav class="destination-breadcrumb" aria-label="面包屑">
            <a href="#/my-tracks">我的轨迹</a><span>/</span><span>个人行迹手记</span>
          </nav>

          <header class="destination-reader-heading">
            <h1 id="personalStoryTitle">${util.esc(found.name)}</h1>
            <p class="mono-num">${util.esc(found.city || '本地轨迹')} · ${dateStr} · ${found.distance} km · 爬升 ${gainText}</p>
          </header>

          <div class="personal-story-hero-card">
            <div class="personal-story-map">
              ${art.trackColored(segs, surfaces, 900, 460)}
              <div class="personal-story-map-tag mono-num">
                ${icon('route', 13)} ${pts.length} 航点${segs.length > 1 ? ` · ${segs.length} 段` : ''} · WGS-84
              </div>
            </div>
            <div class="stat-grid" style="border:0;border-top:1px solid var(--line);border-radius:0">
              <div class="stat-cell"><div class="stat-label">总距离</div><div class="stat-value mono-num">${found.distance}<small>km</small></div></div>
              <div class="stat-cell"><div class="stat-label">累计爬升</div><div class="stat-value mono-num ${found.gain == null ? 'is-empty' : ''}">${gainText}</div></div>
              <div class="stat-cell"><div class="stat-label">最高海拔</div><div class="stat-value mono-num ${!Number.isFinite(maxElevation) ? 'is-empty' : ''}">${Number.isFinite(maxElevation) ? Math.round(maxElevation) + '<small>m</small>' : '未提供'}</div></div>
              <div class="stat-cell"><div class="stat-label">记录日期</div><div class="stat-value mono-num" style="font-size:17px">${dateStr}</div></div>
            </div>
          </div>

          <section class="personal-note-editor">
            <div class="eyebrow">FIELD NOTE · 可编辑手记</div>
            <h2 class="h2" style="margin:5px 0 10px">写下这段路线的记录</h2>
            <div style="display:grid;gap:10px">
              <div>
                <label class="field-label" for="psTitleInput">标题</label>
                <input id="psTitleInput" class="field-input" type="text" maxlength="80" value="${util.esc(found.name)}" />
              </div>
              <div>
                <label class="field-label" for="psNoteInput">路线随笔（同步渲染到右侧 3:4 明信片与导出的 HTML）</label>
                <textarea id="psNoteInput" maxlength="400">${util.esc(defaultNote)}</textarea>
              </div>
              <div style="display:flex;gap:8px;flex-wrap:wrap">
                <button class="btn btn-primary btn-sm" type="button" id="psSaveNote">保存手记到本地</button>
                <button class="btn btn-ghost btn-sm" type="button" id="psExportHtml">${icon('download', 14)} 导出独立 HTML 手记</button>
                <a class="btn btn-ghost btn-sm" href="#/workbench?addMine=${encodeURIComponent(found.id)}">${icon('layers', 14)} 在工作台打开</a>
              </div>
            </div>
          </section>

          ${credit ? `<p class="destination-image-credit" style="margin-top:18px">${util.esc(credit)}</p>` : ''}
        </main>

        <aside class="destination-reader-aside">
          <span class="eyebrow">POSTCARD STUDIO</span>
          <h2>行迹明信片（3:4）</h2>
          <p style="margin:0 0 10px">纯浏览器本地生成 1080×1440 高清 PNG，适合分享到朋友圈或小红书，不上传任何轨迹数据。</p>
          <div class="poster-preview-box">
            <div class="poster-canvas-frame">
              <canvas id="posterCanvas" aria-label="行迹明信片预览"></canvas>
            </div>
            <button class="btn btn-orange btn-block" type="button" id="btnDownloadPoster">${icon('download', 16)} 下载高清明信片 (PNG)</button>
          </div>
          <div style="margin-top:14px;display:flex;gap:8px">
            <a class="btn btn-ghost btn-sm btn-block" href="#/my-tracks">返回我的轨迹</a>
            <a class="btn btn-ghost btn-sm btn-block" href="#/share">浏览故事库</a>
          </div>
        </aside>
      </article>
    </div>`;

    const canvas = util.$<HTMLCanvasElement>('#posterCanvas')!;
    const titleInput = util.$<HTMLInputElement>('#psTitleInput')!;
    const noteInput = util.$<HTMLTextAreaElement>('#psNoteInput')!;

    const redrawPoster = () => {
      const title = titleInput.value.trim() || found.name;
      const heading = util.$('#personalStoryTitle');
      if (heading) heading.textContent = title;
      drawPostcardCanvas(canvas, {
        title,
        subtitle: `${found.city || '个人轨迹'} · ${segs.length > 1 ? segs.length + ' 段轨迹' : 'WGS-84 轨迹存档'}`,
        date: dateStr,
        distance: found.distance,
        gainText,
        segments: segs,
        note: noteInput.value.trim(),
      });
    };

    const debouncedRedraw = util.debounce(redrawPoster, 180);
    titleInput.addEventListener('input', debouncedRedraw);
    noteInput.addEventListener('input', debouncedRedraw);
    redrawPoster();

    util.$('#psSaveNote')?.addEventListener('click', async () => {
      const nextTitle = titleInput.value.trim() || found.name;
      const nextNote = noteInput.value.trim();
      if (await trackStorage.update(found.id, { name: nextTitle, note: nextNote })) {
        found.name = nextTitle;
        found.note = nextNote;
        redrawPoster();
        toast('手记与标题已保存到本地 IndexedDB');
      }
    });

    util.$('#btnDownloadPoster')?.addEventListener('click', () => {
      redrawPoster();
      canvas.toBlob(blob => {
        if (!blob) { toast('海报生成失败'); return; }
        const safeName = (titleInput.value.trim() || found.name).replace(/[\\/:*?"<>|·\s]+/g, '_');
        util.download(blob, safeName + '_行迹明信片.png', 'image/png');
        toast('已导出 1080×1440 高清行迹明信片');
      }, 'image/png');
    });

    util.$('#psExportHtml')?.addEventListener('click', () => {
      const title = util.esc(titleInput.value.trim() || found.name);
      const note = util.esc(noteInput.value.trim() || defaultNote).replace(/\n/g, '<br/>');
      const html = `<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${title} · 行迹 WalkEarth</title>
<style>body{font:16px/1.85 "Source Han Serif SC","Songti SC",Georgia,serif;max-width:46rem;margin:auto;padding:2.5rem 1.5rem;background:#f6f5f0;color:#16241f}
h1{font-size:2rem;margin:0 0 .5rem}.meta{font:600 13px/1.5 ui-monospace,Menlo,sans-serif;color:#66756e;margin-bottom:1.5rem}
.map{border:1px solid #e2dfd5;border-radius:12px;overflow:hidden;margin:1.5rem 0}svg{display:block;width:100%;height:auto}
footer{margin-top:2.5rem;padding-top:1rem;border-top:1px solid #e2dfd5;font:12px/1.6 system-ui;color:#66756e}</style>
<h1>${title}</h1>
<div class="meta">${dateStr} · ${found.distance} km · 爬升 ${gainText} · ${pts.length} 个航点（WGS-84）</div>
<div class="map">${art.trackColored(segs, surfaces, 900, 440)}</div>
<p>${note}</p>
<footer>由行迹 WalkEarth 本地导出${credit ? ' · ' + util.esc(credit) : ''}</footer></html>`;
      util.download(html, (titleInput.value.trim() || found.name).replace(/[\\/:*?"<>|·\s]+/g, '_') + '_行程手记.html', 'text/html;charset=utf-8');
      toast('独立 HTML 手记已导出');
    });
  });
}

export function renderSharePage(params: Record<string, string> = {}): () => void {
  let destroyed = false;
  const isDestroyed = () => destroyed;
  if (params.article) browseStoryArticle(params, isDestroyed);
  else if (params.id) renderPersonalStory(params, isDestroyed);
  else browseStories(params, isDestroyed);
  return () => { destroyed = true; };
}
