/* ============================================================
   page-share.js — 行程分享页（轨迹 + 时间轴故事，Relive 式）
   ============================================================ */
(function (global) {
  'use strict';
  const WE = global.WE, util = WE.util;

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

  function photoImage(photo, className, sizes) {
    const largest = largestPhotoVariant(photo);
    if (!largest) return '';
    const srcset = (photo.variants || []).slice().sort((a, b) => a.width - b.width)
      .map(variant => variant.url + ' ' + variant.width + 'w').join(', ');
    return '<img class="' + (className || '') + '" src="' + util.esc(largest.url) + '"' +
      (srcset ? ' srcset="' + util.esc(srcset) + '"' : '') +
      ' sizes="' + util.esc(sizes || '100vw') + '" alt="' + util.esc(photo.alt || photo.place) +
      '" width="' + largest.width + '" height="' + largest.height + '" loading="lazy" decoding="async">';
  }

  function photoCredits(photo) {
    return '<span>摄影 ' + util.esc(photo.author || '作者见原图页') + ' · ' +
      '<a href="' + util.esc(photo.sourceUrl) + '" rel="noopener noreferrer" target="_blank">原图与来源</a> · ' +
      '<a href="' + util.esc(photo.licenseUrl) + '" rel="noopener noreferrer" target="_blank">' +
      util.esc(photo.licenseName || '许可') + '</a>' + (photo.changes ? ' · ' + util.esc(photo.changes) : '') + '</span>';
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
    return '<div class="destination-story-actions"><a class="btn btn-soft" href="' + storyUrl(route) +
      '">阅读故事</a><a class="btn btn-primary" href="' + routeUrl(route) + '">路线详情</a></div>';
  }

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
        util.esc(featured.story.intro) + '</p><div class="destination-route-meta"><span>' +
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
              util.esc(story.dek || story.intro) + '</p><span class="tiny muted">' +
              util.esc(distanceText(route)) + ' · ' + util.esc(route.location || selected) +
              '</span></div>' + storyActions(route) + '</article>';
          }).join('') + '</div>' : '') +
        '<p class="destination-method-note">照片均显示作者、原图来源和许可。标注“目的地参考景观”的照片用于介绍附近景观，不代表已核实位于该条轨迹线上。</p>';
    });
  }

  function articlePhotos(photos) {
    if (!photos.length) return '';
    const multiple = photos.length > 1;
    const sizes = multiple ? '(max-width: 700px) 80vw, 410px' : '(max-width: 750px) 100vw, 720px';
    const controls = multiple ? `<div class="destination-reader-gallery-controls">
      <button class="btn btn-ghost btn-sm" type="button" data-photo-step="-1" aria-label="上一张照片" aria-controls="storyPhotoStrip">←</button>
      <button class="btn btn-ghost btn-sm" type="button" data-photo-step="1" aria-label="下一张照片" aria-controls="storyPhotoStrip">→</button>
    </div>` : '';
    return `<section class="destination-reader-gallery" aria-labelledby="storyPhotosTitle">
      <div class="destination-reader-gallery-head"><h2 id="storyPhotosTitle">故事照片</h2>${controls}</div>
      <div id="storyPhotoStrip" class="destination-reader-photo-strip${multiple ? ' is-scrollable' : ''}"${multiple ? ' tabindex="0" role="group" aria-label="照片卡片，可横向滚动"' : ''}>
        ${photos.map(photo => `<figure>${photoImage(photo, '', sizes)}
          <figcaption><strong>${util.esc(photo.caption || photo.place)}</strong>${photoCredits(photo)}</figcaption>
        </figure>`).join('')}
      </div>
    </section>`;
  }

  function bindArticlePhotos(host) {
    const strip = util.$('.destination-reader-photo-strip.is-scrollable', host);
    if (!strip) return;
    const [previous, next] = util.$$('[data-photo-step]', host);
    let drag = null;
    let suppressClick = false;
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
        window.setTimeout(() => { suppressClick = false; }, 0);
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
        behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth' });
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
    strip.addEventListener('click', event => {
      if (!suppressClick) return;
      suppressClick = false;
      event.preventDefault();
      event.stopPropagation();
    }, true);
    update();
  }

  function browseStoryArticle(params) {
    const route = WE.data.getById(params.article);
    const app = util.$('#app');
    if (!route) {
      app.innerHTML = '<div class="page destination-stories"><div class="empty-state"><h2>找不到这条路线记录</h2><a href="#/share">返回行程故事</a></div></div>';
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
        '</span><span>' + util.esc(distanceText(route)) + '</span></div>' +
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
        '</dl><div class="destination-reader-map">' + WE.art.trackColored(route.points, route.surfaces, 560, 260) +
        '</div><p>地图用于路线概览；现场开放状况与行走条件请以管理方最新信息为准。</p></aside></article>';
      bindArticlePhotos(host);
    });
  }

  WE.pages = WE.pages || {};
  WE.pages.share = function (params) {
    if (params.article) return browseStoryArticle(params);
    if (!params.id) return browseStories(params);
    const app = util.$('#app');
    let story, route, mine = null;

    if (params.id) {
      mine = WE.storage.read().find(t => t.id === params.id);
      if (!mine) {
        app.innerHTML = '<div class="page my-page"><div class="empty-state"><h2>当前浏览器没有这条轨迹</h2><p>请向分享者索取导出的故事文件。</p><a href="#/my-tracks">我的轨迹</a></div></div>';
        return;
      }
    }
    if (mine && mine.source === 'follow' && mine.routeId && !(mine.points && mine.points.length)) {
      const catalogRoute = WE.data.getById(mine.routeId);
      if (catalogRoute && !WE.data.hasFullTrack(catalogRoute)) {
        app.innerHTML = '<div class="page my-page"><div class="empty-state">正在加载路线轨迹…</div></div>';
        WE.data.ensureTrack(catalogRoute).then(() => WE.pages.share(params)).catch(() => {
          app.innerHTML = '<div class="page my-page"><div class="empty-state"><h2>无法加载这条跟随路线的轨迹</h2><a href="#/my-tracks">返回我的轨迹</a></div></div>';
        });
        return;
      }
      if (catalogRoute) mine = Object.assign({}, mine, { points: catalogRoute.points, surfaces: catalogRoute.surfaces || mine.surfaces, credit: mine.credit || catalogRoute.credit });
    }
    if (mine) {
      route = { id: mine.id, name: mine.name, location: mine.city, distance: mine.distance, gain: mine.gain, points: mine.points, credit: mine.credit, surfaces: mine.surfaces, photos: [
        { caption: '出发', svg: WE.art.scene(2, 480, 360, '出发') },
        { caption: '途中', svg: WE.art.scene(4, 480, 360, '途中') },
        { caption: '登顶', svg: WE.art.scene(1, 480, 360, '登顶') }
      ] };
      story = {
        title: mine.name + ' · 一次完整的记录',
        author: '我', date: util.fmtDate(mine.date || Date.now()), avatar: '我',
        lead: `这条路线全长 ${mine.distance} km${mine.gain == null ? '' : '，累计爬升 ' + mine.gain + ' 米'}。每一次抬脚都留在了轨迹里，现在把它讲成一个故事。`,
        chapters: [
          { time: 'START', title: '出发', text: '一切从一个普通的清晨开始。检查装备、确认轨迹、把手机调成省电模式，然后迈出第一步。', photo: 0 },
          { time: 'MIDWAY', title: '在路上', text: '走到中途的时候，风景已经和出发时完全不同。路面在脚下变化，海拔一点点往上走。', photo: 1 },
          { time: 'FINISH', title: '抵达', text: '最后一段总是比想象中更长。但当轨迹闭合的那一刻，所有的疲惫都变成了一个具体的数字。', photo: 2 }
        ]
      };
    }
    if (!route) { app.innerHTML = '<div class="page my-page"><div class="empty-state">找不到分享内容</div></div>'; return; }
    if (!route.points || route.points.length < 2) {
      app.innerHTML = '<div class="page my-page"><div class="empty-state"><h2>这条记录没有可展示的轨迹点</h2><a href="#/my-tracks">返回我的轨迹</a></div></div>';
      return;
    }

    const gainText = route.gain == null ? '未提供' : route.gain + ' m';
    const maxElevation = route.points.reduce((max, p) => Number.isFinite(p[2]) ? Math.max(max, p[2]) : max, -Infinity);
    app.innerHTML = `<div class="page story-page">
      <div class="story-hero">
        <div class="story-hero-bg">${WE.art.scene(route.id.length + 2, 1440, 720, story.title)}</div>
        <div class="story-hero-inner">
          <span class="story-tag">WALK EARTH · 行程故事</span>
          <h1 class="story-title">${util.esc(story.title)}</h1>
          <div class="story-byline">
            <span class="avatar-btn" style="width:30px;height:30px;font-size:12px;display:grid;place-items:center">${util.esc(story.avatar)}</span>
            <b>${util.esc(story.author)}</b><span>·</span><span>${story.date}</span>
            <span>·</span><span>${route.distance} km · 爬升 ${gainText}</span>
          </div>
        </div>
      </div>

      <div class="story-body">
        <p class="story-lead">${util.esc(story.lead)}</p>

        <div class="tl-mini-map" style="margin-bottom:36px">
          ${WE.art.trackColored(route.points, route.surfaces, 900, 400)}
          <div style="position:absolute;left:12px;bottom:11px;background:rgba(255,255,255,.92);padding:6px 10px;border-radius:8px;font-size:11px;font-weight:700;color:var(--green-700)">
            ${WE.icon('route', 13)} 本次轨迹 · ${route.points.length} 个航点
          </div>
        </div>

        ${route.credit ? `<p class="tiny muted">${util.esc(route.credit)}</p>` : ''}
        <div class="timeline">
          ${story.chapters.map(c => `<div class="tl-item">
            <div class="tl-time">${util.esc(c.time)}</div>
            <h3 class="tl-title">${util.esc(c.title)}</h3>
            <p class="tl-text">${util.esc(c.text)}</p>
            ${route.photos[c.photo] ? `<div class="tl-photo">${route.photos[c.photo].svg}</div>` : ''}
          </div>`).join('')}
        </div>

        <div class="card" style="margin-top:8px;padding:18px 20px">
          <div class="eyebrow">DATA</div>
          <h3 class="h3" style="margin:5px 0 10px">这段旅程的数字</h3>
          <div class="stat-grid">
            <div class="stat-cell"><div class="stat-label">总距离</div><div class="stat-value">${route.distance}<small>km</small></div></div>
            <div class="stat-cell"><div class="stat-label">累计爬升</div><div class="stat-value">${gainText}</div></div>
            <div class="stat-cell"><div class="stat-label">航点</div><div class="stat-value">${route.points.length}</div></div>
            <div class="stat-cell"><div class="stat-label">最高海拔</div><div class="stat-value">${Number.isFinite(maxElevation) ? Math.round(maxElevation) + ' m' : '未提供'}</div></div>
          </div>
        </div>
      </div>

      <div class="story-share-bar">
        <button class="btn btn-soft" id="storyCopy">${WE.icon('share', 16)} ${mine ? '导出故事文件' : '复制故事链接'}</button>
        ${WE.data.getById(route.id) ? `<a class="btn btn-ghost" href="#/route/${route.id}">查看路线详情</a>` : '<a class="btn btn-ghost" href="#/my-tracks">我的轨迹</a>'}
        <a class="btn btn-ghost" href="#/search">探索更多路线</a>
      </div>
    </div>`;

    util.$('#storyCopy').addEventListener('click', () => {
      if (mine) {
        const title = util.esc(story.title);
        const chapters = story.chapters.map(c => `<h2>${util.esc(c.title)}</h2><p>${util.esc(c.text)}</p>`).join('');
        const html = `<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
          <title>${title}</title><style>body{font:16px/1.7 system-ui;max-width:48rem;margin:auto;padding:2rem;color:#213a32}svg{width:100%;height:auto}</style>
          <h1>${title}</h1><p>${story.date} · ${route.distance} km · 爬升 ${gainText}</p>
          ${WE.art.trackColored(route.points, [], 900, 400)}<p>${util.esc(story.lead)}</p>${chapters}<footer>${util.esc(route.credit)}</footer></html>`;
        util.download(html, mine.name + ' · 行程故事.html', 'text/html;charset=utf-8');
        return;
      }
      const url = location.href;
      if (navigator.clipboard) navigator.clipboard.writeText(url).then(() => WE.toast('故事链接已复制')).catch(() => WE.toast('复制失败，请手动复制地址'));
      else WE.toast('请手动复制浏览器地址栏链接');
    });
  };

})(window);
