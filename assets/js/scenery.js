(function (global) {
  'use strict';
  const WE = global.WE;
  const base = new URL('../scenery/', document.currentScript.src);
  const groups = {
    '香港島': 'hk-island', '西貢': 'hk-sai-kung', '大嶼山': 'hk-lantau',
    '新界北區': 'hk-north', '新界中區': 'hk-central', '新界西區': 'hk-west'
  };
  const routeGroups = {
    wugongshan: 'pingxiang', 'xihu-trail': 'hangzhou', 'xiangshan-yangtai': 'beijing',
    changpinggou: 'aba', maclehose: 'hk-sai-kung', moganshan: 'huzhou',
    huangshan: 'huangshan', wutongshan: 'shenzhen', 'lanzhou-easy': 'lanzhou'
  };
  let catalog;

  function load() {
    if (!catalog) catalog = fetch(new URL('catalog.json?v=20261128-lanzhou-gallery-v1', base)).then(response => {
      if (!response.ok) throw new Error('实景图库暂不可用');
      return response.json();
    }).catch(() => { catalog = null; return []; });
    return catalog;
  }

  function select(items, route, { limit = 3 } = {}) {
    if (!route) return [];
    const region = (route.location || '').split('·').at(-1).trim();
    const group = routeGroups[route.id] || groups[region];
    const searchable = [route.name, route.start, route.end, route.searchAlias].join(' ');
    function score(p) {
      if (p.routes?.includes(route.id)) return 2;
      const keywords = p.keywords ? p.keywords.split('|') : [];
      return keywords.some(keyword => searchable.includes(keyword)) ? 1 : 0;
    }
    const inRegion = items.filter(p => p.group === group);
    const matches = inRegion.map(photo => ({ photo, score: score(photo) }))
      .filter(entry => entry.score > 0)
      .sort((a, b) => b.score - a.score)
      .slice(0, limit);
    let selected = matches;
    if (!selected.length && inRegion.length) {
      const stableIndex = Array.from(route.id).reduce((sum, character) => sum + character.charCodeAt(0), 0) % inRegion.length;
      selected = [{ photo: inRegion[stableIndex], score: 0, regionalReference: true }];
    }
    return selected.map(({ photo: p, regionalReference }) => {
      const match = p.routes?.includes(route.id)
        ? (route.id === 'hk-cty_1' ? 'trailhead' : p.match || 'destination') : 'destination';
      const caption = regionalReference ? '所在区域参考景观' :
        { trailhead: '起终点景观', along_route: '沿线实景', destination: '目的地参考景观' }[match];
      return {
        ...p,
        alt: p.place,
        caption: caption + ' · ' + p.place,
        locationMatch: regionalReference ? 'region' : match,
        variants: p.variants.map(v => ({ ...v, url: new URL(v.file, base).href }))
      };
    });
  }

  WE.scenery = { load, select, forRoute: async route => select(await load(), route) };
})(window);
