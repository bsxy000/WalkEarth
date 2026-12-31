/* ============================================================
   repository.ts — 统一路线数据仓库（PostGIS API 优先 + 静态快照自动降级）
   彻底终结「静动双轨割裂」：发现页、详情页、工作台、故事页共用同一数据源契约
   ============================================================ */
import { geo, util } from './core';
import { HK_DISTRICT_MAP, normalizeAdminRegion } from './regions';
import { trackStorage } from './storage';
import type {
  BBox,
  CityFacet,
  CountryFacet,
  RegionFacet,
  RouteListResult,
  RouteQuery,
  RouteSummary,
  SavedTrack,
  SceneryPhoto,
  TrackSegment,
} from './types';

const SCENERY_BASE = () => new URL('./assets/scenery/', document.baseURI);
const DATA_BASE = () => new URL('./assets/data/', document.baseURI);

const HK_SCENERY_GROUPS: Record<string, string> = {
  '香港島': 'hk-island', '港岛': 'hk-island',
  '西貢': 'hk-sai-kung', '西贡': 'hk-sai-kung',
  '大嶼山': 'hk-lantau', '大屿山': 'hk-lantau',
  '新界北區': 'hk-north', '新界北': 'hk-north',
  '新界中區': 'hk-central', '新界中': 'hk-central',
  '新界西區': 'hk-west', '新界西': 'hk-west',
};
const ROUTE_SCENERY_GROUPS: Record<string, string> = {
  wugongshan: 'pingxiang', 'xihu-trail': 'hangzhou', 'zj-tianmu-qijian': 'hangzhou',
  'xiangshan-yangtai': 'beijing', 'bj-badaling': 'beijing',
  changpinggou: 'aba', 'sc-qizanggou': 'aba',
  maclehose: 'hk-sai-kung', 'hk-mc_2': 'hk-sai-kung', moganshan: 'huzhou',
  huangshan: 'huangshan', wutongshan: 'shenzhen', 'gd-kunpeng-1': 'shenzhen',
  'lanzhou-easy': 'lanzhou',
};

const TRAD_TO_SIMP: Record<string, string> = {
  '龍': '龙', '門': '门', '遊': '游', '徑': '径', '鶴': '鹤', '藪': '薮',
  '圓': '圆', '響': '响', '灘': '滩', '蝦': '虾', '灣': '湾', '釣': '钓',
  '魚': '鱼', '馬': '马', '鞍': '鞍', '黃': '黄', '嶼': '屿', '烏': '乌',
  '騰': '腾', '環': '环', '島': '岛', '欖': '榄', '湧': '涌', '頭': '头',
  '舊': '旧', '橋': '桥', '紅': '红', '嶺': '岭', '蓮': '莲', '鳳': '凤',
  '樂': '乐', '壩': '坝', '瀝': '沥', '區': '区', '樹': '树', '麥': '麦',
  '後': '后', '東': '东', '長': '长', '圍': '围', '衛': '卫', '衞': '卫',
};

function normSearch(text: string): string {
  return text.replace(/./g, ch => TRAD_TO_SIMP[ch] || ch).toLowerCase();
}

function buildLanzhouDemo(): RouteSummary {
  const gen = geo.generateTrack({
    center: [103.842, 36.061], distance: 7.4, gain: 45, shape: 'point', seed: 41, n: 220, baseEle: 1520,
  });
  const realDist = +(geo.distanceOf(gen.points) / 1000).toFixed(1);
  const realGain = geo.gainOf(gen.points) ?? 45;
  const eles = gen.points.map(p => p[2] as number);
  return {
    id: 'lanzhou-easy',
    name: '兰州黄河风情线 · 滨河慢行',
    countryCode: 'CN',
    country: '中国',
    adminRegion: '甘肃',
    city: '兰州',
    province: '甘肃',
    location: '中国 · 甘肃 · 兰州',
    start: '中山桥',
    end: '水车博览园',
    distance: realDist,
    gain: realGain,
    duration: 1.8,
    difficulty: 'easy',
    grade: '轻松',
    rating: 4.4,
    reviews: 421,
    shape: 'point',
    source: 'demo',
    elevationSource: '程序模拟（非实测）',
    tags: ['城市漫步', '黄河', '平路', '无障碍'],
    surfaceTypes: ['铺装步道', '水泥路'],
    surfaces: gen.surfaces,
    hasTrack: true,
    featured: false,
    points: gen.points,
    segments: [gen.points],
    previewSegments: [geo.samplePoints(gen.points, 36)],
    previewPoints: geo.samplePoints(gen.points, 36),
    elevation: eles,
    elevationRange: [Math.min(...eles), Math.max(...eles)],
    bbox: geo.boundsOf(gen.points),
    pointCount: gen.points.length,
    trackLoaded: true,
    previewOnly: false,
    desc: '沿黄河岸边的铺装步道一路向东，从中山桥走到水车博览园。全程几乎无爬升，适合作为长途徒步后的恢复日。',
    highlights: ['中山桥夜景值得停留', '黄河母亲雕塑在路线中段', '春秋两季风大，注意保暖'],
  };
}

