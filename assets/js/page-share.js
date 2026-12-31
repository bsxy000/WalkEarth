/* ============================================================
   page-share.js — 行程故事 & 个人行迹明信片海报生成器
   统一编辑式阅读语言：目的地专题 + 实景灯箱 + 个人轨迹 3:4 PNG 海报导出
   ============================================================ */
(function (global) {
  'use strict';
  const WE = global.WE, util = WE.util, geo = WE.geo;

  const hkRegions = {
    '香港島': '港岛', '西貢': '西贡', '西贡': '西贡', '大嶼山': '大屿山',
    '新界北區': '新界北', '新界中區': '新界中', '新界西區': '新界西'
  };
  const curatedStories = new Map((WE.destinationStories || []).map(story => [story.routeId, story]));

  function destinationFor(route) {
    if (route.source === 'afcd') {
      const region = (route.location || '').split('·').pop().trim();
      return '香港 · ' + (hkRegions[region] || region || '其他');
    }
    if (route.id === 'maclehose') return '香港 · 西贡';
    return route.city || route.province || '其他目的地';
  }

  function storyFor(route, photos) {
    const curated = curatedStories.get(route.id);
    if (curated) return curated;
    const start = route.start || '路线起点';
    const end = route.end || '路线终点';
    const distance = route.distance == null ? '长度未提供' : '官方标示 ' + route.distance + ' 公里';
    const creditUrl = (route.credit || '').match(/https?:\/\/[^\s)）]+/)?.[0];
    let sections;
    if (route.source === 'afcd') {
      const photo = (photos || [])[0];
      const photoLabel = photo ? (photo.caption || photo.place) : '';
      sections = [
        { title: '步道名片：' + route.name, body: '渔护署公开的郊野公园远足径资料将这条路线归入“' + (route.tags || []).slice(0, 1).join('') + '”，由“' + start + '”前往“' + end + '”，' + distance + '。详情页地图用于查看公开轨迹范围；出发前请再确认现场开放与改道信息。', tag: '路线信息' },
        { title: '在地名之间观察地形', body: '从“' + start + '”走向“' + end + '”，请留意路线沿途的高低变化、林荫、水岸或开阔处，并将当日天气与步道状态记下来。目录信息说明线路范围，现场体验则由出发当天补全。', tag: '途中观察' },
        { title: '配图标注的是哪里', body: photoLabel
          ? '本页配图标注为“' + photoLabel + '”。请按图注区分沿线实景、目的地参考景观和所在区域参考景观；参考照片用于补充地方风貌，不代表已经核实位于这条轨迹线上。'
          : '目前还没有找到可用的实景照片。本条记录保留公开路线资料，后续可以补充已确认地点并获得许可的影像。', tag: '影像说明' }
      ];
    } else {
      sections = [
        { title: '路线说明', body: route.desc || ('从' + start + '出发，沿线路抵达' + end + '。距离 ' + (route.distance == null ? '未提供' : route.distance) + ' 公里。'), tag: '路线信息' }
      ].concat((route.highlights || []).slice(0, 3).map((body, index) => ({
        title: ['沿途看点', '行走提示', '出发前记录'][index], body, tag: '编辑提示'
      })));
    }
    return {
      destination: destinationFor(route), routeId: route.id,
      title: route.name + ' · 风景手记',
      dek: [route.location, route.distance == null ? '' : route.distance + ' 公里'].filter(Boolean).join(' · '),
      intro: route.desc || ('从' + start + '走向' + end + '，沿途景观和实际路况以公开轨迹、现场路牌及当天开放信息为准。'),
      sections,
      references: creditUrl ? [{ label: route.source === 'afcd' ? '路线数据来源' : '路线资料', url: creditUrl }] : route.source === 'afcd' ? [
        { label: '渔护署郊野公园远足径数据（CSDI）', url: 'https://portal.csdi.gov.hk/csdi-webpage/dataset/afcd_rcd_1665568199103_4360' },
        { label: '渔护署郊野乐行：路线资讯与最新通告', url: 'https://www.hiking.gov.hk/trail' }
      ] : []
    };
  }

  function largestPhotoVariant(photo) {
    return (photo.variants || []).reduce((best, item) => !best || item.width > best.width ? item : best, null);
  }

  function photoImage(photo, className, sizes, lbIndex) {
    const largest = largestPhotoVariant(photo);
    if (!largest) return '';
    const srcset = (photo.variants || []).slice().sort((a, b) => a.width - b.width)
      .map(variant => variant.url + ' ' + variant.width + 'w').join(', ');
    const lbAttr = lbIndex != null ? ' data-story-lb="' + lbIndex + '" tabindex="0" role="button"' : '';
    return '<img class="' + (className || '') + '" src="' + util.esc(largest.url) + '"' +
      (srcset ? ' srcset="' + util.esc(srcset) + '"' : '') +
      ' sizes="' + util.esc(sizes || '100vw') + '" alt="' + util.esc(photo.alt || photo.place) +
      '" width="' + largest.width + '" height="' + largest.height + '" loading="lazy" decoding="async"' + lbAttr + '>';
  }

  function photoCredits(photo) {
    const src = util.safeUrl(photo.sourceUrl);
    const lic = util.safeUrl(photo.licenseUrl);
    return '<span>摄影 ' + util.esc(photo.author || '作者见原图页') +
      (src ? ' · <a href="' + util.esc(src) + '" rel="noopener noreferrer" target="_blank">原图与来源</a>' : '') +
      (lic ? ' · <a href="' + util.esc(lic) + '" rel="noopener noreferrer" target="_blank">' + util.esc(photo.licenseName || '许可') + '</a>' : '') +
      (photo.changes ? ' · ' + util.esc(photo.changes) : '') + '</span>';
  }

  function routeCreditMarkup(credit) {
    const links = [];
    const pattern = /https?:\/\/[^\s)）]+/g;
    let match;
    while ((match = pattern.exec(credit)) !== null) links.push(match[0]);
    let markup = util.esc(credit);
    links.forEach((url, index) => {
      markup = markup.replace(util.esc(url), '<a href="' + util.esc(url) +
        '" target="_blank" rel="noopener noreferrer">' + (index === 0 ? '路线数据来源' : '使用条款') + '</a>');
    });
    return markup;
  }

  function distanceText(route) {
    return route.distance == null ? '长度未提供' : route.distance + ' km';
  }
  function storyUrl(route) {
    return '#/share?article=' + encodeURIComponent(route.id) + '&destination=' + encodeURIComponent(destinationFor(route));
  }
  function routeUrl(route) {
    return '#/route/' + encodeURIComponent(route.id);
  }
  function storyActions(route) {
    return '<div class="destination-story-actions"><a class="btn btn-soft btn-sm" href="' + storyUrl(route) +
      '">阅读故事</a><a class="btn btn-primary btn-sm" href="' + routeUrl(route) + '">路线详情</a></div>';
  }

  /* ---------------- 目的地故事目录 ---------------- */
  function browseStories(params) {
    const routes = WE.data.routes;
    const groups = new Map();
    for (const route of routes) {
      const destination = destinationFor(route);
      if (!groups.has(destination)) groups.set(destination, []);
      groups.get(destination).push(route);
    }
    const priority = ['香港 · 港岛', '香港 · 西贡', '香港 · 大屿山', '香港 · 新界北', '香港 · 新界中', '香港 · 新界西'];
    const destinations = Array.from(groups.keys()).sort((a, b) => {
      const ai = priority.indexOf(a), bi = priority.indexOf(b);
      if (ai !== -1 || bi !== -1) return (ai === -1 ? 99 : ai) - (bi === -1 ? 99 : bi);
      return a.localeCompare(b, 'zh-CN');
    });
    const selected = destinations.includes(params.destination) ? params.destination : destinations[0];
    const selectedRoutes = (groups.get(selected) || []).sort((a, b) =>
      Number(curatedStories.has(b.id)) - Number(curatedStories.has(a.id)) || a.name.localeCompare(b.name, 'zh-CN'));
    const selectedCount = selectedRoutes.length;
    const destinationLinks = destinations.map(city => '<a href="#/share?destination=' + encodeURIComponent(city) + '" ' +
      (city === selected ? 'aria-current="page"' : '') + '><span>' + util.esc(city) +
      '</span><small>' + groups.get(city).length + '</small></a>').join('');
    const routeLinks = selectedRoutes.map(route => '<a href="' + routeUrl(route) + '"><span>' +
      util.esc(route.name) + '</span><small>' + util.esc(distanceText(route)) + '</small></a>').join('');
    const app = util.$('#app');
    if (!selectedCount) {
      app.innerHTML = '<div class="page destination-stories"><h1 class="h1">行程故事</h1><p>暂无路线记录</p></div>';
      return;
    }
    app.innerHTML = '<div class="page destination-stories">' +
      '<header class="destination-header"><div><span class="eyebrow">FIELD NOTES · WALK EARTH</span>' +
      '<h1 class="h1">行程故事</h1><p>路线的另一种读法：山径、河岸、建筑与途中值得记下的风景。</p></div>' +
      '<div class="destination-total"><strong>' + routes.length + '</strong><span>条路线记录</span></div></header>' +
      '<div class="destination-layout"><aside class="destination-sidebar">' +
      '<section><h2 class="destination-tabs-label">目的地 <small>' + destinations.length + '</small></h2>' +
      '<nav class="destination-tabs" aria-label="按目的地浏览故事">' + destinationLinks + '</nav></section>' +
      '<section><h2 class="destination-tabs-label">当前目的地路线 <small>' + selectedCount + '</small></h2>' +
      '<nav class="destination-sidebar-routes" aria-label="' + util.esc(selected) + '路线详情">' + routeLinks + '</nav></section>' +
      '</aside><details class="destination-mobile-picker"><summary><span>目的地分类</span><strong>' +
      util.esc(selected) + '</strong><small>' + selectedCount + ' 条路线</small></summary>' +
      '<div class="destination-mobile-options" aria-label="选择目的地">' + destinationLinks +
      '</div></details><section class="destination-articles" aria-label="' + util.esc(selected) + '路线故事">' +
      '<p class="destination-loading" role="status">正在整理沿线风景…</p></section></div></div>';

    const tabs = util.$('.destination-tabs', app);
    const selectedTab = tabs.querySelector('[aria-current="page"]');
    if (selectedTab && tabs.clientHeight) {
      const tabsRect = tabs.getBoundingClientRect();
      const tabRect = selectedTab.getBoundingClientRect();
      if (tabRect.bottom > tabsRect.bottom) tabs.scrollTop = tabRect.bottom - tabsRect.bottom;
    }
    const host = util.$('.destination-articles', app);
    WE.scenery.load().then(catalog => {
      if (!host.isConnected) return;
      const entries = selectedRoutes.map(route => ({ route, story: storyFor(route) }));
      const featured = entries[0];
      const featurePhoto = WE.scenery.select(catalog, featured.route)[0];
      const tags = (featured.route.tags || []).slice(0, 3);
      const featureMedia = featurePhoto
        ? '<figure class="destination-feature-media">' + photoImage(featurePhoto, '', '(max-width: 860px) 100vw, 58vw') +
          '<figcaption><strong>' + util.esc(featurePhoto.caption || featurePhoto.place) + '</strong>' + photoCredits(featurePhoto) + '</figcaption></figure>'
        : '<div class="destination-feature-placeholder" aria-hidden="true"></div>';
      const otherEntries = entries.slice(1);
      host.innerHTML = '<header class="destination-section-heading"><div><span class="eyebrow">DESTINATION / ' +
        entries.length + ' ROUTES</span><h2>' + util.esc(selected) + '</h2></div>' +
        '<p>已收录路线都会生成独立记录页；资料经过核实的专题文章会标注引用来源。</p></header>' +
        '<article class="destination-feature">' + featureMedia +
        '<div class="destination-feature-copy"><span class="story-editor-mark">' +
        (curatedStories.has(featured.route.id) ? '编辑精选' : featured.route.source === 'afcd' ? '公开路线记录' : featured.route.source === 'demo' ? '示例路线' : '路线记录') +
        '</span><h3>' + util.esc(featured.story.title) + '</h3><p class="destination-feature-dek">' +
        util.esc(featured.story.dek || featured.route.location || selected) + '</p><p class="destination-feature-intro">' +
        util.esc(featured.story.intro) + '</p><div class="destination-route-meta mono-num"><span>' +
        util.esc(distanceText(featured.route)) + '</span><span>' +
        (featured.route.source === 'demo' ? '示例轨迹' : featured.route.source === 'afcd' ? '官方公开步道' : '路线轨迹') +
        '</span></div>' + (tags.length ? '<div class="destination-tags">' + tags.map(tag => '<span>' + util.esc(tag) + '</span>').join('') + '</div>' : '') +
        storyActions(featured.route) + '</div></article>' +
        (otherEntries.length ? '<div class="destination-list-heading"><h3>更多路线记录</h3><span>' + otherEntries.length +
          ' 条</span></div><div class="destination-route-list">' + otherEntries.map(({ route, story }) => {
            const photo = WE.scenery.select(catalog, route)[0];
            return '<article class="destination-route-row"><a class="destination-route-thumb" href="' +
              storyUrl(route) + '" tabindex="-1" aria-hidden="true">' +
              (photo ? photoImage(photo, '', '(max-width: 700px) 36vw, 150px') : '') +
              '</a><div class="destination-route-copy"><span class="story-editor-mark">' +
              (curatedStories.has(route.id) ? '编辑精选' : route.source === 'afcd' ? '官方步道' : '示例路线') +
              '</span><h4><a href="' + storyUrl(route) + '">' + util.esc(story.title) + '</a></h4><p>' +
              util.esc(story.dek || story.intro) + '</p><span class="tiny muted mono-num">' +
              util.esc(distanceText(route)) + ' · ' + util.esc(route.location || selected) +
              '</span></div>' + storyActions(route) + '</article>';
          }).join('') + '</div>' : '') +
        '<p class="destination-method-note">照片均显示作者、原图来源和许可。标注“目的地参考景观”的照片用于介绍附近景观，不代表已核实位于该条轨迹线上。</p>';
    });
  }

  function articlePhotos(photos) {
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

  function bindArticlePhotos(host, photos) {
    let suppressClick = false;
    const strip = util.$('.destination-reader-photo-strip.is-scrollable', host);
    if (strip) {
      const [previous, next] = util.$$('[data-photo-step]', host);
      let drag = null;
      const moveDrag = event => {
        if (!drag || event.pointerId !== drag.pointerId) return;
        const delta = event.clientX - drag.startX;
        if (!drag.moved && Math.abs(delta) > 4) drag.moved = true;
        if (!drag.moved) return;
        strip.scrollLeft = drag.startScrollLeft - delta;
        event.preventDefault();
      };
      const finishDrag = event => {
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
        previous.setAttribute('aria-disabled', strip.scrollLeft <= 1);
        next.setAttribute('aria-disabled', strip.scrollLeft >= strip.scrollWidth - strip.clientWidth - 1);
      };
      [previous, next].forEach(button => button.addEventListener('click', () => {
        if (button.getAttribute('aria-disabled') === 'true') return;
        const [first, second] = strip.children;
        const step = second.getBoundingClientRect().left - first.getBoundingClientRect().left;
        strip.scrollBy({ left: Number(button.dataset.photoStep) * step,
          behavior: util.prefersReducedMotion() ? 'instant' : 'smooth' });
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

    /* 点击或回车在全屏灯箱中查看原图 */
    util.$$('[data-story-lb]', host).forEach(img => {
      const open = () => {
        if (suppressClick) return;
        WE.lightbox(photos, Number(img.dataset.storyLb) || 0);
      };
      img.addEventListener('click', open);
      img.addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); open(); } });
    });
  }

  /* ---------------- 目的地专题文章阅读 ---------------- */
  function browseStoryArticle(params) {
    const route = WE.data.getById(params.article);
    const app = util.$('#app');
    if (!route) {
      app.innerHTML = '<div class="page destination-stories"><div class="empty-state"><h2>找不到这条路线记录</h2><a class="btn btn-primary" href="#/share">返回行程故事</a></div></div>';
      return;
    }
    const destination = destinationFor(route);
    app.innerHTML = '<div class="page destination-story-reader"><p class="destination-loading" role="status">正在加载路线照片…</p></div>';
    const host = util.$('.destination-story-reader', app);
    WE.scenery.load().then(catalog => {
      if (!host.isConnected) return;
      const photos = WE.scenery.select(catalog, route, { limit: Infinity });
      const story = storyFor(route, photos);
      const references = (story.references || []).map(item =>
        '<li><a href="' + util.esc(item.url) + '" target="_blank" rel="noopener noreferrer">' +
        util.esc(item.label) + '</a></li>').join('');
      const facts = [
        ['路线', route.name], ['所在地区', route.location || destination], ['距离', distanceText(route)],
        ['起点', route.start || '数据未提供'], ['终点', route.end || '数据未提供'],
        ['数据类型', route.source === 'afcd' ? '公开步道轨迹' : route.source === 'demo' ? '示例轨迹' : '路线轨迹']
      ];
      const back = '#/share?destination=' + encodeURIComponent(destination);
      host.innerHTML = '<article class="destination-reader-layout"><main class="destination-reader-main">' +
        '<nav class="destination-breadcrumb" aria-label="面包屑"><a href="#/share">行程故事</a><span>/</span>' +
        '<a href="' + back + '">' + util.esc(destination) + '</a></nav>' +
        '<header class="destination-reader-heading"><h1>' + util.esc(story.title) + '</h1><p>' +
        util.esc(story.dek || route.location || destination) + '</p></header>' + articlePhotos(photos) +
        '<p class="destination-reader-intro">' + util.esc(story.intro) + '</p>' +
        '<div class="destination-reader-byline"><span>' +
        (curatedStories.has(route.id) ? (route.source === 'demo' ? 'WALK EARTH · 风景资料专题 · 示例轨迹' : 'WALK EARTH · 编辑整理') : route.source === 'demo' ? 'WALK EARTH · 示例路线，非实测记录' : 'WALK EARTH · 路线目录') +
        '</span><span class="mono-num">' + util.esc(distanceText(route)) + '</span></div>' +
        (story.sections || []).map((section, index) => '<section class="destination-reader-section">' +
          '<span class="destination-section-index">' + String(index + 1).padStart(2, '0') + ' · ' +
          util.esc(section.tag || '途中观察') + '</span><h2>' + util.esc(section.title) + '</h2><p>' +
          util.esc(section.body) + '</p></section>').join('') +
        '<section class="destination-source-block"><h2>资料与影像来源</h2>' +
        (references ? '<ul>' + references + '</ul>' : '<p>本条记录依据路线目录整理，路线来源详见下方官方数据标注。</p>') +
        photos.map(photo => '<p class="destination-image-credit"><strong>' + util.esc(photo.place) +
          '</strong> · ' + photoCredits(photo) + '</p>').join('') +
        (route.credit ? '<p class="destination-image-credit">' + routeCreditMarkup(route.credit) + '</p>' : '') +
        '</section><div class="destination-reader-actions"><a class="btn btn-primary" href="#/route/' +
        encodeURIComponent(route.id) + '">查看地图与路线详情</a><a class="btn btn-ghost" href="' + back +
        '">返回' + util.esc(destination) + '故事</a></div></main>' +
        '<aside class="destination-reader-aside"><span class="eyebrow">ROUTE NOTES</span><h2>路线信息</h2><dl>' +
        facts.map(([label, value]) => '<div><dt>' + util.esc(label) + '</dt><dd>' + util.esc(value) + '</dd></div>').join('') +
        '</dl><div class="destination-reader-map">' + WE.art.trackColored(WE.data.displaySegments(route), route.surfaces, 560, 260) +
        '</div><p>地图用于路线概览；现场开放状况与行走条件请以管理方最新信息为准。</p></aside></article>';
      bindArticlePhotos(host, photos);
    });
  }

  /* ---------------- 个人轨迹 3:4 行迹明信片 Canvas 渲染器 ---------------- */
  function drawPostcardCanvas(canvas, info) {
    const W = 1080, H = 1440;
    canvas.width = W;
    canvas.height = H;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    // 1. 温润矿石纸底色与测绘细框
    ctx.fillStyle = '#F6F5F0';
    ctx.fillRect(0, 0, W, H);
    ctx.strokeStyle = '#DDD8C9';
    ctx.lineWidth = 3;
    ctx.strokeRect(44, 44, W - 88, H - 88);

    // 顶部品牌标与日期
    ctx.fillStyle = '#145342';
    ctx.font = '700 22px -apple-system, BlinkMacSystemFont, "PingFang SC", sans-serif';
    ctx.fillText('WALK EARTH · 行迹测绘志', 84, 108);
    ctx.fillStyle = '#66756E';
    ctx.font = '600 22px ui-monospace, Menlo, monospace';
    ctx.textAlign = 'right';
    ctx.fillText(info.date, W - 84, 108);
    ctx.textAlign = 'left';

    // 标题
    ctx.fillStyle = '#16241F';
    ctx.font = '700 54px "Source Han Serif SC", "Noto Serif CJK SC", "Songti SC", Georgia, serif';
    const title = info.title.length > 16 ? info.title.slice(0, 16) + '…' : info.title;
    ctx.fillText(title, 84, 196);

    ctx.fillStyle = '#66756E';
    ctx.font = '500 26px -apple-system, BlinkMacSystemFont, "PingFang SC", sans-serif';
    ctx.fillText(info.subtitle, 84, 244);

    // 2. 中央测绘轨迹画框
    const boxX = 84, boxY = 286, boxW = W - 168, boxH = 650;
    ctx.fillStyle = '#EFECE3';
    ctx.fillRect(boxX, boxY, boxW, boxH);
    ctx.strokeStyle = '#D5D0C1';
    ctx.lineWidth = 2;
    ctx.strokeRect(boxX, boxY, boxW, boxH);

    // 极淡等高线网格
    ctx.strokeStyle = 'rgba(20, 83, 66, 0.08)';
    ctx.lineWidth = 1.5;
    for (let x = boxX + 76; x < boxX + boxW; x += 76) {
      ctx.beginPath(); ctx.moveTo(x, boxY); ctx.lineTo(x, boxY + boxH); ctx.stroke();
    }
    for (let y = boxY + 76; y < boxY + boxH; y += 76) {
      ctx.beginPath(); ctx.moveTo(boxX, y); ctx.lineTo(boxX + boxW, y); ctx.stroke();
    }

    // 绘制多段轨迹
    const segs = geo.normalizeSegments(info.segments);
    const allPts = geo.flattenSegments(segs);
    if (allPts.length > 1) {
      const bounds = geo.bounds(allPts);
      const pad = 74;
      const drawSeg = (lineWidth, strokeColor) => {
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
      // 起点
      ctx.beginPath(); ctx.arc(boxX + s[0], boxY + s[1], 13, 0, Math.PI * 2);
      ctx.fillStyle = '#FFFFFF'; ctx.fill(); ctx.lineWidth = 5; ctx.strokeStyle = '#1A6953'; ctx.stroke();
      // 终点
      ctx.beginPath(); ctx.arc(boxX + e[0], boxY + e[1], 13, 0, Math.PI * 2);
      ctx.fillStyle = '#D96B27'; ctx.fill(); ctx.lineWidth = 4; ctx.strokeStyle = '#FFFFFF'; ctx.stroke();
    }

    // 3. 海拔迷你剖面（若有）
    const eles = allPts.map(p => p[2]).filter(Number.isFinite);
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

    // 4. 遥测 3 列大数字
    ctx.strokeStyle = '#DDD8C9';
    ctx.lineWidth = 2;
    ctx.beginPath(); ctx.moveTo(boxX, cursorY); ctx.lineTo(boxX + boxW, cursorY); ctx.stroke();

    const stats = [
      ['DISTANCE', info.distance + ' km'],
      ['ELEVATION GAIN', info.gainText],
      ['WAYPOINTS', String(allPts.length)]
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

    // 5. 个人备注摘录 + 底部落款
    const noteText = (info.note || '一步一步，把走过的山野留成可回看的轨迹。').trim();
    ctx.fillStyle = '#3D4E47';
    ctx.font = '400 25px "Source Han Serif SC", "Noto Serif CJK SC", "Songti SC", Georgia, serif';
    const clipped = noteText.length > 36 ? noteText.slice(0, 36) + '…' : noteText;
    ctx.fillText(clipped, boxX, H - 128);

    ctx.fillStyle = '#929E97';
    ctx.font = '600 19px ui-monospace, Menlo, sans-serif';
    ctx.fillText('WGS-84 TRACK ARCHIVE · WALKEARTH', boxX, H - 78);
  }

  /* ---------------- 个人轨迹故事 & 海报工坊（统一为 Field Notes 编辑式设计） ---------------- */
  function renderPersonalStory(params) {
    const app = util.$('#app');
    let mine = WE.storage.read().find(t => t.id === params.id);
    if (!mine) {
      app.innerHTML = '<div class="page my-page"><div class="empty-state"><h2>当前浏览器没有这条轨迹</h2><p class="tiny">个人轨迹保存在本地浏览器中，请先在「我的轨迹」中打开或导入。</p><a class="btn btn-primary" href="#/my-tracks" style="margin-top:12px">返回我的轨迹</a></div></div>';
      return;
    }

    if (mine.source === 'follow' && mine.routeId && !geo.normalizeSegments(mine.segments || mine.points).length) {
      const catalogRoute = WE.data.getById(mine.routeId);
      if (catalogRoute && !WE.data.hasFullTrack(catalogRoute)) {
        app.innerHTML = '<div class="page my-page"><div class="empty-state">正在加载路线轨迹…</div></div>';
        WE.data.ensureTrack(catalogRoute).then(() => renderPersonalStory(params)).catch(() => {
          app.innerHTML = '<div class="page my-page"><div class="empty-state"><h2>无法加载这条跟随路线的轨迹</h2><a class="btn btn-primary" href="#/my-tracks">返回我的轨迹</a></div></div>';
        });
        return;
      }
      if (catalogRoute) {
        mine = Object.assign({}, mine, {
          segments: catalogRoute.segments || [catalogRoute.points],
          points: catalogRoute.points,
          surfaces: catalogRoute.surfaces || mine.surfaces,
          credit: mine.credit || catalogRoute.credit
        });
      }
    }

    const segs = geo.normalizeSegments(mine.segments || mine.points);
    const pts = geo.flattenSegments(segs);
    if (pts.length < 2) {
      app.innerHTML = '<div class="page my-page"><div class="empty-state"><h2>这条记录没有可展示的轨迹点</h2><a class="btn btn-primary" href="#/my-tracks">返回我的轨迹</a></div></div>';
      return;
    }

    const gainText = mine.gain == null ? '未提供' : mine.gain + ' m';
    const dateStr = util.fmtDate(mine.date || Date.now());
    const maxElevation = pts.reduce((max, p) => Number.isFinite(p[2]) ? Math.max(max, p[2]) : max, -Infinity);
    const defaultNote = mine.note || `全长 ${mine.distance} km${mine.gain == null ? '' : '，累计爬升 ' + mine.gain + ' 米'}。这条轨迹以 WGS-84 保存于本地，可自由编辑手记并导出为独立 HTML 或 3:4 行迹明信片。`;

    app.innerHTML = `<div class="page destination-story-reader">
      <article class="destination-reader-layout">
        <main class="destination-reader-main">
          <nav class="destination-breadcrumb" aria-label="面包屑">
            <a href="#/my-tracks">我的轨迹</a><span>/</span><span>个人行迹手记</span>
          </nav>

          <header class="destination-reader-heading">
            <h1 id="personalStoryTitle">${util.esc(mine.name)}</h1>
            <p class="mono-num">${util.esc(mine.city || '本地轨迹')} · ${dateStr} · ${mine.distance} km · 爬升 ${gainText}</p>
          </header>

          <div class="personal-story-hero-card">
            <div class="personal-story-map">
              ${WE.art.trackColored(segs, mine.surfaces, 900, 460)}
              <div class="personal-story-map-tag mono-num">
                ${WE.icon('route', 13)} ${pts.length} 航点${segs.length > 1 ? ` · ${segs.length} 段` : ''} · WGS-84
              </div>
            </div>
            <div class="stat-grid" style="border:0;border-top:1px solid var(--line);border-radius:0">
              <div class="stat-cell"><div class="stat-label">总距离</div><div class="stat-value mono-num">${mine.distance}<small>km</small></div></div>
              <div class="stat-cell"><div class="stat-label">累计爬升</div><div class="stat-value mono-num ${mine.gain == null ? 'is-empty' : ''}">${gainText}</div></div>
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
                <input id="psTitleInput" class="field-input" type="text" maxlength="80" value="${util.esc(mine.name)}" />
              </div>
              <div>
                <label class="field-label" for="psNoteInput">路线随笔（同步渲染到右侧 3:4 明信片与导出的 HTML）</label>
                <textarea id="psNoteInput" maxlength="400">${util.esc(defaultNote)}</textarea>
              </div>
              <div style="display:flex;gap:8px;flex-wrap:wrap">
                <button class="btn btn-primary btn-sm" type="button" id="psSaveNote">保存手记到本地</button>
                <button class="btn btn-ghost btn-sm" type="button" id="psExportHtml">${WE.icon('download', 14)} 导出独立 HTML 手记</button>
                <a class="btn btn-ghost btn-sm" href="#/workbench?addMine=${encodeURIComponent(mine.id)}">${WE.icon('layers', 14)} 在工作台打开</a>
              </div>
            </div>
          </section>

          ${mine.credit ? `<p class="destination-image-credit" style="margin-top:18px">${util.esc(mine.credit)}</p>` : ''}
        </main>

        <aside class="destination-reader-aside">
          <span class="eyebrow">POSTCARD STUDIO</span>
          <h2>行迹明信片（3:4）</h2>
          <p style="margin:0 0 10px">纯浏览器本地生成 1080×1440 高清 PNG，适合分享到朋友圈或小红书，不上传任何轨迹数据。</p>
          <div class="poster-preview-box">
            <div class="poster-canvas-frame">
              <canvas id="posterCanvas" aria-label="行迹明信片预览"></canvas>
            </div>
            <button class="btn btn-orange btn-block" type="button" id="btnDownloadPoster">${WE.icon('download', 16)} 下载高清明信片 (PNG)</button>
          </div>
          <div style="margin-top:14px;display:flex;gap:8px">
            <a class="btn btn-ghost btn-sm btn-block" href="#/my-tracks">返回我的轨迹</a>
            <a class="btn btn-ghost btn-sm btn-block" href="#/share">浏览故事库</a>
          </div>
        </aside>
      </article>
    </div>`;

    const canvas = util.$('#posterCanvas');
    const titleInput = util.$('#psTitleInput');
    const noteInput = util.$('#psNoteInput');

    const redrawPoster = () => {
      const title = titleInput.value.trim() || mine.name;
      util.$('#personalStoryTitle').textContent = title;
      drawPostcardCanvas(canvas, {
        title,
        subtitle: `${mine.city || '个人轨迹'} · ${segs.length > 1 ? segs.length + ' 段轨迹' : 'WGS-84 轨迹存档'}`,
        date: dateStr,
        distance: mine.distance,
        gainText,
        segments: segs,
        note: noteInput.value.trim()
      });
    };

    const debouncedRedraw = util.debounce(redrawPoster, 180);
    titleInput.addEventListener('input', debouncedRedraw);
    noteInput.addEventListener('input', debouncedRedraw);
    redrawPoster();

    util.$('#psSaveNote').addEventListener('click', () => {
      const nextTitle = titleInput.value.trim() || mine.name;
      const nextNote = noteInput.value.trim();
      if (WE.storage.update(mine.id, { name: nextTitle, note: nextNote })) {
        mine.name = nextTitle;
        mine.note = nextNote;
        redrawPoster();
        WE.toast('手记与标题已保存到本地');
      }
    });

    util.$('#btnDownloadPoster').addEventListener('click', () => {
      redrawPoster();
      canvas.toBlob(blob => {
        if (!blob) { WE.toast('海报生成失败'); return; }
        const safeName = (titleInput.value.trim() || mine.name).replace(/[\\/:*?"<>|·\s]+/g, '_');
        util.download(blob, safeName + '_行迹明信片.png', 'image/png');
        WE.toast('已导出 1080×1440 高清行迹明信片');
      }, 'image/png');
    });

    util.$('#psExportHtml').addEventListener('click', () => {
      const title = util.esc(titleInput.value.trim() || mine.name);
      const note = util.esc(noteInput.value.trim() || defaultNote).replace(/\n/g, '<br/>');
      const html = `<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${title} · 行迹 WalkEarth</title>
<style>body{font:16px/1.85 "Source Han Serif SC","Songti SC",Georgia,serif;max-width:46rem;margin:auto;padding:2.5rem 1.5rem;background:#f6f5f0;color:#16241f}
h1{font-size:2rem;margin:0 0 .5rem}.meta{font:600 13px/1.5 ui-monospace,Menlo,sans-serif;color:#66756e;margin-bottom:1.5rem}
.map{border:1px solid #e2dfd5;border-radius:12px;overflow:hidden;margin:1.5rem 0}svg{display:block;width:100%;height:auto}
footer{margin-top:2.5rem;padding-top:1rem;border-top:1px solid #e2dfd5;font:12px/1.6 system-ui;color:#66756e}</style>
<h1>${title}</h1>
<div class="meta">${dateStr} · ${mine.distance} km · 爬升 ${gainText} · ${pts.length} 个航点（WGS-84）</div>
<div class="map">${WE.art.trackColored(segs, mine.surfaces, 900, 440)}</div>
<p>${note}</p>
<footer>由行迹 WalkEarth 本地导出${mine.credit ? ' · ' + util.esc(mine.credit) : ''}</footer></html>`;
      util.download(html, (titleInput.value.trim() || mine.name).replace(/[\\/:*?"<>|·\s]+/g, '_') + '_行程手记.html', 'text/html;charset=utf-8');
      WE.toast('独立 HTML 手记已导出');
    });
  }

  WE.pages = WE.pages || {};
  WE.pages.share = function (params) {
    if (params.article) return browseStoryArticle(params);
    if (!params.id) return browseStories(params);
    return renderPersonalStory(params);
  };

})(window);
