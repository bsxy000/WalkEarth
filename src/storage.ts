/* ============================================================
   storage.ts — IndexedDB 个人轨迹库（突破 localStorage 5MB 上限）
   自动无损迁移旧 localStorage['walkearth_tracks_v1'] 记录，
   并在隐私模式/受限环境优雅降级。
   ============================================================ */
import { geo, toast } from './core';
import type { SavedTrack } from './types';

const DB_NAME = 'WalkEarthTracksDB';
const DB_VERSION = 1;
const STORE_NAME = 'tracks';
const LEGACY_KEY = 'walkearth_tracks_v1';
const MIGRATED_FLAG = 'walkearth_idb_migrated_v1';
const FAV_KEY = 'walkearth_favorites';

let dbPromise: Promise<IDBDatabase | null> | null = null;
let cache: SavedTrack[] = [];
let initialized = false;
let backend: 'indexeddb' | 'localstorage' = 'indexeddb';

function openDB(): Promise<IDBDatabase | null> {
  if (dbPromise) return dbPromise;
  if (typeof indexedDB === 'undefined') {
    backend = 'localstorage';
    dbPromise = Promise.resolve(null);
    return dbPromise;
  }
  dbPromise = new Promise(resolve => {
    try {
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(STORE_NAME)) {
          const store = db.createObjectStore(STORE_NAME, { keyPath: 'id' });
          store.createIndex('date', 'date', { unique: false });
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => { backend = 'localstorage'; resolve(null); };
    } catch {
      backend = 'localstorage';
      resolve(null);
    }
  });
  return dbPromise;
}

function txRequest<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

function readLegacy(): SavedTrack[] | null {
  try {
    const raw = localStorage.getItem(LEGACY_KEY);
    if (raw === null) return null;
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter(t => t && typeof t === 'object') : [];
  } catch {
    return null;
  }
}

function writeLegacy(list: SavedTrack[]): boolean {
  try {
    localStorage.setItem(LEGACY_KEY, JSON.stringify(list));
    return true;
  } catch {
    toast('本地存储空间不足，请清理部分轨迹后重试');
    return false;
  }
}

function createDemoTracks(): SavedTrack[] {
  const a = geo.generateTrack({ center: [120.12, 30.25], distance: 12.4, gain: 620, shape: 'loop', seed: 55, n: 180, baseEle: 80 });
  const b = geo.generateTrack({ center: [114.19, 22.56], distance: 8.7, gain: 410, shape: 'outback', seed: 66, n: 180, baseEle: 110 });
  return [
    {
      id: 'mine_demo_1', name: '杭州九溪 · 演示轨迹', city: '杭州',
      note: '演示轨迹，支持编辑名称、送入工作台对比或导出 3:4 行迹明信片。',
      distance: 12.4, gain: 620, segments: [a.points], points: a.points, surfaces: a.surfaces,
      date: Date.now() - 86400000 * 6, source: 'demo',
    },
    {
      id: 'mine_demo_2', name: '梧桐山 · 演示轨迹', city: '深圳',
      note: '示例往返线，可导出标准 WGS-84 GPX 或直接拖拽导入本地 GPX/KML/KMZ。',
      distance: 8.7, gain: 410, segments: [b.points], points: b.points, surfaces: b.surfaces,
      date: Date.now() - 86400000 * 21, source: 'demo',
    },
  ];
}