export function extractGeoJsonSegments(geometry: { type?: string; coordinates?: unknown } | null | undefined): TrackSegment[] {
  if (!geometry || !Array.isArray(geometry.coordinates)) return [];
  if (geometry.type === 'MultiLineString') {
    return (geometry.coordinates as TrackSegment[]).filter(seg => Array.isArray(seg) && seg.length >= 2);
  }
  if (geometry.type === 'LineString' && geometry.coordinates.length >= 2) {
    return [geometry.coordinates as TrackSegment];
  }
  return [];
}

function sanitizePhotos(photos: SceneryPhoto[] | undefined): SceneryPhoto[] {
  return (photos || []).flatMap(photo => {
    const variants = (photo.variants || [])
      .map(v => ({ ...v, url: util.safeUrl(v.url) }))
      .filter(v => Boolean(v.url));
    return variants.length ? [{ ...photo, variants }] : [];
  });
}

class RouteRepository {
  private engine: 'unknown' | 'postgis' | 'static' = 'unknown';
  private probePromise: Promise<'postgis' | 'static'> | null = null;
  private staticCatalogPromise: Promise<RouteSummary[]> | null = null;
  private sceneryPromise: Promise<SceneryPhoto[]> | null = null;
  private byId = new Map<string, RouteSummary>();
  private fullCatalogCache: RouteSummary[] | null = null;
  private trackJobs = new Map<string, Promise<RouteSummary>>();
  private apiSourceCounts: Record<string, number> = {};

  private apiCountryCount = 1;
  private apiRegionCount = 34;

  get activeEngine(): 'postgis' | 'static' | 'unknown' {
    return this.engine;
  }

  get sourceCounts(): Record<string, number> {
    return { ...this.apiSourceCounts };
  }

  get coverageStats(): { countries: number; regions: number } {
    return { countries: this.apiCountryCount, regions: this.apiRegionCount };
  }

  async detectEngine(): Promise<'postgis' | 'static'> {
    if (this.engine !== 'unknown') return this.engine;
    if (!this.probePromise) {
      this.probePromise = (async () => {
        try {
          const res = await fetch('/api/v1/healthz', { signal: AbortSignal.timeout(2200) });
          const ct = res.headers.get('content-type') || '';
          if (res.ok && ct.includes('json')) {
            const body = await res.json();
            if (body && body.status === 'ok') {
              this.engine = 'postgis';
              this.apiSourceCounts = body.sources || {};
              if (body.countryCount) this.apiCountryCount = body.countryCount;
              if (body.regionCount) this.apiRegionCount = body.regionCount;
              return 'postgis';
            }
          }
        } catch { /* 纯静态模式回退 */ }
        this.engine = 'static';
        return 'static';
      })();
    }
    return this.probePromise;
  }

  async loadScenery(): Promise<SceneryPhoto[]> {
    if (!this.sceneryPromise) {
      this.sceneryPromise = fetch(new URL('catalog.json', SCENERY_BASE()))
        .then(r => { if (!r.ok) throw new Error('scenery unavailable'); return r.json(); })
        .catch(() => []);
    }
    return this.sceneryPromise;
  }

