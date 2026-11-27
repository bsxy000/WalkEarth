/* ============================================================
   page-share.js — 行程分享页（轨迹 + 时间轴故事，Relive 式）
   ============================================================ */
(function (global) {
  'use strict';
  const WE = global.WE, util = WE.util;

  WE.pages = WE.pages || {};
  WE.pages.share = function (params) {
    const app = util.$('#app');
    let story, route, mine = null;

    if (params.id) {
      mine = WE.storage.read().find(t => t.id === params.id);
      if (!mine) {
        app.innerHTML = '<div class="page my-page"><div class="empty-state"><h2>当前浏览器没有这条轨迹</h2><p>请向分享者索取导出的故事文件。</p><a href="#/my-tracks">我的轨迹</a></div></div>';
        return;
      }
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
    } else {
      story = WE.data.story;
      route = WE.data.getById(story.routeId);
    }
    if (!route) { app.innerHTML = '<div class="page my-page"><div class="empty-state">找不到分享内容</div></div>'; return; }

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
