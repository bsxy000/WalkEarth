/* ============================================================
   pages/my.ts — 我的轨迹（IndexedDB 本地轨迹库 + GPX/KML/KMZ 直接拖拽解析）
   ============================================================ */
import { art, geo, icon, modal, toast, util } from '../core';
import { routeRepo } from '../repository';
import { trackStorage } from '../storage';
import type { SavedTrack, TrackPoint, TrackSegment } from '../types';

let importsQueue: Promise<void> = Promise.resolve();

async function fingerprintBuffer(buf: ArrayBuffer | Uint8Array): Promise<string> {
  const bytes = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
  const fallback = () => {
    let a = 0x811c9dc5, b = 0x9e3779b9;
    for (let i = 0; i < bytes.length; i++) {
      a = Math.imul(a ^ bytes[i], 0x01000193);
      b = Math.imul(b ^ bytes[i], 0x85ebca6b);
    }
    return `fallback:${bytes.length}:${(a >>> 0).toString(16).padStart(8, '0')}${(b >>> 0).toString(16).padStart(8, '0')}`;
  };
  if (typeof crypto === 'undefined' || !crypto.subtle) return fallback();
  try {
    const hash = await crypto.subtle.digest('SHA-256', bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer);
    return 'sha256:' + Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, '0')).join('');
  } catch {
    return fallback();
  }
}

function trackVariants(points: TrackPoint[], source: string): TrackPoint[][] {
  const variants: TrackPoint[][] = [points];
  if (source === 'kml' || source === 'kmz') {
    variants.push(geo.convertTrack(points, 'gcj'));
    variants.push(geo.convertTrack(points, 'wgs'));
  }
  return variants;
}

async function trackFingerprints(points: TrackPoint[], source: string): Promise<Set<string>> {
  const variants = trackVariants(points, source);
  const enc = new TextEncoder();
  const hashes = await Promise.all(variants.map(variant => {
    const normalized = variant.map(pt => [
      Number(pt[0].toFixed(5)),
      Number(pt[1].toFixed(5)),
      Number.isFinite(pt[2]) ? Number((pt[2] as number).toFixed(1)) : null,
    ]);
    return fingerprintBuffer(enc.encode(JSON.stringify(normalized)));
  }));
  return new Set(hashes);
}

async function findDuplicateTrack(tracks: SavedTrack[], points: TrackPoint[], source: string): Promise<SavedTrack | null> {
  const candidates = tracks.filter(track =>
    ['gpx', 'kml', 'kmz'].includes(track.source) &&
    Array.isArray(track.points) &&
    track.points.length === points.length
  );
  if (!candidates.length) return null;
  const candidateHashes = await trackFingerprints(points, source);
  for (const track of candidates) {
    const existingHashes = await trackFingerprints(track.points!, track.source);
    if (Array.from(candidateHashes).some(h => existingHashes.has(h))) return track;
  }
  return null;
}

function trackSegmentsOf(track: SavedTrack): TrackSegment[] {
  const direct = geo.normalizeSegments(track.segments || track.points);
  if (direct.length) return direct;
  if (track.source === 'follow' && track.routeId) {
    return routeRepo.displaySegments(routeRepo.getCachedById(track.routeId));
  }
  return [];
}

function miniElevationSVG(points: TrackPoint[]): string {
  const eles = (points || []).map(p => p[2]).filter((v): v is number => Number.isFinite(v));
  if (eles.length < 4 || eles.length !== points.length) return '';
  const min = Math.min(...eles), max = Math.max(...eles);
  const span = Math.max(1, max - min);
  const W = 680, H = 96, pad = 10;
  const step = Math.max(1, Math.floor(eles.length / 160));
  let d = '', area = `M${pad} ${H - pad}`;
  for (let i = 0; i < eles.length; i += step) {
    const x = pad + (i / (eles.length - 1)) * (W - pad * 2);
    const y = H - pad - ((eles[i] - min) / span) * (H - pad * 2);
    d += (d ? ' L' : 'M') + x.toFixed(1) + ' ' + y.toFixed(1);
    area += ' L' + x.toFixed(1) + ' ' + y.toFixed(1);
  }
  area += ` L${W - pad} ${H - pad} Z`;
  return `<div style="margin-top:12px;border:1px solid var(--line);border-radius:10px;padding:8px 10px;background:var(--bg)">
    <div style="display:flex;justify-content:space-between;font-size:11px;color:var(--muted);margin-bottom:4px">
      <span>海拔剖面</span><span class="mono-num">最低 ${Math.round(min)} m · 最高 ${Math.round(max)} m</span>
    </div>
    <svg viewBox="0 0 ${W} ${H}" style="width:100%;height:78px">
      <path d="${area}" fill="#1a6953" opacity=".12"/>
      <path d="${d}" fill="none" stroke="#1a6953" stroke-width="2.2" stroke-linejoin="round"/>
    </svg>
  </div>`;
}