  selectScenery(items: SceneryPhoto[], route: RouteSummary | null, opts?: { limit?: number; directOnly?: boolean }): SceneryPhoto[] {
    if (!route || !items.length) return [];
    const limit = opts?.limit ?? 3;
    const region = (route.location || '').split('·').at(-1)?.trim() || '';
    const group = ROUTE_SCENERY_GROUPS[route.id] || HK_SCENERY_GROUPS[region];
    const searchable = [route.name, route.start, route.end, route.searchAlias].join(' ');
    const score = (p: SceneryPhoto) => {
      if (p.routes?.includes(route.id)) return 2;
      const keywords = p.keywords ? p.keywords.split('|') : [];
      return keywords.some(kw => kw && searchable.includes(kw)) ? 1 : 0;
    };
    const inRegion = items.filter(p => p.group === group);
    const matches = inRegion
      .map(photo => ({ photo, score: score(photo), regionalReference: false }))
      .filter(entry => entry.score > 0)
      .sort((a, b) => b.score - a.score)
      .slice(0, limit);
    let selected = matches;
    if (!selected.length && !opts?.directOnly && inRegion.length) {
      const idx = Array.from(route.id).reduce((sum, ch) => sum + ch.charCodeAt(0), 0) % inRegion.length;
      selected = [{ photo: inRegion[idx], score: 0, regionalReference: true }];
    }
    const base = SCENERY_BASE();
    return selected.map(({ photo: p, regionalReference }) => {
      const match = p.routes?.includes(route.id)
        ? (route.id === 'hk-cty_1' ? 'trailhead' : (p.match || 'destination'))
        : 'destination';
      const labels: Record<string, string> = {
        trailhead: '起终点景观', along_route: '沿线实景', destination: '目的地参考景观', nearby: '目的地参考景观',
      };
      const caption = regionalReference ? '所在区域参考景观' : (labels[match] || '目的地参考景观');
      return {
        ...p,
        alt: p.place || p.alt || route.name,
        caption: `${caption} · ${p.place || ''}`,
        locationMatch: regionalReference ? 'region' : (match as SceneryPhoto['locationMatch']),
        variants: (p.variants || []).map(v => ({
          ...v,
          url: v.url || new URL(v.file || '', base).href,
        })),
      };
    });
  }

  private normalizeApiItem(raw: Record<string, unknown>): RouteSummary {
    const id = String(raw.id);
    const existing = this.byId.get(id);
    const previewSegments = geo.normalizeSegments(raw.previewSegments as TrackSegment[] | undefined);
    const previewPoints = (raw.previewPoints as TrackSegment | undefined) || geo.flattenSegments(previewSegments);
    const countryCode = String(raw.countryCode || 'CN');
    const country = String(raw.country || '中国');
    const adminRegion = normalizeAdminRegion(
      (raw.adminRegion as string | undefined) || (raw.province as string | undefined),
      String(raw.city || '')
    );
    const city = String(raw.city || '');
    const route: RouteSummary = {
      id,
      fileKey: raw.source === 'afcd' ? id.replace(/^hk-/, '') : undefined,
      name: String(raw.name || ''),
      countryCode,
      country,
      adminRegion,
      city,
      province: adminRegion,
      location: String(raw.location || `${country} · ${adminRegion}${city && city !== adminRegion ? ` · ${city}` : ''}`),
      region: (raw.region as string | null) ?? null,
      difficulty: (raw.difficulty as RouteSummary['difficulty']) || 'unknown',
      grade: (raw.grade as string | null) ?? null,
      source: String(raw.source || 'afcd'),
      sourceUrl: (raw.sourceUrl as string | null) ?? null,
      credit: (raw.credit as string | null) ?? null,
      distance: Number(raw.distance ?? 0),
      gain: raw.gain == null ? null : Number(raw.gain),
      duration: raw.duration == null ? null : Number(raw.duration),
      elevationRange: (raw.elevationRange as [number, number] | null) ?? null,
      elevationSource: (raw.elevationSource as string | null) ?? null,
      start: (raw.start as string | null) ?? null,
      end: (raw.end as string | null) ?? null,
      tags: Array.isArray(raw.tags) ? (raw.tags as string[]) : [],
      highlights: Array.isArray(raw.highlights) ? (raw.highlights as string[]) : [],
      desc: String(raw.desc || ''),
      featured: Boolean(raw.featured),
      rating: raw.rating == null ? null : Number(raw.rating),
      reviews: raw.reviews == null ? null : Number(raw.reviews),
      heat: raw.heat == null ? null : Number(raw.heat),
      surfaceTypes: Array.isArray(raw.surfaceTypes) ? (raw.surfaceTypes as string[]) : (existing?.surfaceTypes || []),
      surfaces: existing?.surfaces || [],
      hasTrack: true,
      pointCount: raw.pointCount == null ? existing?.pointCount : Number(raw.pointCount),
      bbox: (raw.bbox as BBox | null) ?? existing?.bbox ?? geo.boundsOf(previewSegments),
      cover: (raw.cover as string | null) ?? null,
      coverLocationMatch: (raw.coverLocationMatch as string | null) ?? null,
      distanceFromPointKm: raw.distanceFromPointKm == null ? null : Number(raw.distanceFromPointKm),
      previewSegments: previewSegments.length ? previewSegments : (existing?.previewSegments || []),
      previewPoints: previewPoints.length ? previewPoints : (existing?.previewPoints || []),
      segments: existing?.trackLoaded ? existing.segments : previewSegments,
      points: existing?.trackLoaded ? existing.points : previewPoints,
      elevation: existing?.elevation || [],
      trackLoaded: Boolean(existing?.trackLoaded),
      previewOnly: !existing?.trackLoaded,
      downloads: (raw.downloads as Record<string, string> | undefined) || existing?.downloads,
      bannerPhotos: raw.bannerPhotos ? sanitizePhotos(raw.bannerPhotos as SceneryPhoto[]) : existing?.bannerPhotos,
    };
    this.byId.set(id, route);
    return route;
  }

