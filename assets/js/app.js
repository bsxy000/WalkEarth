/* ============================================================
   app.js — Hash 路由 / 导航状态 / 应用启动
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
      case 'workbench': page = WE.pages.workbench; break;
      case 'my-tracks': page = WE.pages.my; break;
      case 'share': page = WE.pages.share; params = query; break;
      default: page = WE.pages.search;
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
      setTimeout(() => { const el = util.$('#qInput'); if (el) el.focus(); }, 80);
    });
    util.$('#btnAvatar').addEventListener('click', () => {
      WE.modal({
        title: '行迹 WalkEarth',
        body: `<div class="section-text" style="font-size:13px">
          <p>一个面向中文徒步用户的轨迹产品原型：以 AllTrails 的「地图 + 数据 + 动作」同屏结构为主，叠加两步路的国内路线组织与 komoot 的路面分层。</p>
          <div class="stat-grid" style="margin-top:12px">
            <div class="stat-cell"><div class="stat-label">坐标系</div><div style="font-weight:700;font-size:13px;margin-top:4px">WGS-84 存储 / GCJ-02 展示</div></div>
            <div class="stat-cell"><div class="stat-label">底图</div><div style="font-weight:700;font-size:13px;margin-top:4px">国内合规位置服务</div></div>
          </div>
          <p class="tiny muted" style="margin-top:12px">路线库包含香港渔护署公开步道与标注为模拟的示例路线。个人导入的轨迹保存在当前浏览器。</p>
        </div>`,
        foot: `<button class="btn btn-primary" data-close>知道了</button>`
      });
    });
  }

  function start() { WE.map.ready.then(init); }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start, { once: true });
  else start();

})(window);
