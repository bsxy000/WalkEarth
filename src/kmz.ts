/* ============================================================
   kmz.ts — 零依赖纯浏览器 KMZ (ZIP) 解压器
   基于 Web Standards DecompressionStream('deflate-raw')，
   支持 Store(0) 与 Deflate(8)，自动定位 Central Directory，
   无需手动解压即可直接导入两步路 / Google Earth 导出的 .kmz 轨迹。
   ============================================================ */

function findEocdOffset(view: DataView): number {
  const minOffset = Math.max(0, view.byteLength - 65557);
  for (let i = view.byteLength - 22; i >= minOffset; i--) {
    if (view.getUint32(i, true) === 0x06054b50) return i;
  }
  return -1;
}

async function inflateRaw(compressed: Uint8Array): Promise<Uint8Array> {
  if (typeof DecompressionStream !== 'function') {
    throw new Error('当前浏览器不支持内置 KMZ 解压，请先解压出 doc.kml 后导入');
  }
  const copy = new Uint8Array(compressed.byteLength);
  copy.set(compressed);
  const ds = new DecompressionStream('deflate-raw');
  // Concurrent pipeThrough avoids Chromium TransformStream backpressure deadlock
  const ab = await new Response(new Blob([copy]).stream().pipeThrough(ds)).arrayBuffer();
  return new Uint8Array(ab);
}

export function isZipBuffer(buffer: ArrayBuffer): boolean {
  if (buffer.byteLength < 4) return false;
  const bytes = new Uint8Array(buffer, 0, 4);
  return bytes[0] === 0x50 && bytes[1] === 0x4b && (bytes[2] === 0x03 || bytes[2] === 0x05);
}

/** 从 KMZ (ZIP) 字节数组中提取 KML 文本（优先 doc.kml，其次任意 .kml） */
export async function extractKmlFromKmz(buffer: ArrayBuffer): Promise<string> {
  const view = new DataView(buffer);
  const bytes = new Uint8Array(buffer);
  const eocd = findEocdOffset(view);
  if (eocd < 0) throw new Error('KMZ 压缩包结构损坏（未找到目录尾）');

  const entryCount = view.getUint16(eocd + 10, true);
  const cdOffset = view.getUint32(eocd + 16, true);
  const decoder = new TextDecoder('utf-8');

  interface ZipEntry {
    name: string;
    method: number;
    compSize: number;
    localHeaderOffset: number;
  }

  const entries: ZipEntry[] = [];
  let ptr = cdOffset;
  for (let i = 0; i < entryCount && ptr + 46 <= view.byteLength; i++) {
    if (view.getUint32(ptr, true) !== 0x02014b50) break;
    const method = view.getUint16(ptr + 10, true);
    const compSize = view.getUint32(ptr + 20, true);
    const nameLen = view.getUint16(ptr + 28, true);
    const extraLen = view.getUint16(ptr + 30, true);
    const commentLen = view.getUint16(ptr + 32, true);
    const localHeaderOffset = view.getUint32(ptr + 42, true);
    const name = decoder.decode(bytes.subarray(ptr + 46, ptr + 46 + nameLen));
    entries.push({ name, method, compSize, localHeaderOffset });
    ptr += 46 + nameLen + extraLen + commentLen;
  }

  const kmlEntries = entries.filter(e => /\.kml$/i.test(e.name));
  if (!kmlEntries.length) throw new Error('KMZ 压缩包中未找到 .kml 轨迹文件');
  const target = kmlEntries.find(e => /(^|\/)doc\.kml$/i.test(e.name)) || kmlEntries[0];

  const lh = target.localHeaderOffset;
  if (lh + 30 > view.byteLength || view.getUint32(lh, true) !== 0x04034b50) {
    throw new Error('KMZ 条目头无效');
  }
  const localNameLen = view.getUint16(lh + 26, true);
  const localExtraLen = view.getUint16(lh + 28, true);
  const dataStart = lh + 30 + localNameLen + localExtraLen;
  const rawSlice = bytes.subarray(dataStart, dataStart + target.compSize);

  let kmlBytes: Uint8Array;
  if (target.method === 0) {
    kmlBytes = rawSlice;
  } else if (target.method === 8) {
    kmlBytes = await inflateRaw(rawSlice);
  } else {
    throw new Error(`暂不支持该 KMZ 压缩方式 (method=${target.method})`);
  }
  return decoder.decode(kmlBytes);
}