  private async loadStaticCatalog(): Promise<RouteSummary[]> {
    if (this.staticCatalogPromise) return this.staticCatalogPromise;
    this.staticCatalogPromise = (async () => {
      const results: RouteSummary[] = [];
      const base = DATA_BASE();

      // 1. Real OpenStreetMap mainland routes (ODbL + DEM 30m)
      try {
        const osmRes = await fetch(new URL('osm-catalog.json', base));
        if (osmRes.ok) {
          const osmRows = await osmRes.json();
          for (const row of osmRows) {
            const preview = row.preview || [];
            const countryCode = row.countryCode || 'CN';
            const country = row.country || '中国';
            const adminRegion = normalizeAdminRegion(row.adminRegion || row.province, row.city);
            const item: RouteSummary = {
              id: row.id,
              name: row.name,
              countryCode,
              country,
              adminRegion,
              city: row.city,
              province: adminRegion,
              location: row.location || `${country} · ${adminRegion} · ${row.city}`,
              start: row.start,
              end: row.end,
              difficulty: row.difficulty || 'moderate',
              grade: row.grade,
              source: 'osm',
              sourceUrl: row.sourceUrl,
              credit: row.credit,
              distance: row.distance,
              gain: row.gain,
              duration: row.duration,
              elevationRange: row.elevationRange,
              elevationSource: row.elevationSource,
              featured: Boolean(row.featured),
              tags: row.tags || [],
              highlights: row.highlights || [],
              desc: row.desc || '',
              surfaceTypes: [],
              surfaces: [],
              hasTrack: true,
              pointCount: row.pointCount,
              bbox: row.bbox || geo.boundsOf(preview),
              previewPoints: preview,
              previewSegments: preview.length > 1 ? [preview] : [],
              points: preview,
              segments: preview.length > 1 ? [preview] : [],
              previewOnly: true,
              trackLoaded: false,
            };
            results.push(item);
            this.byId.set(item.id, item);
          }
        }
      } catch { /* ignore */ }

      // 2. 157 Official HK AFCD trails (enriched with DEM 30m)
      try {
        const afcdRes = await fetch(new URL('afcd-catalog.json', base));
        if (afcdRes.ok) {
          const afcdRows = await afcdRes.json();
          for (const t of afcdRows) {
            const preview = t.preview || [];
            const id = 'hk-' + t.key;
            const district = HK_DISTRICT_MAP[t.region] || t.region || '香港';
            const item: RouteSummary = {
              id,
              fileKey: t.key,
              name: t.name,
              countryCode: 'CN',
              country: '中国',
              adminRegion: '香港',
              city: district,
              province: '香港',
              location: `中国 · 香港 · ${district}`,
              region: t.region,
              start: t.start,
              end: t.end,
              difficulty: t.difficulty || 'unknown',
              grade: t.grade,
              source: 'afcd',
              credit: '© 香港特别行政区政府（渔农自然护理署），来源：空间数据共享平台 CSDI。',
              distance: t.distance,
              gain: t.gain ?? null,
              duration: t.duration ?? null,
              elevationRange: t.elevationRange ?? null,
              elevationSource: t.elevationSource ?? null,
              tags: [t.kind, t.en].filter(Boolean),
              highlights: [],
              desc: `${t.name}，${t.start} 至 ${t.end}。官方标示长度 ${t.distance} 公里。`,
              searchAlias: t.alias,
              surfaceTypes: [],
              surfaces: [],
              hasTrack: true,
              pointCount: t.pointCount,
              bbox: t.bbox || geo.boundsOf(preview),
              previewPoints: preview,
              previewSegments: preview.length > 1 ? [preview] : [],
              points: preview,
              segments: preview.length > 1 ? [preview] : [],
              previewOnly: true,
              trackLoaded: false,
            };
            results.push(item);
            this.byId.set(item.id, item);
          }
        }
      } catch { /* ignore */ }

      // 3. Lanzhou Demo route (clearly labeled simulated)
      const lanzhou = buildLanzhouDemo();
      results.push(lanzhou);
      this.byId.set(lanzhou.id, lanzhou);

      this.apiSourceCounts = results.reduce<Record<string, number>>((acc, r) => {
        acc[r.source] = (acc[r.source] || 0) + 1;
        return acc;
      }, {});
      return results;
    })();
    return this.staticCatalogPromise;
  }