export const trackStorage = {
  get backendName(): 'indexeddb' | 'localstorage' {
    return backend;
  },

  async init(): Promise<SavedTrack[]> {
    if (initialized) return cache;
    const db = await openDB();
    if (!db) {
      const legacy = readLegacy();
      if (legacy === null) {
        cache = createDemoTracks();
        writeLegacy(cache);
      } else {
        cache = legacy;
      }
      initialized = true;
      return cache;
    }

    const tx = db.transaction(STORE_NAME, 'readonly');
    let rows = await txRequest(tx.objectStore(STORE_NAME).getAll()) as SavedTrack[];

    const migrated = (() => { try { return localStorage.getItem(MIGRATED_FLAG) === '1'; } catch { return false; } })();
    if (!migrated) {
      const legacy = readLegacy();
      if (legacy && legacy.length) {
        const wtx = db.transaction(STORE_NAME, 'readwrite');
        const store = wtx.objectStore(STORE_NAME);
        for (const item of legacy) {
          if (item && item.id) store.put(item);
        }
        await new Promise<void>(res => { wtx.oncomplete = () => res(); wtx.onerror = () => res(); });
        rows = await txRequest(db.transaction(STORE_NAME, 'readonly').objectStore(STORE_NAME).getAll()) as SavedTrack[];
      } else if (legacy === null && rows.length === 0) {
        const demos = createDemoTracks();
        const wtx = db.transaction(STORE_NAME, 'readwrite');
        const store = wtx.objectStore(STORE_NAME);
        for (const d of demos) store.put(d);
        await new Promise<void>(res => { wtx.oncomplete = () => res(); wtx.onerror = () => res(); });
        rows = demos;
      }
      try { localStorage.setItem(MIGRATED_FLAG, '1'); } catch { /* ignore */ }
    }

    cache = rows.sort((a, b) => (b.date || 0) - (a.date || 0));
    initialized = true;
    return cache;
  },

  /** 同步读取内存缓存（调用前应确保应用已启动 init） */
  read(): SavedTrack[] {
    return cache.slice();
  },

  async add(track: SavedTrack): Promise<boolean> {
    await this.init();
    const db = await openDB();
    if (!db) {
      const next = [track, ...cache.filter(t => t.id !== track.id)];
      if (!writeLegacy(next)) return false;
      cache = next;
      return true;
    }
    try {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      tx.objectStore(STORE_NAME).put(track);
      await new Promise<void>((res, rej) => { tx.oncomplete = () => res(); tx.onerror = () => rej(tx.error); });
      cache = [track, ...cache.filter(t => t.id !== track.id)].sort((a, b) => (b.date || 0) - (a.date || 0));
      return true;
    } catch {
      toast('写入 IndexedDB 失败，请检查浏览器可用空间');
      return false;
    }
  },

  async update(id: string, patch: Partial<SavedTrack>): Promise<boolean> {
    await this.init();
    const existing = cache.find(t => t.id === id);
    if (!existing) return false;
    const updated = { ...existing, ...patch, id };
    const db = await openDB();
    if (!db) {
      const next = cache.map(t => (t.id === id ? updated : t));
      if (!writeLegacy(next)) return false;
      cache = next;
      return true;
    }
    try {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      tx.objectStore(STORE_NAME).put(updated);
      await new Promise<void>((res, rej) => { tx.oncomplete = () => res(); tx.onerror = () => rej(tx.error); });
      cache = cache.map(t => (t.id === id ? updated : t));
      return true;
    } catch {
      toast('更新轨迹失败');
      return false;
    }
  },

  async remove(id: string): Promise<boolean> {
    await this.init();
    const db = await openDB();
    if (!db) {
      const next = cache.filter(t => t.id !== id);
      if (!writeLegacy(next)) return false;
      cache = next;
      return true;
    }
    try {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      tx.objectStore(STORE_NAME).delete(id);
      await new Promise<void>((res, rej) => { tx.oncomplete = () => res(); tx.onerror = () => rej(tx.error); });
      cache = cache.filter(t => t.id !== id);
      return true;
    } catch {
      toast('删除轨迹失败');
      return false;
    }
  },

  favoriteIds(): string[] {
    try {
      const ids = JSON.parse(localStorage.getItem(FAV_KEY) || '[]');
      return Array.isArray(ids) ? ids : [];
    } catch {
      return [];
    }
  },

  toggleFavorite(id: string): boolean | null {
    const ids = new Set(this.favoriteIds());
    if (ids.has(id)) ids.delete(id); else ids.add(id);
    try {
      localStorage.setItem(FAV_KEY, JSON.stringify([...ids]));
      return ids.has(id);
    } catch {
      toast('保存收藏失败：浏览器存储不可用');
      return null;
    }
  },
};
