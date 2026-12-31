/* ============================================================
   page-my.js — 我的轨迹（GPX/KML 导入 / 重命名编辑 / 工作台联动 / 分享）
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
    if (!WE.storage.isUninitialized()) return;
    const a = geo.generateTrack({ center: [120.12, 30.25], distance: 12.4, gain: 620, shape: 'loop', seed: 55, n: 180, baseEle: 80 });
    const b = geo.generateTrack({ center: [114.19, 22.56], distance: 8.7, gain: 410, shape: 'outback', seed: 66, n: 180, baseEle: 110 });
    WE.storage.write([
      { id: 'mine_demo_1', name: '杭州九溪 · 演示轨迹', city: '杭州', note: '演示轨迹，支持编辑名称、加入工作台或导出行迹明信片。', distance: 12.4, gain: 620, segments: [a.points], points: a.points, surfaces: a.surfaces, date: Date.now() - 86400000 * 6, source: 'demo' },
      { id: 'mine_demo_2', name: '梧桐山 · 演示轨迹', city: '深圳', note: '示例往返线，可点击查看海拔轮廓或导出标准 WGS-84 GPX。', distance: 8.7, gain: 410, segments: [b.points], points: b.points, surfaces: b.surfaces, date: Date.now() - 86400000 * 21, source: 'demo' }
    ]);
  }

  async function resolveTrack(track) {
    try { return await WE.data.resolveSavedTrack(track); }
    catch { return WE.data.getById(track.routeId) || track; }
  }

  function trackSegmentsOf(track) {
    const direct = geo.normalizeSegments(track.segments || track.points);
    if (direct.length) return direct;
    if (track.source === 'follow' && track.routeId) {
      return WE.data.displaySegments(WE.data.getById(track.routeId) || {});
    }
    return [];
  }

  function miniElevationSVG(points) {
    const eles = (points || []).map(p => p[2]).filter(Number.isFinite);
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

  function openEditModal(t) {
    WE.modal({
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
        const nameInput = util.$('#editTrackName', root);
        const submit = () => {
          const name = nameInput.value.trim();
          if (!name) { WE.toast('轨迹名称不能为空'); nameInput.focus(); return; }
          const city = util.$('#editTrackCity', root).value.trim() || '未分类';
          const note = util.$('#editTrackNote', root).value.trim();
          if (!WE.storage.update(t.id, { name, city, note })) return;
          close();
          render();
          WE.toast('轨迹信息已更新');
        };
        util.$('#saveTrackEdit', root).addEventListener('click', submit);
        nameInput.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); submit(); } });
      }
    });
  }

  function render() {
    const list = WE.storage.read();
    const host = util.$('#trackGrid');
    if (!host) return;
    const total = list.reduce((s, t) => s + (t.distance || 0), 0);
    const sum = util.$('#mySummary');
    if (sum) sum.innerHTML = `<b class="mono-num">${list.length}</b> 条轨迹 · 累计 <b class="mono-num">${total.toFixed(1)} km</b> · 仅保存于当前浏览器，不会自动上传`;

    if (!list.length) {
      host.innerHTML = `<div class="empty-state" style="grid-column:1/-1">${WE.icon('upload', 36)}<div class="h3" style="margin-bottom:6px">还没有保存的轨迹</div><div class="tiny">拖入 GPX / KML 文件，或在路线详情点击「存入轨迹」</div></div>`;
      return;
    }

    host.innerHTML = list.map(t => `<article class="track-card" data-id="${util.esc(t.id)}">
      <div class="track-map">${WE.art.trackThumb(trackSegmentsOf(t), 560, 280, '#1a6953', '#efede6')}</div>
      <div class="track-body">
        <div class="track-name-row">
          <h3 class="track-name">${util.esc(t.name)}</h3>
          <button class="icon-btn" type="button" data-act="edit" style="width:28px;height:28px;flex:none" title="重命名与备注" aria-label="编辑轨迹">${WE.icon('edit', 14)}</button>
        </div>
        ${t.note ? `<p class="track-note">${util.esc(t.note)}</p>` : ''}
        <div class="track-meta mono-num">
          <span>${util.fmtDate(t.date || Date.now())}</span>
          <span>${(t.distance || 0).toFixed(1)} km</span>
          ${t.gain != null ? `<span>↑ ${t.gain} m</span>` : ''}
          <span class="badge badge-outline" style="padding:1px 6px">${t.source === 'follow' ? '路线副本' : t.source === 'gpx' ? 'GPX' : t.source === 'kml' ? 'KML' : t.source === 'demo' ? '演示' : '记录'}</span>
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

    util.$$('.track-card', host).forEach(card => {
      const id = card.dataset.id;
      const t = list.find(x => x.id === id);
      if (!t) return;
      util.$$('[data-act]', card).forEach(b => b.addEventListener('click', () => {
        const act = b.dataset.act;
        if (act === 'edit') {
          openEditModal(t);
        } else if (act === 'view') {
          resolveTrack(t).then(resolved => {
            const segs = geo.normalizeSegments(resolved.segments || resolved.points || trackSegmentsOf(t));
            const points = geo.flattenSegments(segs);
            WE.modal({
              title: t.name,
              size: 'lg',
              body: `<div class="track-map" style="height:280px;border-radius:12px;overflow:hidden;border:1px solid var(--line)">${WE.art.trackColored(segs, resolved.surfaces || t.surfaces, 800, 460)}</div>
                ${miniElevationSVG(points)}
                <div class="stat-grid" style="margin-top:12px">
                  <div class="stat-cell"><div class="stat-label">距离</div><div class="stat-value mono-num">${(t.distance || 0).toFixed(1)}<small>km</small></div></div>
                  <div class="stat-cell"><div class="stat-label">累计爬升</div><div class="stat-value mono-num ${t.gain == null ? 'is-empty' : ''}">${t.gain == null ? '未提供' : t.gain + '<small>m</small>'}</div></div>
                </div>
                ${t.note ? `<p class="tiny" style="margin:10px 0 0;color:var(--ink-2)">${util.esc(t.note)}</p>` : ''}
                <p class="tiny muted" style="margin:10px 0 0">${resolved.previewOnly ? '仅显示路线预览 · ' : ''}${points.length} 个航点${segs.length > 1 ? ` · ${segs.length} 段轨迹` : ''} · 存储坐标 WGS-84</p>`,
              foot: `<a class="btn btn-soft" href="#/workbench?addMine=${encodeURIComponent(t.id)}" data-close>在工作台打开</a>
                <button class="btn btn-primary" type="button" data-close>关闭</button>`
            });
          }).catch(err => WE.toast('无法加载轨迹：' + (err.message || '未知错误')));
        } else if (act === 'gpx') {
          WE.data.resolveSavedTrack(t).then(resolved => {
            const segs = geo.normalizeSegments(resolved.segments || resolved.points);
            util.download(geo.buildGPX(segs, t.name, t.credit), t.name.replace(/[\\/:*?"<>|·\s]+/g, '_') + '.gpx', 'application/gpx+xml');
            WE.toast('GPX 已导出（WGS-84）');
          }).catch(err => WE.toast('导出失败：' + (err.message || '未知错误')));
        } else if (act === 'share') {
          location.hash = '#/share?id=' + encodeURIComponent(t.id);
        } else if (act === 'del') {
          WE.modal({
            title: '删除这条轨迹？',
            body: `<p class="section-text">「${util.esc(t.name)}」将从浏览器本地存储中移除，此操作不可撤销。</p>`,
            foot: `<button class="btn btn-ghost" type="button" data-close>取消</button><button class="btn btn-primary" type="button" id="confirmDel">确认删除</button>`,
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
        <div>
          <div class="eyebrow">MY TRACKS · LOCAL ARCHIVE</div>
          <h1 class="h1" style="margin:6px 0 0">我的轨迹</h1>
          <div class="page-desc" id="mySummary"></div>
        </div>
        <button class="btn btn-primary" type="button" id="myImport">${WE.icon('upload', 16)} 导入 GPX / KML</button>
      </div>

      <div class="upload-zone" id="dropZone">
        <div class="upload-ico">${WE.icon('upload', 22)}</div>
        <div class="h3" style="margin-bottom:5px">把 GPX 或 KML 文件拖到这里</div>
        <div class="tiny muted">支持多段轨迹（MultiLineString / gx:Track）。请按来源选择原始坐标系，导入后统一以 WGS-84 保存。</div>
        <div style="margin-top:12px;display:flex;align-items:center;gap:8px;justify-content:center;flex-wrap:wrap">
          <label class="tiny muted" for="myCoord">文件坐标系：</label>
          <select id="myCoord" class="field-input" style="width:auto;padding:5px 10px">
            <option value="wgs84" selected>WGS-84（标准 GPX / 本站下载，默认）</option>
            <option value="gcj02">GCJ-02（两步路 / 高德 / 腾讯导出）</option>
          </select>
        </div>
        <input type="file" id="myFile" accept=".gpx,.kml,application/gpx+xml,application/vnd.google-earth.kml+xml" hidden />
      </div>

      <div class="track-grid" id="trackGrid"></div>

      <div class="card" style="margin-top:26px;padding:18px 20px">
        <div class="eyebrow">PRIVACY &amp; FORMAT</div>
        <h3 class="h3" style="margin:4px 0 6px">本地优先与坐标说明</h3>
        <p class="tiny muted" style="margin:0;line-height:1.8">你的个人轨迹保存在当前浏览器本地存储中，不会上传至任何服务器。每条导入记录可重命名、写备注、送入地图工作台对比，或生成 3:4 徒步明信片 PNG 分享。</p>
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
          const segs = parsed.segments;
          const gain = geo.gainOf(segs);
          const saved = WE.storage.add({
            id: 'mine_' + (global.crypto?.randomUUID?.() || Date.now()),
            name: parsed.name,
            city: '导入',
            note: '',
            segments: segs,
            points: parsed.points,
            distance: +(geo.distanceOf(segs) / 1000).toFixed(1),
            gain,
            credit: parsed.credit,
            date: Date.now(),
            source,
            fileName: file.name,
            fileHash
          });
          if (!saved) return;
          render();
          WE.toast(`已导入「${parsed.name}」· ${parsed.points.length} 个航点`);
        } catch (e) { WE.toast('导入失败：' + e.message); }
      }
      reader.onload = () => { imports = imports.then(saveImportedFile); };
      reader.readAsText(file);
    }

    util.$('#myImport').addEventListener('click', () => util.$('#myFile').click());
    util.$('#dropZone').addEventListener('click', e => { if (!e.target.closest('input, select, option, label')) util.$('#myFile').click(); });
    util.$('#myFile').addEventListener('change', e => { importFile(e.target.files[0]); e.target.value = ''; });
    ['dragenter', 'dragover'].forEach(ev => util.$('#dropZone').addEventListener(ev, e => { e.preventDefault(); e.currentTarget.classList.add('dragover'); }));
    ['dragleave', 'drop'].forEach(ev => util.$('#dropZone').addEventListener(ev, e => { e.preventDefault(); e.currentTarget.classList.remove('dragover'); }));
    util.$('#dropZone').addEventListener('drop', e => { importFile(e.dataTransfer.files[0]); });

    render();
  };

})(window);