  /** 主查询接口：在线走 PostGIS（GiST bbox + pg_trgm GIN + LATERAL 封面），离线自动回退静态快照 */
  async queryRoutes(q: RouteQuery = {}): Promise<RouteListResult> {
    const engine = await this.detectEngine();

    if (engine === 'postgis') {
      const sp = new URLSearchParams();
      if (q.q?.trim()) sp.set('q', q.q.trim());
      if (q.country) sp.set('country', q.country);
      if (q.region) sp.set('region', q.region);
      if (q.city) sp.set('city', q.city);
      if (q.difficulty && q.difficulty !== 'all') sp.set('difficulty', q.difficulty);
      if (q.source) sp.set('source', q.source);
      if (q.maxDistance != null) sp.set('max_distance', String(q.maxDistance));
      if (q.maxGain != null) sp.set('max_gain', String(q.maxGain));
      if (q.maxDuration != null) sp.set('max_duration', String(q.maxDuration));
      if (q.bbox) sp.set('bbox', q.bbox.map(n => n.toFixed(6)).join(','));
      if (q.sort) sp.set('sort', q.sort);
      sp.set('include_preview', 'true');
      const needClientFilter = Boolean(q.favoritesOnly || (q.surfaces && q.surfaces.length));
      sp.set('limit', String(needClientFilter ? 500 : (q.limit ?? 60)));
      sp.set('offset', String(needClientFilter ? 0 : (q.offset ?? 0)));

      try {
        const res = await fetch('/api/v1/routes?' + sp.toString(), { signal: AbortSignal.timeout(4500) });
        if (res.ok && res.headers.get('content-type')?.includes('json')) {
          const data = await res.json();
          let items: RouteSummary[] = (data.items || []).map((r: Record<string, unknown>) => this.normalizeApiItem(r));
          let total: number = data.total ?? items.length;
          if (q.favoritesOnly) {
            const favs = new Set(trackStorage.favoriteIds());
            items = items.filter(r => favs.has(r.id));
            total = items.length;
          }
          if (q.surfaces && q.surfaces.length) {
            items = items.filter(r => q.surfaces!.every(s => r.surfaceTypes.includes(s)));
            total = items.length;
          }
          if (data.facets?.sources) this.apiSourceCounts = data.facets.sources;
          if (data.facets?.countries?.length) this.apiCountryCount = data.facets.countries.length;
          if (data.facets?.regions?.length) this.apiRegionCount = data.facets.regions.length;
          return {
            items,
            total,
            hasMore: needClientFilter ? false : Boolean(data.hasMore),
            engine: 'postgis',
            facets: {
              countries: data.facets?.countries || [],
              regions: data.facets?.regions || [],
              cities: data.facets?.cities || [],
              sources: data.facets?.sources || this.apiSourceCounts,
            },
          };
        }
      } catch {
        // API 瞬断时优雅回退静态目录
      }
    }

    // 静态快照回退引擎
    const all = await this.loadStaticCatalog();
    const scenery = await this.loadScenery();
    let list = all.slice();

    if (q.q?.trim()) {
      const needle = normSearch(q.q.trim());
      list = list.filter(r => {
        const hay = normSearch([r.country, r.adminRegion, r.name, r.searchAlias, r.location, r.start, r.end, r.city, r.province, ...r.tags].join(' '));
        return hay.includes(needle);
      });
    }
    if (q.country) list = list.filter(r => r.countryCode === q.country || r.country === q.country);
    if (q.region) list = list.filter(r => r.adminRegion === q.region);
    if (q.city) list = list.filter(r => r.city === q.city);
    if (q.difficulty && q.difficulty !== 'all') list = list.filter(r => r.difficulty === q.difficulty);
    if (q.source === 'real' || q.source === 'official') list = list.filter(r => r.source === 'afcd' || r.source === 'osm');
    else if (q.source) list = list.filter(r => r.source === q.source);
    if (q.maxDistance != null) list = list.filter(r => r.distance <= q.maxDistance!);
    if (q.maxGain != null) list = list.filter(r => r.gain == null || r.gain <= q.maxGain!);
    if (q.maxDuration != null) list = list.filter(r => r.duration == null || r.duration <= q.maxDuration!);
    if (q.bbox) list = list.filter(r => geo.bboxIntersects(r.bbox, q.bbox));
    if (q.favoritesOnly) {
      const favs = new Set(trackStorage.favoriteIds());
      list = list.filter(r => favs.has(r.id));
    }
    if (q.surfaces && q.surfaces.length) {
      list = list.filter(r => q.surfaces!.every(s => r.surfaceTypes.includes(s)));
    }

    const sort = q.sort || 'recommend';
    if (sort === 'official') {
      list.sort((a, b) => Number(b.source === 'afcd') - Number(a.source === 'afcd') || a.distance - b.distance);
    } else if (sort === 'distance') {
      list.sort((a, b) => a.distance - b.distance);
    } else if (sort === 'gain') {
      list.sort((a, b) => (b.gain ?? -1) - (a.gain ?? -1));
    } else if (sort === 'hot') {
      list.sort((a, b) => (b.heat || b.reviews || 0) - (a.heat || a.reviews || 0));
    } else if (sort === 'rating') {
      list.sort((a, b) => (b.rating ?? -1) - (a.rating ?? -1));
    } else {
      // Region-balanced diversity sort matching PostGIS ROW_NUMBER() OVER (PARTITION BY admin_region)
      const score = (r: RouteSummary) => (r.featured ? 5000 : 0) + (r.source === 'osm' ? 3000 : r.source === 'afcd' ? 2000 : 500) + (r.gain || 0) * 0.2;
      const byReg = new Map<string, RouteSummary[]>();
      for (const r of list) {
        const k = r.adminRegion || r.city;
        if (!byReg.has(k)) byReg.set(k, []);
        byReg.get(k)!.push(r);
      }
      const rankOf = new Map<string, number>();
      for (const group of byReg.values()) {
        group.sort((a, b) => score(b) - score(a) || a.id.localeCompare(b.id));
        group.forEach((item, idx) => rankOf.set(item.id, idx));
      }
      list.sort((a, b) => (rankOf.get(a.id)! - rankOf.get(b.id)!) || (score(b) - score(a)) || a.id.localeCompare(b.id));
    }

    const total = list.length;
    const offset = q.offset ?? 0;
    const limit = q.limit ?? 60;
    const pageItems = list.slice(offset, offset + limit).map(r => {
      if (!r.cover) {
        const direct = this.selectScenery(scenery, r, { limit: 1, directOnly: true })[0];
        if (direct?.variants?.[0]?.url) {
          r.cover = direct.variants[0].url;
          r.coverLocationMatch = direct.locationMatch;
        }
      }
      return r;
    });

    const countryMap = new Map<string, { code: string; name: string; count: number; regions: Set<string> }>();
    const regionMap = new Map<string, RegionFacet>();
    const cityMap = new Map<string, CityFacet>();
    for (const r of all) {
      let c = countryMap.get(r.countryCode);
      if (!c) { c = { code: r.countryCode, name: r.country, count: 0, regions: new Set() }; countryMap.set(r.countryCode, c); }
      c.count++;
      if (r.adminRegion) c.regions.add(r.adminRegion);

      if (!q.country || r.countryCode === q.country || r.country === q.country) {
        const rk = `${r.countryCode}:${r.adminRegion}`;
        const reg = regionMap.get(rk);
        if (reg) reg.count++;
        else regionMap.set(rk, { countryCode: r.countryCode, country: r.country, region: r.adminRegion, count: 1 });
      }
      if (!q.region || r.adminRegion === q.region) {
        const ck = `${r.adminRegion}:${r.city}`;
        const cf = cityMap.get(ck);
        if (cf) cf.count++;
        else cityMap.set(ck, { region: r.adminRegion, city: r.city, count: 1 });
      }
    }
    const countries: CountryFacet[] = Array.from(countryMap.values())
      .map(c => ({ code: c.code, name: c.name, count: c.count, regionCount: c.regions.size }))
      .sort((a, b) => b.count - a.count);
    const regions = Array.from(regionMap.values()).sort((a, b) => b.count - a.count || a.region.localeCompare(b.region, 'zh-CN'));
    const cities = Array.from(cityMap.values()).sort((a, b) => b.count - a.count || a.city.localeCompare(b.city, 'zh-CN'));
    this.apiCountryCount = countries.length;
    this.apiRegionCount = regions.length;

    return {
      items: pageItems,
      total,
      hasMore: offset + pageItems.length < total,
      engine: 'static',
      facets: { countries, regions, cities, sources: this.apiSourceCounts },
    };
  }

