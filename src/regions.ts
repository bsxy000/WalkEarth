/* ============================================================
   regions.ts — 国家 / 省级同级地区（4直辖市与港澳台同级）/ 地理大区规范目录
   面向全球扩展设计：当前完整覆盖中国 34 个省级同级行政区，
   后端新增任意国家（如 JP / NP / CH）时自动动态呈现在国家切换栏中。
   ============================================================ */

export interface MacroZone {
  id: string;
  label: string;
  en: string;
  regions: string[];
}

export const CHINA_MACRO_ZONES: MacroZone[] = [
  {
    id: 'direct-hmt',
    label: '直辖市 & 港澳台',
    en: 'MUNICIPALITIES & HK / MO / TW',
    regions: ['北京', '天津', '上海', '重庆', '香港', '澳门', '台湾'],
  },
  {
    id: 'east',
    label: '华东',
    en: 'EAST CHINA',
    regions: ['浙江', '江苏', '安徽', '福建', '江西', '山东'],
  },
  {
    id: 'south',
    label: '华南',
    en: 'SOUTH CHINA',
    regions: ['广东', '广西', '海南'],
  },
  {
    id: 'southwest',
    label: '西南',
    en: 'SOUTHWEST',
    regions: ['四川', '云南', '贵州', '西藏'],
  },
  {
    id: 'central',
    label: '华中',
    en: 'CENTRAL CHINA',
    regions: ['河南', '湖北', '湖南'],
  },
  {
    id: 'north',
    label: '华北',
    en: 'NORTH CHINA',
    regions: ['河北', '山西', '内蒙古'],
  },
  {
    id: 'northwest',
    label: '西北',
    en: 'NORTHWEST',
    regions: ['陕西', '甘肃', '青海', '宁夏', '新疆'],
  },
  {
    id: 'northeast',
    label: '东北',
    en: 'NORTHEAST',
    regions: ['辽宁', '吉林', '黑龙江'],
  },
];

export const ALL_CN_REGIONS: string[] = CHINA_MACRO_ZONES.flatMap(z => z.regions);

export const REGION_ORDER_INDEX = new Map<string, number>(
  ALL_CN_REGIONS.map((name, idx) => [name, idx])
);

/** 发现页顶部快捷胶囊推荐顺序（兼顾直辖市、港澳台与全国核心徒步大区） */
export const QUICK_REGION_BAR = ['北京', '浙江', '四川', '云南', '广东', '香港', '台湾', '澳门', '西藏', '新疆'];

export const HK_DISTRICT_MAP: Record<string, string> = {
  '香港島': '港岛',
  '西貢': '西贡',
  '西贡': '西贡',
  '大嶼山': '大屿山',
  '新界北區': '新界北',
  '新界中區': '新界中',
  '新界西區': '新界西',
};

export function normalizeAdminRegion(raw: string | null | undefined, fallbackCity?: string): string {
  const val = (raw || fallbackCity || '').trim();
  const aliases: Record<string, string> = {
    '中国香港': '香港',
    '香港特别行政区': '香港',
    '中国澳门': '澳门',
    '澳门特别行政区': '澳门',
    '中国台湾': '台湾',
    '台湾省': '台湾',
    '北京市': '北京',
    '上海市': '上海',
    '天津市': '天津',
    '重庆市': '重庆',
  };
  return aliases[val] || val;
}

export function zoneOfRegion(region: string): string {
  const found = CHINA_MACRO_ZONES.find(z => z.regions.includes(region));
  return found ? found.label : '其他地区';
}

export function compareRegions(a: string, b: string): number {
  const ia = REGION_ORDER_INDEX.get(a);
  const ib = REGION_ORDER_INDEX.get(b);
  if (ia !== undefined && ib !== undefined) return ia - ib;
  if (ia !== undefined) return -1;
  if (ib !== undefined) return 1;
  return a.localeCompare(b, 'zh-CN');
}
