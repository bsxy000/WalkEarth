/* ============================================================
   data.js — 示例路线库与轨迹加载（支持多段 MultiLineString）
   存储层统一 WGS-84，展示层再转 GCJ-02。
   ============================================================ */
(function (global) {
  'use strict';
  const WE = global.WE, geo = WE.geo;

  function makeRoute(cfg) {
    const gen = geo.generateTrack({
      center: cfg.center, distance: cfg.distance, gain: cfg.gain,
      shape: cfg.shape || 'loop', seed: cfg.seed, n: 220, baseEle: cfg.baseEle || 180
    });
    const realDist = geo.distanceOf(gen.points) / 1000;
    let realGain = 0;
    for (let i = 1; i < gen.points.length; i++) realGain += Math.max(0, gen.points[i][2] - gen.points[i - 1][2]);
    const photos = (cfg.photos || ['山脊云海', '途中的路标', '营地日落']).map((cap, i) => ({
      caption: cap, svg: WE.art.scene(cfg.seed + i * 13, 480, 360, cap)
    }));
    return Object.assign({}, cfg, {
      source: 'demo',
      points: gen.points,
      segments: [gen.points],
      surfaces: gen.surfaces,
      distance: +realDist.toFixed(1),
      gain: Math.round(realGain),
      elevation: gen.points.map(p => p[2]),
      photos,
      bbox: geo.boundsOf(gen.points),
      elevationRange: [Math.min.apply(null, gen.points.map(p => p[2])), Math.max.apply(null, gen.points.map(p => p[2]))]
    });
  }

  const routes = [
    makeRoute({
      id: 'wugongshan', name: '武功山反穿 · 金顶日出',
      city: '萍乡', province: '江西', location: '江西 · 萍乡 · 武功山',
      start: '沈子村', end: '龙山村',
      center: [114.168, 27.452], distance: 23.6, gain: 1850, duration: 9.5,
      difficulty: 'hard', rating: 4.9, reviews: 1286, shape: 'loop', seed: 3, baseEle: 620,
      tags: ['高山草甸', '日出', '露营', '经典反穿'],
      surfaceTypes: ['石阶', '土路', '高山草甸', '木栈道'],
      hasTrack: true, featured: true,
      desc: '国内最经典的高山草甸穿越之一。从沈子村上山，沿金顶方向反穿，避开正穿的人潮。海拔 1600 米以上的草甸连绵起伏，天气好时云海铺满山谷。',
      highlights: ['金顶日出机位在吊马桩北侧平台', '好汉坡至白鹤峰段连续爬升约 600 米，量力而行', '山顶风大，即使夏季也需带防风外套'],
      photos: ['金顶草甸云海', '好汉坡石阶', '吊马桩营地']
    }),
    makeRoute({
      id: 'xihu-trail', name: '西湖群山越野 · 九溪十八涧环线',
      city: '杭州', province: '浙江', location: '浙江 · 杭州 · 西湖群山',
      start: '九溪烟树', end: '九溪烟树',
      center: [120.108, 30.218], distance: 18.2, gain: 820, duration: 5.8,
      difficulty: 'moderate', rating: 4.8, reviews: 2143, shape: 'loop', seed: 7, baseEle: 45,
      tags: ['越野跑', '茶园', '近郊', '可通勤'],
      surfaceTypes: ['碎石路', '土路', '水泥路', '石阶'],
      hasTrack: true, featured: true,
      desc: '杭州越野跑者的入门经典线。从九溪烟树出发，串起龙井村、十里琅珰、梅家坞，路面从茶园土路过渡到山脊石阶，全程有补给点，适合周末半日。',
      highlights: ['十里琅珰山脊视野开阔，晴天可俯瞰钱塘江', '龙井村段有茶农补给', '雨后石阶湿滑，建议越野鞋'],
      photos: ['十里琅珰山脊', '九溪溪谷', '龙井茶园']
    }),
    makeRoute({
      id: 'xiangshan-yangtai', name: '香山 — 阳台山穿越',
      city: '北京', province: '北京', location: '北京 · 海淀 · 西山',
      start: '香山公园北门', end: '大觉寺',
      center: [116.193, 39.994], distance: 15.4, gain: 950, duration: 5.5,
      difficulty: 'moderate', rating: 4.7, reviews: 986, shape: 'point', seed: 11, baseEle: 130,
      tags: ['近郊', '古道', '秋色', '可公交'],
      surfaceTypes: ['石阶', '土路', '水泥路', '碎石路'],
      hasTrack: true, featured: false,
      desc: '北京西山最受欢迎的穿越线路之一。从香山公园北门进，沿古香道一路向北到阳台山，秋天黄栌红叶层林尽染，下山可直插大觉寺。',
      highlights: ['香山至阳台山段有几处陡升，注意配速', '秋季周末人多，建议 7 点前上山', '大觉寺为传统下撤点'],
      photos: ['西山红叶', '古香道', '阳台山顶']
    }),
    makeRoute({
      id: 'changpinggou', name: '四姑娘山 · 长坪沟徒步',
      city: '阿坝', province: '四川', location: '四川 · 阿坝 · 四姑娘山',
      start: '喇嘛寺', end: '木骡子',
      center: [102.898, 31.056], distance: 28.4, gain: 1180, duration: 10.2,
      difficulty: 'hard', rating: 4.9, reviews: 672, shape: 'outback', seed: 17, baseEle: 3200,
      tags: ['雪山', '高海拔', '栈道', '摄影'],
      surfaceTypes: ['木栈道', '碎石路', '土路', '高山草甸'],
      hasTrack: true, featured: true,
      desc: '沿着长坪沟一路深入，远处是幺妹峰的雪壁。前段为景区木栈道，过了枯树滩后逐渐变成碎石与土路，越往里走人越少，风景越好。',
      highlights: ['海拔 3200 米起，注意高反，前两天不要剧烈运动', '枯树滩之后无补给，需自带路餐', '下午云多，上午拍雪山更清晰'],
      photos: ['幺妹峰', '枯树滩栈道', '沟内营地']
    }),
    makeRoute({
      id: 'maclehose', name: '麦理浩径二段 · 浪茄至赤径',
      city: '中国香港', province: '中国香港', location: '中国香港 · 西贡 · 麦理浩径',
      start: '浪茄', end: '北潭凹',
      center: [114.352, 22.401], distance: 13.5, gain: 650, duration: 5.0,
      difficulty: 'moderate', rating: 4.9, reviews: 1534, shape: 'point', seed: 23, baseEle: 30,
      tags: ['海岸线', '海滩', '英文路标', '一日行'],
      surfaceTypes: ['土路', '碎石路', '水泥路', '石阶'],
      hasTrack: true, featured: false,
      desc: '被很多徒步者列为中国香港最美的一段。翻过山口后浪茄湾突然出现在脚下，之后沿西贡半岛海岸线走到赤径，海水颜色随天气变化。',
      highlights: ['浪茄湾无遮阳，中午注意防晒', '西湾可补给，赤径有村落', '周末渡轮班次较多，提前查好时刻表'],
      photos: ['浪茄湾', '西贡海岸', '山口视野']
    }),
    makeRoute({
      id: 'moganshan', name: '莫干山竹海环线 · 庾村起环',
      city: '湖州', province: '浙江', location: '浙江 · 湖州 · 德清',
      start: '庾村广场', end: '庾村广场',
      center: [119.898, 30.601], distance: 9.8, gain: 380, duration: 3.2,
      difficulty: 'easy', rating: 4.6, reviews: 1876, shape: 'loop', seed: 29, baseEle: 90,
      tags: ['亲子', '竹林', '轻松', '民宿'],
      surfaceTypes: ['水泥路', '碎石路', '土路', '木栈道'],
      hasTrack: true, featured: false,
      desc: '适合全家出行的轻量环线。从庾村广场出发，穿过竹海和老别墅区，路况以铺装路和碎石路为主，沿途咖啡馆和民宿密集。',
      highlights: ['全程有路标，迷路风险低', '剑池段台阶较陡，老人小孩可绕行', '山脚庾村适合收尾吃饭'],
      photos: ['莫干山竹海', '山间民宿', '庾村老街']
    }),
    makeRoute({
      id: 'huangshan', name: '黄山北海环线 · 云谷寺上',
      city: '黄山', province: '安徽', location: '安徽 · 黄山 · 汤口',
      start: '云谷寺', end: '慈光阁',
      center: [118.172, 30.135], distance: 20.6, gain: 1420, duration: 8.0,
      difficulty: 'hard', rating: 4.9, reviews: 2941, shape: 'loop', seed: 31, baseEle: 480,
      tags: ['名山', '日出', '奇松', '石阶'],
      surfaceTypes: ['石阶', '木栈道', '碎石路'],
      hasTrack: true, featured: true,
      desc: '云谷索道上山后走北海景区环线，串起始信峰、猴子观海、西海饭店，最后从玉屏方向下撤。石阶多、爬升集中，对膝盖不太友好。',
      highlights: ['光明顶是观云海的最佳位置', '西海大峡谷冬季常封闭，出发前查公告', '山上的补给价格较高，可自带轻食'],
      photos: ['黄山云海', '始信峰', '迎客松']
    }),
    makeRoute({
      id: 'wutongshan', name: '梧桐山泰山涧 · 好汉坡登顶',
      city: '深圳', province: '广东', location: '广东 · 深圳 · 罗湖',
      start: '梧桐山北门', end: '大梧桐顶',
      center: [114.203, 22.572], distance: 11.2, gain: 720, duration: 4.5,
      difficulty: 'moderate', rating: 4.7, reviews: 3208, shape: 'outback', seed: 37, baseEle: 60,
      tags: ['深圳最高峰', '溯溪', '夜爬', '城市近郊'],
      surfaceTypes: ['石阶', '土路', '碎石路', '水泥路'],
      hasTrack: true, featured: false,
      desc: '深圳最经典的登顶路线。泰山涧沿溪谷上行，夏天可以玩水；好汉坡一段陡升约 300 米，是体力分水岭。登顶后可俯瞰整个深圳。',
      highlights: ['夏季溯溪路段湿滑，建议防滑鞋', '好汉坡无遮阳，避开正午', '夜爬需头灯，结伴而行'],
      photos: ['梧桐山顶', '泰山涧', '好汉坡']
    }),
    makeRoute({
      id: 'lanzhou-easy', name: '兰州黄河风情线 · 滨河慢行',
      city: '兰州', province: '甘肃', location: '甘肃 · 兰州 · 城关',
      start: '中山桥', end: '水车博览园',
      center: [103.842, 36.061], distance: 7.4, gain: 45, duration: 1.8,
      difficulty: 'easy', rating: 4.4, reviews: 421, shape: 'point', seed: 41, baseEle: 1520,
      tags: ['城市漫步', '黄河', '平路', '无障碍'],
      surfaceTypes: ['铺装步道', '水泥路'],
      hasTrack: true, featured: false,
      desc: '沿黄河岸边的铺装步道一路向东，从中山桥走到水车博览园。全程几乎无爬升，适合作为长途徒步后的恢复日。',
      highlights: ['中山桥夜景值得停留', '黄河母亲雕塑在路线中段', '春秋两季风大，注意保暖'],
      photos: ['中山桥', '黄河风情线', '水车博览园']
    })
  ];

  function extractGeoJsonSegments(geometry) {
    if (!geometry) return [];
    if (geometry.type === 'MultiLineString' && Array.isArray(geometry.coordinates)) {
      return geometry.coordinates.filter(seg => Array.isArray(seg) && seg.length >= 2);
    }
    if (geometry.type === 'LineString' && Array.isArray(geometry.coordinates) && geometry.coordinates.length >= 2) {
      return [geometry.coordinates];
    }
    return [];
  }

  WE.data = {
    routes,
    extractGeoJsonSegments,
    getById(id) { return this.routes.find(r => r.id === id) || null; },
    cities: Array.from(new Set(routes.map(r => r.city))),
    addRoutes(incoming, prepend = false) {
      const normalized = incoming.map(route => {
        const segs = geo.normalizeSegments(route.segments || route.points || route.previewPoints);
        const points = geo.flattenSegments(segs);
        const elevations = points.map(point => point[2]).filter(Number.isFinite);
        return Object.assign({
          location: route.city || '未分类',
          province: route.city || '未分类',
          difficulty: route.gain == null ? 'unknown' : 'moderate',
          grade: route.gain == null ? '未提供' : null,
          rating: null,
          reviews: null,
          tags: [],
          photos: [],
          highlights: [],
          surfaces: [],
          surfaceTypes: [],
          segments: segs,
          hasTrack: !!(route.fileKey || route.hasTrack || points.length > 1),
          gain: segs.length && points.every(p => Number.isFinite(p[2])) ? geo.gainOf(segs) : (route.gain != null ? route.gain : null),
          elevation: elevations,
          elevationRange: elevations.length === points.length && elevations.length
            ? [Math.min(...elevations), Math.max(...elevations)]
            : null,
          bbox: route.bbox || geo.boundsOf(segs)
        }, route);
      });
      if (prepend) this.routes.unshift(...normalized);
      else this.routes.push(...normalized);
      normalized.forEach(route => {
        if (route.city && !this.cities.includes(route.city)) this.cities.push(route.city);
      });
      return normalized;
    },
    addAfcdTrails(trails) {
      const catalog = trails.map(t => {
        const preview = t.preview || t.previewPoints || [];
        const full = Array.isArray(t.points) && t.points.length > 1 && !t.preview && !t.previewOnly
          ? t.points : null;
        const points = full || preview || [];
        const bbox = t.bbox || geo.boundsOf(points);
        return {
          id: 'hk-' + t.key, fileKey: t.key, name: t.name, city: '中国香港', province: '中国香港',
          location: '香港 · ' + t.region, region: t.region,
          points, segments: points.length > 1 ? [points] : [],
          previewPoints: preview.length ? preview : geo.samplePoints(points, 32),
          previewOnly: !full, trackLoaded: !!full, bbox,
          pointCount: t.pointCount || (full ? full.length : undefined),
          distance: t.distance, gain: null,
          duration: null, difficulty: t.difficulty, grade: t.grade, hasTrack: true,
          credit: '© 香港特别行政区政府（渔农自然护理署），来源：空间数据共享平台 CSDI。',
          source: 'afcd', start: t.start, end: t.end, rating: null, reviews: null,
          searchAlias: t.alias, tags: [t.kind, t.en], photos: [], highlights: [], surfaces: [], surfaceTypes: [], elevation: [],
          desc: t.name + '，' + t.start + ' 至 ' + t.end + '。官方标示长度 ' + t.distance + ' 公里。'
        };
      });
      this.addRoutes(catalog, true);
    },
    displaySegments(route) {
      if (!route) return [];
      if (route.trackLoaded && route.segments && route.segments.length) return route.segments;
      if (route.trackLoaded && route.points && route.points.length > 1) return [route.points];
      const preview = route.previewPoints || route.points || [];
      return preview.length > 1 ? [preview] : [];
    },
    displayPoints(route) {
      return geo.flattenSegments(this.displaySegments(route));
    },
    hasFullTrack(route) {
      if (!route || route.previewOnly) return false;
      return geo.normalizeSegments(route.segments || route.points).length > 0;
    },
    afcdTrackUrl(fileKey, format) {
      return new URL('./assets/tracks/afcd/' + encodeURIComponent(fileKey) + '.' + format, document.baseURI).href;
    },
    async resolveSavedTrack(track) {
      if (this.hasFullTrack(track)) return track;
      if (track.source === 'follow' && track.routeId) {
        return this.ensureTrack(this.getById(track.routeId) || { id: track.routeId });
      }
      throw new Error('完整轨迹不可用');
    },
    ensureTrack(route) {
      if (!route) return Promise.resolve(null);
      if (this.hasFullTrack(route)) return Promise.resolve(route);
      this._trackJobs = this._trackJobs || new Map();
      if (this._trackJobs.has(route.id)) return this._trackJobs.get(route.id);
      const job = (async () => {
        let segments = [];
        try {
          const res = await fetch('/api/v1/routes/' + encodeURIComponent(route.id) + '/track?detail=full', { signal: AbortSignal.timeout(5000) });
          const type = res.headers.get('content-type') || '';
          if (res.ok && type.includes('json')) {
            const track = await res.json();
            segments = extractGeoJsonSegments(track.geometry);
          }
        } catch (e) { /* 静态回退 */ }
        if (!segments.length && route.fileKey) {
          const res = await fetch(this.afcdTrackUrl(route.fileKey, 'gpx'), { signal: AbortSignal.timeout(5000) });
          if (!res.ok) throw new Error('轨迹文件加载失败');
          const parsed = geo.parseGPX(await res.text(), 'wgs84');
          segments = parsed.segments;
        }
        if (!segments.length) throw new Error('路线轨迹不可用');
        const points = geo.flattenSegments(segments);
        route.segments = segments;
        route.points = points;
        route.previewOnly = false;
        route.trackLoaded = true;
        route.bbox = route.bbox || geo.boundsOf(segments);
        const elevations = points.map(point => point[2]).filter(Number.isFinite);
        route.elevation = elevations;
        if (elevations.length === points.length && elevations.length) {
          route.elevationRange = [Math.min(...elevations), Math.max(...elevations)];
          route.gain = geo.gainOf(segments);
        }
        return route;
      })().finally(() => this._trackJobs.delete(route.id));
      this._trackJobs.set(route.id, job);
      return job;
    },
    recommendScore(route) {
      return (route.featured ? 2000 : 0)
        + (route.source === 'demo' ? 400 : 0)
        + (Number(route.heat) || 0)
        + (Number(route.reviews) || 0)
        + ((route.rating || 0) * 10);
    },
    /** 按筛选条件过滤 */
    filter(opts) {
      const o = Object.assign({ q: '', distance: null, gain: null, difficulty: 'all', duration: null, hasTrack: false, city: '' }, opts);
      return this.routes.filter(r => {
        if (o.q) {
          const terms = [r.name, r.searchAlias, r.location, r.start, r.end, r.city, r.province, ...r.tags];
          if (!terms.join(' ').toLowerCase().includes(o.q.toLowerCase())) return false;
        }
        if (o.distance != null && r.distance > o.distance) return false;
        if (o.gain != null && r.gain != null && r.gain > o.gain) return false;
        if (o.difficulty !== 'all' && r.difficulty !== o.difficulty) return false;
        if (o.duration != null && r.duration != null && r.duration > o.duration) return false;
        if (o.hasTrack && !r.hasTrack) return false;
        if (o.city && r.city !== o.city) return false;
        return true;
      });
    },
    /** 行程故事示例数据 */
    story: {
      id: 'story-wugong', routeId: 'wugongshan',
      title: '在武功山，我把日出等成了云海',
      author: '徒步的小满', date: '2026-10-18', avatar: '满',
      lead: '反穿武功山的第二天，我们在海拔 1900 米的草甸上醒来。风把帐篷吹得猎猎作响，拉开拉链的那一刻，整片山谷都藏在云里。后来我才明白，看日出这件事，最重要的不是太阳，而是你愿意为它走的那些路。',
      chapters: [
        { time: 'DAY 1 · 06:40', title: '沈子村，出发前的沉默', text: '清晨的沈子村还没有完全醒。我们检查完装备，把多余的东西塞进背包底层。今天的路很长，轻装是唯一的共识。前两个小时是连续的石阶，海拔从 600 米慢慢爬到 1000 米，身体在沉默中逐渐进入状态。', photo: 0 },
        { time: 'DAY 1 · 13:20', title: '好汉坡，和自己的一次谈判', text: '好汉坡是整条线路最硬的骨头。600 米的连续爬升没有树荫，只有草甸和风。走到一半的时候我开始数脚步，数到三百就休息十秒。同行的伙伴说，徒步最诚实的时刻就是这种时候——没有风景，只有你和脚步。', photo: 1 },
        { time: 'DAY 1 · 18:05', title: '吊马桩，云在脚下', text: '扎好营，太阳正好落到山脊背后。云海从山谷里慢慢升上来，把远处的山峰变成一座座孤岛。我们坐在帐篷外煮面，谁都不太说话。', photo: 2 },
        { time: 'DAY 2 · 05:12', title: '金顶，等一场日出', text: '闹钟响的时候天还是蓝黑色的。裹着睡袋走到观景台，风大得站不稳。等了四十分钟，天边终于裂开一道橙色的缝——然后整片云海被点亮。那一刻，昨天的所有腿酸都值了。', photo: 0 }
      ]
    }
  };

})(window);