  /** 空间附近路线（PostGIS ST_DWithin / 静态 Haversine 回退） */
  async nearby(lng: number, lat: number, radiusKm = 30, limit = 16): Promise<RouteSummary[]> {
    const engine = await this.detectEngine();
    if (engine === 'postgis') {
      try {
        const res = await fetch(
          `/api/v1/routes/nearby?lng=${lng.toFixed(6)}&lat=${lat.toFixed(6)}&radius_km=${radiusKm}&limit=${limit}`,
          { signal: AbortSignal.timeout(4500) }
        );
        if (res.ok && res.headers.get('content-type')?.includes('json')) {
          const data = await res.json();
          return (data.items || []).map((r: Record<string, unknown>) => this.normalizeApiItem(r));
        }
      } catch { /* fallback */ }
    }
    const all = await this.loadStaticCatalog();
    const matched: RouteSummary[] = [];
    for (const r of all) {
      const pts = this.displayPoints(r);
      if (!pts.length) continue;
      const distKm = geo.haversine([lng, lat], pts[0]) / 1000;
      if (distKm <= radiusKm) {
        matched.push({ ...r, distanceFromPointKm: +distKm.toFixed(2) });
      }
    }
    return matched
      .sort((a, b) => (a.distanceFromPointKm ?? 999) - (b.distanceFromPointKm ?? 999))
      .slice(0, limit);
  }

