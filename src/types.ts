export type TrackPoint = [number, number] | [number, number, number];
export type TrackSegment = TrackPoint[];
export type BBox = [number, number, number, number]; // [minLng, minLat, maxLng, maxLat]

export interface SurfaceSegment {
  from: number;
  to: number;
  type: string;
}

export interface PhotoVariant {
  width: number;
  height: number;
  url: string;
  file?: string;
}

export interface SceneryPhoto {
  id: string;
  place?: string;
  group?: string;
  keywords?: string;
  routes?: string[];
  alt: string;
  caption: string;
  match?: string;
  locationMatch: 'trailhead' | 'along_route' | 'nearby' | 'destination' | 'region';
  author: string;
  sourceUrl: string;
  licenseUrl: string;
  licenseName?: string;
  changes?: string;
  variants: PhotoVariant[];
}

export type RouteSource = 'afcd' | 'osm' | 'demo' | 'kml' | 'gpx' | '2bulu' | string;
export type DifficultyLevel = 'easy' | 'moderate' | 'hard' | 'unknown';

export interface RouteSummary {
  id: string;
  fileKey?: string;
  name: string;
  countryCode: string;
  country: string;
  adminRegion: string;
  city: string;
  province: string;
  location: string;
  region?: string | null;
  difficulty: DifficultyLevel;
  grade?: string | null;
  source: RouteSource;
  sourceUrl?: string | null;
  credit?: string | null;
  distance: number;
  gain: number | null;
  duration: number | null;
  elevationRange?: [number, number] | null;
  elevationSource?: string | null;
  start?: string | null;
  end?: string | null;
  tags: string[];
  highlights?: string[];
  desc: string;
  featured?: boolean;
  rating?: number | null;
  reviews?: number | null;
  heat?: number | null;
  shape?: 'loop' | 'point' | 'outback';
  searchAlias?: string;
  surfaceTypes: string[];
  surfaces: SurfaceSegment[];
  hasTrack: boolean;
  pointCount?: number;
  bbox?: BBox | null;
  cover?: string | null;
  coverLocationMatch?: string | null;
  distanceFromPointKm?: number | null;
  previewSegments?: TrackSegment[];
  previewPoints?: TrackPoint[];
  segments?: TrackSegment[];
  points?: TrackPoint[];
  elevation?: number[];
  previewOnly?: boolean;
  trackLoaded?: boolean;
  downloads?: Record<string, string>;
  bannerPhotos?: SceneryPhoto[];
  galleryPhotos?: SceneryPhoto[];
}

export interface RouteQuery {
  q?: string;
  country?: string;
  region?: string;
  city?: string;
  difficulty?: DifficultyLevel | 'all';
  source?: '' | 'afcd' | 'osm' | 'demo' | 'real' | 'official';
  maxDistance?: number | null;
  maxGain?: number | null;
  maxDuration?: number | null;
  surfaces?: string[];
  hasTrack?: boolean;
  favoritesOnly?: boolean;
  bbox?: BBox | null;
  sort?: 'recommend' | 'official' | 'hot' | 'distance' | 'gain' | 'rating';
  offset?: number;
  limit?: number;
}

export interface CountryFacet {
  code: string;
  name: string;
  count: number;
  regionCount: number;
}

export interface RegionFacet {
  countryCode: string;
  country: string;
  region: string;
  count: number;
}

export interface CityFacet {
  region?: string;
  city: string;
  count: number;
}

export interface RouteListResult {
  items: RouteSummary[];
  total: number;
  hasMore: boolean;
  engine: 'postgis' | 'static';
  facets: {
    countries: CountryFacet[];
    regions: RegionFacet[];
    cities: CityFacet[];
    sources: Record<string, number>;
  };
}

export interface SavedTrack {
  id: string;
  routeId?: string;
  name: string;
  city?: string;
  note?: string;
  segments?: TrackSegment[];
  points?: TrackPoint[];
  surfaces?: SurfaceSegment[];
  distance: number;
  gain: number | null;
  credit?: string | null;
  date: number;
  source: 'gpx' | 'kml' | 'kmz' | 'follow' | 'demo' | string;
  fileName?: string;
  fileHash?: string;
}

export interface MapTrackInput {
  id?: string;
  label?: string;
  countryCode?: string;
  segments?: TrackSegment[];
  points?: TrackPoint[];
  surfaces?: SurfaceSegment[] | null;
  color?: string;
  width?: number;
  borderWidth?: number;
  borderColor?: string;
  opacity?: number;
  showEndpoints?: boolean;
}

export interface MapOptions {
  center?: [number, number];
  zoom?: number;
  onTrackClick?: (id: string) => void;
  onViewChange?: (bbox: BBox) => void;
}

export type BasemapMode = 'auto' | 'tencent' | 'topo' | 'contour';

export interface MapController {
  clear(): void;
  setTracks(tracks: MapTrackInput[]): void;
  setHoverTrack(tr: MapTrackInput | null): void;
  focus(input: TrackSegment[] | TrackPoint[]): void;
  focusAll(): void;
  zoomBy(delta: number): void;
  highlight(points: TrackPoint[], index: number): void;
  clearHighlight(): void;
  getViewBoundsWgs(): BBox | null;
  isRealMap(): boolean;
  setBasemap?(mode: BasemapMode): void;
  getBasemapMode?(): BasemapMode;
  getActiveEngineName?(): string;
  destroy(): void;
}

export interface DestinationStory {
  destination: string;
  routeId: string;
  title: string;
  dek: string;
  intro: string;
  sections: Array<{ title: string; body: string; tag?: string }>;
  references?: Array<{ label: string; url: string }>;
}
