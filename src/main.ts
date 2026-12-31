/* ============================================================
   main.ts — Vite + TypeScript 应用入口 / 零阻塞 Hash 路由 / 引擎自检
   ============================================================ */
import './styles/app.css';
import { modal, util } from './core';
import { mapEngine } from './map';
import { renderDetailPage } from './pages/detail';
import { renderMyTracksPage } from './pages/my';
import { renderSearchPage } from './pages/search';
import { renderSharePage } from './pages/share';
import { renderWorkbenchPage } from './pages/workbench';
import { routeRepo } from './repository';
import { trackStorage } from './storage';

let cleanup: (() => void) | null = null;

function parseHash(): { path: string; parts: string[]; query: Record<string, string> } {
  let raw = location.hash.replace(/^#/, '') || '/search';
  const qi = raw.indexOf('?');
  const query: Record<string, string> = {};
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

function navKey(path: string): string {
  if (path.startsWith('/route/')) return 'search';
  if (path === '/workbench') return 'workbench';
  if (path === '/my-tracks') return 'my';
  if (path === '/share') return 'share';
  return 'search';
}

function route(): void {
  const { path, parts, query } = parseHash();
  if (cleanup) {
    try { cleanup(); } catch { /* ignore */ }
    cleanup = null;
  }

  try {
    switch (parts[0]) {
      case 'route':
        cleanup = renderDetailPage({ id: decodeURIComponent(parts[1] || '') });
        break;
      case 'workbench':
        cleanup = renderWorkbenchPage(query);
        break;
      case 'my-tracks':
        cleanup = renderMyTracksPage();
        break;
      case 'share':
        cleanup = renderSharePage(query);
        break;
      default:
        cleanup = renderSearchPage(query);
    }
  } catch (e) {
    console.error(e);
    const app = util.$('#app');
    if (app) {
      app.innerHTML = `<div class="page my-page"><div class="card" style="padding:30px"><h2 class="h2">页面加载出错</h2><p class="muted">${util.esc((e as Error).message)}</p><a class="btn btn-primary" href="#/search">返回首页</a></div></div>`;
    }
  }

  const key = navKey(path);
  util.$$<HTMLElement>('[data-route]').forEach(a => a.classList.toggle('active', a.dataset.route === key));
  window.scrollTo({ top: 0, behavior: 'instant' });
}

async function init(): Promise<void> {
  // 初始化 IndexedDB 本地轨迹库（本地操作约数毫秒，不依赖网络）
  await trackStorage.init();
  // 并行启动空间引擎探测，不阻塞首屏挂载
  void routeRepo.detectEngine();

  if (!location.hash) location.hash = '#/search';
  window.addEventListener('hashchange', route);
  route();

  util.$('#btnSearchTop')?.addEventListener('click', () => {
    if (navKey(parseHash().path) !== 'search') location.hash = '#/search';
    setTimeout(() => { util.$<HTMLInputElement>('#qInput')?.focus(); }, 60);
  });

  util.$('#btnAvatar')?.addEventListener('click', async () => {
    const engine = await routeRepo.detectEngine();
    const counts = routeRepo.sourceCounts;
    const coverage = routeRepo.coverageStats;
    const total = Object.values(counts).reduce((a, b) => a + b, 0);
    const afcd = counts.afcd || 0;
    const osm = counts.osm || 0;
    const mine = trackStorage.read().length;
    const favs = trackStorage.favoriteIds().length;
    modal({
      title: '关于 · 行迹 WalkEarth',
      body: `<div class="section-text" style="font-size:13.5px">
        <p>面向中文徒步用户的全球地图与轨迹工具——国内采用腾讯地图，海外与地形视角自动切入全球 WGS-84 地形/等高线底图。</p>
        <div class="stat-grid" style="margin-top:14px">
          <div class="stat-cell"><div class="stat-label">检索引擎</div><div style="font-weight:740;font-size:13px;margin-top:4px;color:var(--green-700)">${engine === 'postgis' ? 'PostGIS 空间索引' : '离线静态目录'}</div></div>
          <div class="stat-cell"><div class="stat-label">已收录路线</div><div class="stat-value mono-num" style="font-size:17px">${total || '—'}<small>（${afcd} 官 · ${osm} OSM）</small></div></div>
          <div class="stat-cell"><div class="stat-label">全球覆盖</div><div style="font-weight:740;font-size:12.5px;margin-top:4px">${coverage.countries} 国 · ${coverage.regions} 地区</div></div>
          <div class="stat-cell"><div class="stat-label">个人轨迹 / 收藏</div><div class="stat-value mono-num" style="font-size:17px">${mine} <small>/ ${favs} · ${trackStorage.backendName === 'indexeddb' ? 'IDB' : 'LS'}</small></div></div>
        </div>
        <p class="tiny muted" style="margin-top:14px">香港公开步道源自渔农自然护理署（CSDI），内地与海外实测路线源自 OpenStreetMap 及其公开 GPS 轨迹社区（ODbL 1.0），海拔剖面基于 AWS Terrarium 30m DEM 地形模型估算；个人轨迹仅存本机 IndexedDB。</p>
      </div>`,
      foot: `<button class="btn btn-primary" type="button" data-close>知道了</button>`,
    });
  });
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', () => { void init(); }, { once: true });
} else {
  void init();
}