export function renderMyTracksPage(): () => void {
  const app = util.$('#app')!;
  let destroyed = false;

  const openEditModal = (t: SavedTrack) => {
    modal({
      title: '编辑轨迹信息',
      body: `<div style="display:grid;gap:12px">
        <div>
          <label class="field-label" for="editTrackName">轨迹名称</label>
          <input id="editTrackName" class="field-input" type="text" maxlength="80" value="${util.esc(t.name || '')}" placeholder="例如：周末大潭郊游径" />
        </div>
        <div>
          <label class="field-label" for="editTrackCity">所在城市 / 区域</label>
          <input id="editTrackCity" class="field-input" type="text" maxlength="40" value="${util.esc(t.city || '')}" placeholder="例如：中国香港、杭州" />
        </div>
        <div>
          <label class="field-label" for="editTrackNote">行迹备注（选填）</label>
          <textarea id="editTrackNote" class="field-input" rows="3" maxlength="300" placeholder="记录当天天气、路况或心情…">${util.esc(t.note || '')}</textarea>
        </div>
      </div>`,
      foot: `<button class="btn btn-ghost" type="button" data-close>取消</button><button class="btn btn-primary" type="button" id="saveTrackEdit">保存修改</button>`,
      onMount(root, close) {
        const nameInput = util.$<HTMLInputElement>('#editTrackName', root)!;
        const submit = async () => {
          const name = nameInput.value.trim();
          if (!name) { toast('轨迹名称不能为空'); nameInput.focus(); return; }
          const city = util.$<HTMLInputElement>('#editTrackCity', root)?.value.trim() || '未分类';
          const note = util.$<HTMLTextAreaElement>('#editTrackNote', root)?.value.trim() || '';
          const ok = await trackStorage.update(t.id, { name, city, note });
          if (!ok) return;
          close();
          if (!destroyed) renderGrid();
          toast('轨迹信息已更新');
        };
        util.$('#saveTrackEdit', root)?.addEventListener('click', () => { void submit(); });
        nameInput.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); void submit(); } });
      },
    });
  };

  const renderGrid = () => {
    const list = trackStorage.read();
    const host = util.$('#trackGrid');
    if (!host) return;
    const total = list.reduce((s, t) => s + (t.distance || 0), 0);
    const storagePill = trackStorage.backendName === 'indexeddb'
      ? '<span class="engine-pill postgis" title="大容量 IndexedDB 本地数据库存储（无 5MB 限制）">IndexedDB</span>'
      : '<span class="engine-pill static">localStorage</span>';
    const sum = util.$('#mySummary');
    if (sum) sum.innerHTML = `<b class="mono-num">${list.length}</b> 条轨迹 · 累计 <b class="mono-num">${total.toFixed(1)} km</b> · 仅保存在当前浏览器 ${storagePill}`;

    if (!list.length) {
      host.innerHTML = `<div class="empty-state" style="grid-column:1/-1">${icon('upload', 36)}<div class="h3" style="margin-bottom:6px">还没有保存的轨迹</div><div class="tiny">拖入 GPX / KML / KMZ 文件，或在路线详情点击「存入轨迹」</div></div>`;
      return;
    }

    const sourceBadgeText = (s: string) => {
      if (s === 'follow') return '路线副本';
      if (s === 'gpx') return 'GPX';
      if (s === 'kml') return 'KML';
      if (s === 'kmz') return 'KMZ';
      if (s === 'demo') return '演示';
      return '记录';
    };

    host.innerHTML = list.map(t => `<article class="track-card" data-id="${util.esc(t.id)}">
      <div class="track-map">${art.trackThumb(trackSegmentsOf(t), 560, 280, '#1a6953', '#efede6')}</div>
      <div class="track-body">
        <div class="track-name-row">
          <h3 class="track-name">${util.esc(t.name)}</h3>
          <button class="icon-btn" type="button" data-act="edit" style="width:28px;height:28px;flex:none" title="重命名与备注" aria-label="编辑轨迹">${icon('edit', 14)}</button>
        </div>
        ${t.note ? `<p class="track-note">${util.esc(t.note)}</p>` : ''}
        <div class="track-meta mono-num">
          <span>${util.fmtDate(t.date || Date.now())}</span>
          <span>${(t.distance || 0).toFixed(1)} km</span>
          ${t.gain != null ? `<span>↑ ${t.gain} m</span>` : ''}
          <span class="badge badge-outline" style="padding:1px 6px">${sourceBadgeText(t.source)}</span>
        </div>
        <div class="track-actions">
          <button class="btn btn-soft btn-sm" type="button" data-act="view">查看</button>
          <a class="btn btn-ghost btn-sm" href="#/workbench?addMine=${encodeURIComponent(t.id)}">工作台</a>
          <button class="btn btn-ghost btn-sm" type="button" data-act="gpx">导出</button>
          <button class="btn btn-ghost btn-sm" type="button" data-act="share">明信片</button>
          <button class="btn btn-ghost btn-sm" type="button" data-act="del" style="margin-left:auto;color:var(--red-500)">删除</button>
        </div>
      </div>
    </article>`).join('');

    util.$$<HTMLElement>('.track-card', host).forEach(card => {
      const id = card.dataset.id!;
      const t = list.find(x => x.id === id);
      if (!t) return;
      util.$$<HTMLElement>('[data-act]', card).forEach(b => b.addEventListener('click', () => {
        const act = b.dataset.act;
        if (act === 'edit') {
          openEditModal(t);
        } else if (act === 'view') {
          void routeRepo.resolveSavedTrack(t).catch(() => ({
            segments: trackSegmentsOf(t),
            points: geo.flattenSegments(trackSegmentsOf(t)),
            surfaces: t.surfaces,
            previewOnly: false,
          })).then(resolved => {
            const segs = geo.normalizeSegments(resolved.segments || resolved.points || trackSegmentsOf(t));
            const points = geo.flattenSegments(segs);
            modal({
              title: t.name,
              size: 'lg',
              body: `<div class="track-map" style="height:280px;border-radius:12px;overflow:hidden;border:1px solid var(--line)">${art.trackColored(segs, resolved.surfaces || t.surfaces, 800, 460)}</div>
                ${miniElevationSVG(points)}
                <div class="stat-grid" style="margin-top:12px">
                  <div class="stat-cell"><div class="stat-label">距离</div><div class="stat-value mono-num">${(t.distance || 0).toFixed(1)}<small>km</small></div></div>
                  <div class="stat-cell"><div class="stat-label">累计爬升</div><div class="stat-value mono-num ${t.gain == null ? 'is-empty' : ''}">${t.gain == null ? '未提供' : t.gain + '<small>m</small>'}</div></div>
                </div>
                ${t.note ? `<p class="tiny" style="margin:10px 0 0;color:var(--ink-2)">${util.esc(t.note)}</p>` : ''}
                <p class="tiny muted" style="margin:10px 0 0">${resolved.previewOnly ? '仅显示路线预览 · ' : ''}${points.length} 个航点${segs.length > 1 ? ` · ${segs.length} 段轨迹` : ''} · 存储坐标 WGS-84</p>`,
              foot: `<a class="btn btn-soft" href="#/workbench?addMine=${encodeURIComponent(t.id)}" data-close>在工作台打开</a>
                <button class="btn btn-primary" type="button" data-close>关闭</button>`,
            });
          });
        } else if (act === 'gpx') {
          void routeRepo.resolveSavedTrack(t).then(resolved => {
            const segs = geo.normalizeSegments(resolved.segments || resolved.points);
            util.download(geo.buildGPX(segs, t.name, t.credit || undefined), t.name.replace(/[\\/:*?"<>|·\s]+/g, '_') + '.gpx', 'application/gpx+xml');
            toast('GPX 已导出（WGS-84）');
          }).catch(err => toast('导出失败：' + ((err as Error).message || '未知错误')));
        } else if (act === 'share') {
          location.hash = '#/share?id=' + encodeURIComponent(t.id);
        } else if (act === 'del') {
          modal({
            title: '删除这条轨迹？',
            body: `<p class="section-text">「${util.esc(t.name)}」将从浏览器本地存储中移除，此操作不可撤销。</p>`,
            foot: `<button class="btn btn-ghost" type="button" data-close>取消</button><button class="btn btn-primary" type="button" id="confirmDel">确认删除</button>`,
            onMount(root, close) {
              util.$('#confirmDel', root)?.addEventListener('click', async () => {
                const ok = await trackStorage.remove(id);
                if (!ok) return;
                close();
                if (!destroyed) renderGrid();
                toast('轨迹已删除');
              });
            },
          });
        }
      }));
    });
  };

  app.innerHTML = `<div class="page my-page">
    <div class="page-head">
      <div>
        <div class="eyebrow">MY TRACKS · INDEXEDDB ARCHIVE</div>
        <h1 class="h1" style="margin:6px 0 0">我的轨迹</h1>
        <div class="page-desc" id="mySummary">正在读取本地轨迹库…</div>
      </div>
      <button class="btn btn-primary" type="button" id="myImport">${icon('upload', 16)} 导入 GPX / KML / KMZ</button>
    </div>

    <div class="upload-zone" id="dropZone">
      <div class="upload-ico">${icon('upload', 22)}</div>
      <div class="h3" style="margin-bottom:5px">把 GPX、KML 或 KMZ 压缩包拖到这里</div>
      <div class="tiny muted">原生支持浏览器端直解 <b>.kmz</b> 压缩轨迹与多段线路（MultiLineString / gx:Track），导入后自动转换并以 WGS-84 写入 IndexedDB。</div>
      <div style="margin-top:12px;display:flex;align-items:center;gap:8px;justify-content:center;flex-wrap:wrap">
        <label class="tiny muted" for="myCoord">文件坐标系：</label>
        <select id="myCoord" class="field-input" style="width:auto;padding:5px 10px">
          <option value="wgs84" selected>WGS-84（标准 GPX / 本站下载，默认）</option>
          <option value="gcj02">GCJ-02（两步路 / 高德 / 腾讯 KML / KMZ）</option>
        </select>
      </div>
      <input type="file" id="myFile" accept=".gpx,.kml,.kmz,application/gpx+xml,application/vnd.google-earth.kml+xml,application/vnd.google-earth.kmz" hidden />
    </div>

    <div class="track-grid" id="trackGrid"></div>

    <div class="card" style="margin-top:26px;padding:18px 20px">
      <div class="eyebrow">PRIVACY &amp; STORAGE</div>
      <h3 class="h3" style="margin:4px 0 6px">IndexedDB 大容量本地优先存储</h3>
      <p class="tiny muted" style="margin:0;line-height:1.8">个人轨迹已升级为浏览器 IndexedDB 持久化存储（突破旧版 localStorage 5MB 上限，并自动无损迁移历史记录），所有轨迹均仅存于本机、不上传至任何服务器。可直接导入两步路/六只脚导出的 .kmz，无需手动解压。</p>
    </div>
  </div>`;

  const importFile = (file: File | undefined) => {
    if (!file) return;
    const coordSystem = (util.$<HTMLSelectElement>('#myCoord')?.value || 'wgs84') as 'wgs84' | 'gcj02';
    importsQueue = importsQueue.then(async () => {
      try {
        const { parsed, rawBuffer } = await geo.parseFile(file, coordSystem);
        const fileHash = await fingerprintBuffer(rawBuffer);
        const existingTracks = trackStorage.read();
        const sameFile = existingTracks.find(track => track.fileHash === fileHash);
        if (sameFile) {
          toast(`文件已存在：「${sameFile.name || sameFile.fileName || file.name}」`);
          return;
        }
        const sameTrack = await findDuplicateTrack(existingTracks, parsed.points, parsed.format);
        if (sameTrack) {
          toast(`相同轨迹已存在：「${sameTrack.name || sameTrack.fileName || file.name}」`);
          return;
        }
        const segs = parsed.segments;
        const gain = geo.gainOf(segs);
        const saved = await trackStorage.add({
          id: 'mine_' + (typeof crypto !== 'undefined' && crypto.randomUUID ? crypto.randomUUID() : Date.now()),
          name: parsed.name,
          city: '导入',
          note: '',
          segments: segs,
          points: parsed.points,
          distance: +(geo.distanceOf(segs) / 1000).toFixed(1),
          gain,
          credit: parsed.credit,
          date: Date.now(),
          source: parsed.format,
          fileName: file.name,
          fileHash,
        });
        if (!saved) return;
        if (!destroyed) renderGrid();
        toast(`已导入 ${parsed.format.toUpperCase()}「${parsed.name}」· ${parsed.points.length} 个航点`);
      } catch (e) {
        toast('导入失败：' + ((e as Error).message || '文件格式不支持'));
      }
    });
  };

  const myFile = util.$<HTMLInputElement>('#myFile')!;
  const dropZone = util.$('#dropZone')!;
  util.$('#myImport')?.addEventListener('click', () => myFile.click());
  dropZone.addEventListener('click', e => { if (!(e.target as Element).closest('input, select, option, label')) myFile.click(); });
  myFile.addEventListener('change', () => { importFile(myFile.files?.[0]); myFile.value = ''; });
  ['dragenter', 'dragover'].forEach(ev => dropZone.addEventListener(ev, e => { e.preventDefault(); dropZone.classList.add('dragover'); }));
  ['dragleave', 'drop'].forEach(ev => dropZone.addEventListener(ev, e => { e.preventDefault(); dropZone.classList.remove('dragover'); }));
  dropZone.addEventListener('drop', e => { importFile((e as DragEvent).dataTransfer?.files?.[0]); });

  void Promise.all([trackStorage.init(), routeRepo.getAllRoutes().catch(() => [])]).then(() => {
    if (!destroyed) renderGrid();
  });

  return () => { destroyed = true; };
}