  /** 全量摘要目录（供工作台与行程故事页使用） */
  async getAllRoutes(): Promise<RouteSummary[]> {
    if (this.fullCatalogCache) return this.fullCatalogCache;
    const res = await this.queryRoutes({ limit: 500, offset: 0, sort: 'recommend' });
    this.fullCatalogCache = res.items;
    return res.items;
  }

  getCachedById(id: string): RouteSummary | null {
    return this.byId.get(id) || null;
  }

  /** 获取单条路线完整详情（含完整 3D 轨迹 + 已审实景图库） */
  async getRouteDetail(id: string, signal?: AbortSignal): Promise<RouteSummary | null> {
    const engine = await this.detectEngine();
    let route: RouteSummary | null = null;

    if (engine === 'postgis') {
      try {
        const res = await fetch('/api/v1/routes/' + encodeURIComponent(id), { signal });
        if (res.ok && res.headers.get('content-type')?.includes('json')) {
          const raw = await res.json();
          route = this.normalizeApiItem(raw);
          try {
            const trRes = await fetch('/api/v1/routes/' + encodeURIComponent(id) + '/track?detail=full', { signal });
            if (trRes.ok && trRes.headers.get('content-type')?.includes('json')) {
              const trJson = await trRes.json();
              const segs = extractGeoJsonSegments(trJson.geometry);
              if (segs.length) this.applyFullSegments(route, segs);
            }
          } catch { /* fallback below */ }
        }
      } catch { /* fallback below */ }
    }

    if (!route) {
      await this.loadStaticCatalog();
      route = this.byId.get(id) || null;
    }
    if (!route) return null;

    if (!this.hasFullTrack(route)) {
      try { await this.ensureTrack(route); } catch { /* keep preview */ }
    }

    const published = sanitizePhotos(route.bannerPhotos);
    const galleryPhotos = published.length
      ? published
      : sanitizePhotos(this.selectScenery(await this.loadScenery(), route, { limit: Infinity }));
    route.galleryPhotos = galleryPhotos;
    route.bannerPhotos = galleryPhotos.slice(0, 3);
    return route;
  }

