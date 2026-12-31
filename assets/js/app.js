/* ============================================================
   app.js — Hash 路由 / 导航状态 / 零阻塞应用启动
   ============================================================ */
(function (global) {
  'use strict';
  const WE = global.WE, util = WE.util;
  let cleanup = null;

  function parse() {
    let raw = location.hash.replace(/^#/, '') || '/search';
    const qi = raw.indexOf('?');
    let query = {};
    if (qi >= 0) {
      const qs = raw.slice(qi + 1);
      raw = raw.slice(0, qi);
      qs.split('&').forEach(pair => {
        const kv = pair.split('=');
        if (kv[0]) query[decodeURIComponent(kv[0])] = decodeURIComponent(kv[1] || '');
      });
    }
    const parts = raw.split('/').filter(Boolean);
    return { path: '/' + parts.join('/'), parts, query };
  }

  function navKey(path) {
    if (path.indexOf('/route/') === 0) return 'search';
    if (path === '/workbench') return 'workbench';
    if (path === '/my-tracks') return 'my';
    if (path === '/share') return 'share';
    return 'search';
  }

  function route() {
    const { path, parts, query } = parse();
    if (cleanup) { try { cleanup(); } catch (e) {} cleanup = null; }

    let page, params = {};
    switch (parts[0]) {
      case 'route': page = WE.pages.detail; params = { id: decodeURIComponent(parts[1] || '') }; break;
      case 'workbench': page = WE.pages.workbench; params = query; break;
      case 'my-tracks': page = WE.pages.my; break;
      case 'share': page = WE.pages.share; params = query; break;
      default: page = WE.pages.search; params = query;
    }
    try {
      cleanup = page(params) || null;
    } catch (e) {
      console.error(e);
      util.$('#app').innerHTML = `<div class="page my-page"><div class="card" style="padding:30px"><h2 class="h2">页面加载出错</h2><p class="muted">${util.esc(e.message)}</p><a class="btn btn-primary" href="#/search">返回首页</a></div></div>`;
    }
    const key = navKey(path);
    util.$$('[data-route]').forEach(a => a.classList.toggle('active', a.dataset.route === key));
    window.scrollTo({ top: 0, behavior: 'instant' in document.documentElement.style ? 'instant' : 'auto' });
  }

  function init() {
    if (!location.hash) location.hash = '#/search';
    window.addEventListener('hashchange', route);
    route();

    util.$('#btnSearchTop').addEventListener('click', () => {
      if (navKey(parse().path) !== 'search') location.hash = '#/search';
      setTimeout(() => { const el = util.$('#qInput'); if (el) el.focus(); }, 60);
    });
    util.$('#btnAvatar').addEventListener('click', () => {
      const total = WE.data.routes.length;
      const official = WE.data.routes.filter(r => r.source === 'afcd').length;
      const mine = WE.storage.read().length;
      const favs = WE.storage.favoriteIds().length;
      WE.modal({
        title: '关于 · 行迹 WalkEarth',
        body: `<div class="section-text" style="font-size:13.5px">
          <p>面向中文徒步用户的地图与轨迹工具——以当代测绘志的清晰秩序，将发现路线、工作台叠图、个人轨迹与行程故事汇于一处。</p>
          <div class="stat-grid" style="margin-top:14px">
            <div class="stat-cell"><div class="stat-label">已收录路线</div><div class="stat-value mono-num" style="font-size:18px">${total}<small>条（含 ${official} 官方）</small></div></div>
            <div class="stat-cell"><div class="stat-label">本地轨迹 / 收藏</div><div class="stat-value mono-num" style="font-size:18px">${mine} <small>/ ${favs}</small></div></div>
            <div class="stat-cell"><div class="stat-label">坐标基准</div><div style="font-weight:700;font-size:12.5px;margin-top:4px">WGS-84 存 / GCJ-02 显</div></div>
            <div class="stat-cell"><div class="stat-label">当前底图</div><div style="font-weight:700;font-size:12.5px;margin-top:4px">${WE.map.hasSDK ? '腾讯地图 GL' : '等高线示意图'}</div></div>
          </div>
          <p class="tiny muted" style="margin-top:14px">公开步道保留官方版权与原数据说明；程序生成的演示路线显式标注「非实测 · 模拟轨迹」；个人导入轨迹仅保存在当前浏览器。</p>
        </div>`,
        foot: `<button class="btn btn-primary" type="button" data-close>知道了</button>`
      });
    });
  }

  /* 零阻塞启动：不再等待腾讯地图 SDK 超时（原最多 5 秒白屏），地图异步就绪后无缝热升级 */
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init, { once: true });
  else init();

})(window);
