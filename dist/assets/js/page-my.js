/* ============================================================
   page-my.js — 我的轨迹（GPX 导入 / 本地存储 / 编辑 / 分享）
   ============================================================ */
(function (global) {
  'use strict';
  const WE = global.WE, util = WE.util, geo = WE.geo;
  let imports = Promise.resolve();

  function fingerprint(value) {
    const bytes = new TextEncoder().encode(value);
    const fallback = () => {
      let a = 0x811c9dc5, b = 0x9e3779b9;
      for (let i = 0; i < bytes.length; i++) {
        a = Math.imul(a ^ bytes[i], 0x01000193);
        b = Math.imul(b ^ bytes[i], 0x85ebca6b);
      }
      return `fallback:${bytes.length}:${(a >>> 0).toString(16).padStart(8, '0')}${(b >>> 0).toString(16).padStart(8, '0')}`;
    };
    if (!global.crypto?.subtle) return Promise.resolve(fallback());
    return global.crypto.subtle.digest('SHA-256', bytes).then(hash =>
      'sha256:' + Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, '0')).join('')
    ).catch(fallback);
  }

  function trackVariants(points, source) {
    const variants = [points];
    if (source === 'kml') {
      // 旧记录可能是在另一个 KML 坐标系选项下导入，比较原坐标及两种转换结果。
      variants.push(geo.convertTrack(points, 'gcj'));
      variants.push(geo.convertTrack(points, 'wgs'));
    }
    return variants;
  }

  async function trackFingerprints(points, source) {
    const variants = trackVariants(points, source);
    const hashes = await Promise.all(variants.map(variant => {
      const normalized = variant.map(point => [
        Number(point[0].toFixed(5)),
        Number(point[1].toFixed(5)),
        Number.isFinite(point[2]) ? Number(point[2].toFixed(1)) : null
      ]);
      return fingerprint(JSON.stringify(normalized));
    }));
    return new Set(hashes);
  }

  async function findDuplicateTrack(tracks, points, source) {
    // 文件指纹可拦截字节完全相同的文件；轨迹指纹也覆盖旧记录及坐标系不同的重复导入。
    const candidates = tracks.filter(track =>
      ['gpx', 'kml'].includes(track.source)
      && Array.isArray(track.points)
      && track.points.length === points.length
    );
    if (!candidates.length) return null;

    const candidateHashes = await trackFingerprints(points, source);
    for (const track of candidates) {
      const existingHashes = await trackFingerprints(track.points, track.source);
      if (Array.from(candidateHashes).some(hash => existingHashes.has(hash))) return track;
    }
    return null;
  }

  function seed() {
    // 只在本地存储完全为空时写入演示轨迹，避免覆盖用户已改名或已编辑的记录。
    if (!WE.storage.isUninitialized()) return;
    const a = geo.generateTrack({ center: [120.12, 30.25], distance: 12.4, gain: 620, shape: 'loop', seed: 55, n: 180, baseEle: 80 });
    const b = geo.generateTrack({ center: [114.19, 22.56], distance: 8.7, gain: 410, shape: 'outback', seed: 66, n: 180, baseEle: 110 });
    WE.storage.write([
      { id: 'mine_demo_1', name: '杭州九溪 · 演示轨迹', city: '杭州', distance: 12.4, gain: 620, points: a.points, surfaces: a.surfaces, date: Date.now() - 86400000 * 6, source: 'demo' },
      { id: 'mine_demo_2', name: '梧桐山 · 演示轨迹', city: '深圳', distance: 8.7, gain: 410, points: b.points, surfaces: b.surfaces, date: Date.now() - 86400000 * 21, source: 'demo' }
    ]);
  }

  async function resolveTrack(track) {
    try { return await WE.data.resolveSavedTrack(track); }
    catch { return WE.data.getById(track.routeId) || track; }
  }

  function trackPoints(track) {
    if (track.points && track.points.length) return track.points;
    if (track.source === 'follow' && track.routeId) return WE.data.displayPoints(WE.data.getById(track.routeId) || {});
    return [];
  }

  function render() {
    const list = WE.storage.read();
    const host = util.$('#trackGrid');
    if (!host) return;
    const total = list.reduce((s, t) => s + (t.distance || 0), 0);
    const sum = util.$('#mySummary');
    if (sum) sum.innerHTML = `<b>${list.length}</b> 条轨迹 · 累计 <b>${total.toFixed(1)} km</b> · 本地存储，不会上传`;
    if (!list.length) {
      host.innerHTML = `<div class="empty-state" style="grid-column:1/-1">${WE.icon('upload', 38)}<div class="h3" style="margin-bottom:6px">还没有轨迹</div><div class="tiny">导入 GPX 或在上一条路线点击「跟随轨迹」</div></div>`;
      return;
    }
    host.innerHTML = list.map(t => `<article class="track-card" data-id="${t.id}">
      <div class="track-map">${WE.art.trackThumb(trackPoints(t), 560, 264, '#2e9e7b', '#e9f1ea')}</div>
      <div class="track-body">
        <h3 class="track-name">${util.esc(t.name)}</h3>
        <div class="track-meta">
          <span>${util.fmtDate(t.date || Date.now())}</span>
          <span>${(t.distance || 0).toFixed(1)} km</span>
          <span>${t.gain == null ? '爬升未提供' : '↑ ' + t.gain + ' m'}</span>
          <span class="badge badge-outline" style="padding:1px 6px">${t.source === 'follow' ? '路线副本' : t.source === 'gpx' ? 'GPX' : t.source === 'kml' ? 'KML' : t.source === 'demo' ? '演示' : '记录'}</span>
        </div>
        <div class="track-actions">
          <button class="btn btn-soft btn-sm" data-act="view">查看</button>
          <button class="btn btn-ghost btn-sm" data-act="gpx">导出</button>
          <button class="btn btn-ghost btn-sm" data-act="share">分享</button>
          <button class="btn btn-ghost btn-sm" data-act="del" style="margin-left:auto;color:var(--red-500)">删除</button>
        </div>
      </div>
    </article>`).join('');

    util.$$('.track-card', host).forEach(card => {
      const id = card.dataset.id;
      const t = list.find(x => x.id === id);
      util.$$('[data-act]', card).forEach(b => b.addEventListener('click', () => {
        const act = b.dataset.act;
        if (act === 'view') {
          resolveTrack(t).then(resolved => {
            const points = resolved.points || trackPoints(t);
            WE.modal({
              title: t.name,
              body: `<div class="track-map" style="height:280px;border-radius:12px;overflow:hidden">${WE.art.trackColored(points, resolved.surfaces || t.surfaces, 800, 480)}</div>
                <div class="stat-grid" style="margin-top:14px">
                  <div class="stat-cell"><div class="stat-label">距离</div><div class="stat-value">${(t.distance || 0).toFixed(1)}<small>km</small></div></div>
                  <div class="stat-cell"><div class="stat-label">爬升</div><div class="stat-value">${t.gain == null ? '未提供' : t.gain + '<small>m</small>'}</div></div>
                </div>
                <p class="tiny muted" style="margin:12px 0 0">${resolved.previewOnly ? '仅显示路线预览 · ' : ''}${points.length} 个航点 · 存储坐标 WGS-84${t.source === 'follow' ? ' · 跟随官方/目录路线（按路线编号引用）' : ''}</p>`,
              foot: `<button class="btn btn-ghost" data-close>关闭</button>`
            });
          }).catch(err => WE.toast('无法加载轨迹：' + (err.message || '未知错误')));
        } else if (act === 'gpx') {
          WE.data.resolveSavedTrack(t).then(resolved => {
            util.download(geo.buildGPX(resolved.points, t.name, t.credit), t.name.replace(/[\\/:*?"<>|·\s]+/g, '_') + '.gpx', 'application/gpx+xml');
            WE.toast('GPX 已导出');
          }).catch(err => WE.toast('导出失败：' + (err.message || '未知错误')));
        } else if (act === 'share') {
          location.hash = '#/share?id=' + encodeURIComponent(t.id);
        } else if (act === 'del') {
          WE.modal({
            title: '删除这条轨迹？',
            body: `<p class="section-text">「${util.esc(t.name)}」将从本地存储中移除，此操作不可撤销。</p>`,
            foot: `<button class="btn btn-ghost" data-close>取消</button><button class="btn btn-primary" id="confirmDel">确认删除</button>`,
            onMount(root, close) {
              util.$('#confirmDel', root).addEventListener('click', () => {
                if (!WE.storage.remove(id)) return;
                close(); render(); WE.toast('轨迹已删除');
              });
            }
          });
        }
      }));
    });
  }

  WE.pages = WE.pages || {};
  WE.pages.my = function () {
    seed();
    const app = util.$('#app');
    app.innerHTML = `<div class="page my-page">
      <div class="page-head">
        <div><div class="eyebrow">MY TRACKS</div><h1 class="h1" style="margin:6px 0 0">我的轨迹</h1><div class="page-desc" id="mySummary"></div></div>
        <button class="btn btn-primary" id="myImport">${WE.icon('upload', 17)} 导入轨迹文件</button>
      </div>

      <div class="upload-zone" id="dropZone">
        <div class="upload-ico">${WE.icon('upload', 24)}</div>
        <div class="h3" style="margin-bottom:5px">把 GPX / KML 文件拖到这里</div>
        <div class="tiny muted">支持 .gpx、.kml 轨迹文件。请按文件实际坐标系选择；导入后统一存为 WGS-84。</div>
        <div class="import-coord" style="margin-top:12px;display:flex;align-items:center;gap:8px;justify-content:center;flex-wrap:wrap">
          <span class="tiny muted">文件坐标系：</span>
          <select id="myCoord" class="field-input" style="width:auto;padding:6px 10px">
            <option value="wgs84" selected>WGS-84（标准 GPX / 本站下载，默认）</option>
            <option value="gcj02">GCJ-02（两步路 / 高德 / 腾讯导出）</option>
          </select>
        </div>
        <input type="file" id="myFile" accept=".gpx,.kml,application/gpx+xml,application/vnd.google-earth.kml+xml" hidden />
      </div>

      <div class="track-grid" id="trackGrid"></div>

      <div class="card" style="margin-top:26px;padding:18px 20px">
        <div class="eyebrow">PRIVACY</div>
        <h3 class="h3" style="margin:5px 0 8px">关于你的轨迹数据</h3>
        <p class="tiny muted" style="margin:0;line-height:1.8">当前为前端演示版，轨迹保存在浏览器本地存储中，不会上传服务器。正式产品应在服务端统一以 WGS-84 存储原始轨迹，按底图坐标系做展示转换，并对用户上传轨迹的版权与授权状态做明确标注。</p>
      </div>
    </div>`;

    function importFile(file) {
      if (!file) return;
      const coordSystem = util.$('#myCoord').value;
      const reader = new FileReader();
      reader.onerror = () => WE.toast('文件读取失败');
      async function saveImportedFile() {
        try {
          const content = String(reader.result || '');
          const fileHash = await fingerprint(content);
          const existingTracks = WE.storage.read();
          const sameFile = existingTracks.find(track => track.fileHash === fileHash);
          if (sameFile) {
            WE.toast(`文件已存在：「${sameFile.name || sameFile.fileName || file.name}」`);
            return;
          }

          const ext = (file.name.split('.').pop() || '').toLowerCase();
          const parsed = geo.parseTrack(content, file.name, coordSystem);
          const source = ext === 'kml' ? 'kml' : 'gpx';
          const sameTrack = await findDuplicateTrack(existingTracks, parsed.points, source);
          if (sameTrack) {
            WE.toast(`相同轨迹已存在：「${sameTrack.name || sameTrack.fileName || file.name}」`);
            return;
          }

          const gain = geo.gainOf(parsed.points);
          const saved = WE.storage.add({
            id: 'mine_' + (global.crypto?.randomUUID?.() || Date.now()), name: parsed.name, city: '导入',
            points: parsed.points, distance: +(geo.distanceOf(parsed.points) / 1000).toFixed(1),
            gain, credit: parsed.credit, date: Date.now(), source,
            fileName: file.name, fileHash
          });
          if (!saved) return;
          render(); WE.toast(`已导入「${parsed.name}」· ${parsed.points.length} 个航点（${ext.toUpperCase()}）`);
        } catch (e) { WE.toast('导入失败：' + e.message); }
      }
      reader.onload = () => { imports = imports.then(saveImportedFile); };
      reader.readAsText(file);
    }
    util.$('#myImport').addEventListener('click', () => util.$('#myFile').click());
    util.$('#dropZone').addEventListener('click', e => { if (!e.target.closest('input, select, option')) util.$('#myFile').click(); });
    util.$('#myFile').addEventListener('change', e => { importFile(e.target.files[0]); e.target.value = ''; });
    ['dragenter', 'dragover'].forEach(ev => util.$('#dropZone').addEventListener(ev, e => { e.preventDefault(); e.currentTarget.classList.add('dragover'); }));
    ['dragleave', 'drop'].forEach(ev => util.$('#dropZone').addEventListener(ev, e => { e.preventDefault(); e.currentTarget.classList.remove('dragover'); }));
    util.$('#dropZone').addEventListener('drop', e => { importFile(e.dataTransfer.files[0]); });

    render();
  };

})(window);