  displaySegments(route: RouteSummary | null | undefined): TrackSegment[] {
    if (!route) return [];
    if (route.trackLoaded && route.segments?.length) return route.segments;
    if (route.previewSegments?.length) return route.previewSegments;
    return geo.normalizeSegments(route.segments || route.points || route.previewPoints);
  }

  displayPoints(route: RouteSummary | null | undefined): TrackSegment {
    return geo.flattenSegments(this.displaySegments(route));
  }

  hasFullTrack(route: { previewOnly?: boolean; segments?: TrackSegment[]; points?: TrackSegment } | null | undefined): boolean {
    if (!route || route.previewOnly) return false;
    return geo.normalizeSegments(route.segments || route.points).length > 0;
  }

  staticTrackUrl(route: RouteSummary, format: 'gpx' | 'kml'): string {
    if (route.source === 'osm') {
      return new URL(`./assets/tracks/osm/${encodeURIComponent(route.id)}.${format}`, document.baseURI).href;
    }
    const key = route.fileKey || route.id.replace(/^hk-/, '');
    return new URL(`./assets/tracks/afcd/${encodeURIComponent(key)}.${format}`, document.baseURI).href;
  }

  private applyFullSegments(route: RouteSummary, segments: TrackSegment[]): void {
    const points = geo.flattenSegments(segments);
    route.segments = segments;
    route.points = points;
    route.previewOnly = false;
    route.trackLoaded = true;
    route.pointCount = points.length;
    route.bbox = route.bbox || geo.boundsOf(segments);
    const elevations = points.map(p => p[2]).filter((v): v is number => Number.isFinite(v));
    route.elevation = elevations;
    if (elevations.length === points.length && elevations.length) {
      route.elevationRange = [Math.min(...elevations), Math.max(...elevations)];
      if (route.gain == null) route.gain = geo.gainOf(segments, 3);
    }
  }

  ensureTrack(route: RouteSummary): Promise<RouteSummary> {
    if (this.hasFullTrack(route)) return Promise.resolve(route);
    const existingJob = this.trackJobs.get(route.id);
    if (existingJob) return existingJob;
    const job = (async () => {
      let segments: TrackSegment[] = [];
      if (this.engine !== 'static') {
        try {
          const res = await fetch('/api/v1/routes/' + encodeURIComponent(route.id) + '/track?detail=full', { signal: AbortSignal.timeout(5000) });
          if (res.ok && res.headers.get('content-type')?.includes('json')) {
            segments = extractGeoJsonSegments((await res.json()).geometry);
          }
        } catch { /* fallback to static GPX */ }
      }
      if (!segments.length && (route.source === 'afcd' || route.source === 'osm')) {
        const res = await fetch(this.staticTrackUrl(route, 'gpx'), { signal: AbortSignal.timeout(5000) });
        if (!res.ok) throw new Error('轨迹文件加载失败');
        segments = geo.parseGPX(await res.text(), 'wgs84').segments;
      }
      if (!segments.length) throw new Error('路线轨迹不可用');
      this.applyFullSegments(route, segments);
      return route;
    })().finally(() => this.trackJobs.delete(route.id));
    this.trackJobs.set(route.id, job);
    return job;
  }

  async resolveSavedTrack(track: SavedTrack): Promise<{ segments: TrackSegment[]; points: TrackSegment; surfaces?: RouteSummary['surfaces']; gain?: number | null; credit?: string | null; previewOnly?: boolean }> {
    const ownSegs = geo.normalizeSegments(track.segments || track.points);
    if (ownSegs.length) {
      return { segments: ownSegs, points: geo.flattenSegments(ownSegs), surfaces: track.surfaces, gain: track.gain, credit: track.credit };
    }
    if (track.source === 'follow' && track.routeId) {
      const route = this.byId.get(track.routeId) || await this.getRouteDetail(track.routeId);
      if (route) {
        await this.ensureTrack(route);
        const segs = this.displaySegments(route);
        return { segments: segs, points: geo.flattenSegments(segs), surfaces: route.surfaces, gain: route.gain, credit: route.credit, previewOnly: route.previewOnly };
      }
    }
    throw new Error('完整轨迹不可用');
  }
}

export const routeRepo = new RouteRepository();
