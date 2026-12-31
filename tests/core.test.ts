import { describe, expect, it } from 'vitest';
import { geo } from '../src/core';
import { extractKmlFromKmz, isZipBuffer } from '../src/kmz';
import { extractGeoJsonSegments } from '../src/repository';
import type { TrackSegment } from '../src/types';

async function deflateRaw(data: Uint8Array): Promise<Uint8Array> {
  const copy = new Uint8Array(data.byteLength);
  copy.set(data);
  const cs = new CompressionStream('deflate-raw');
  const ab = await new Response(new Blob([copy]).stream().pipeThrough(cs)).arrayBuffer();
  return new Uint8Array(ab);
}

/** Construct a real PKZIP archive (STORE or DEFLATE) in memory for testing. */
async function buildZip(entries: Array<{ name: string; data: Uint8Array; compress?: boolean }>): Promise<ArrayBuffer> {
  const localParts: Uint8Array[] = [];
  const centralParts: Uint8Array[] = [];
  let offset = 0;
  const enc = new TextEncoder();

  for (const entry of entries) {
    const nameBytes = enc.encode(entry.name);
    const payload = entry.compress ? await deflateRaw(entry.data) : entry.data;
    const method = entry.compress ? 8 : 0;

    // Local File Header (30 + nameLen)
    const lfh = new ArrayBuffer(30 + nameBytes.length);
    const lv = new DataView(lfh);
    lv.setUint32(0, 0x04034b50, true);
    lv.setUint16(4, 20, true);
    lv.setUint16(6, 0, true);
    lv.setUint16(8, method, true);
    lv.setUint32(18, payload.length, true);
    lv.setUint32(22, entry.data.length, true);
    lv.setUint16(26, nameBytes.length, true);
    lv.setUint16(28, 0, true);
    new Uint8Array(lfh, 30).set(nameBytes);

    // Central Directory Header (46 + nameLen)
    const cdh = new ArrayBuffer(46 + nameBytes.length);
    const cv = new DataView(cdh);
    cv.setUint32(0, 0x02014b50, true);
    cv.setUint16(4, 20, true);
    cv.setUint16(6, 20, true);
    cv.setUint16(8, 0, true);
    cv.setUint16(10, method, true);
    cv.setUint32(20, payload.length, true);
    cv.setUint32(24, entry.data.length, true);
    cv.setUint16(28, nameBytes.length, true);
    cv.setUint16(30, 0, true);
    cv.setUint16(32, 0, true);
    cv.setUint32(42, offset, true);
    new Uint8Array(cdh, 46).set(nameBytes);

    localParts.push(new Uint8Array(lfh), payload);
    centralParts.push(new Uint8Array(cdh));
    offset += 30 + nameBytes.length + payload.length;
  }

  const cdSize = centralParts.reduce((s, p) => s + p.length, 0);
  const eocd = new ArrayBuffer(22);
  const ev = new DataView(eocd);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(8, entries.length, true);
  ev.setUint16(10, entries.length, true);
  ev.setUint32(12, cdSize, true);
  ev.setUint32(16, offset, true);

  const totalSize = offset + cdSize + 22;
  const out = new Uint8Array(totalSize);
  let cursor = 0;
  for (const part of [...localParts, ...centralParts, new Uint8Array(eocd)]) {
    out.set(part, cursor);
    cursor += part.length;
  }
  return out.buffer;
}

describe('WalkEarth Geo & Multi-Segment Core', () => {
  it('converts WGS-84 <-> GCJ-02 with sub-meter roundtrip accuracy', () => {
    const samples: Array<[number, number]> = [
      [114.198, 22.256], // Hong Kong Tai Tam
      [120.121, 30.246], // Hangzhou West Lake
      [114.172, 27.460], // Wugongshan
      [103.842, 36.061], // Lanzhou
    ];
    for (const [lng, lat] of samples) {
      const [gLng, gLat] = geo.wgs2gcj(lng, lat);
      expect(Math.abs(gLng - lng) + Math.abs(gLat - lat)).toBeGreaterThan(0.001);
      const [wLng, wLat] = geo.gcj2wgs(gLng, gLat);
      expect(Math.abs(wLng - lng)).toBeLessThan(1e-6);
      expect(Math.abs(wLat - lat)).toBeLessThan(1e-6);
    }
  });

  it('preserves multi-segment MultiLineString geometry across GPX build/parse and gain calculation', () => {
    const segs: TrackSegment[] = [
      [[114.10, 22.20, 100], [114.11, 22.20, 115], [114.12, 22.20, 114], [114.13, 22.20, 140]],
      [[114.20, 22.30, 300], [114.21, 22.30, 325]],
    ];
    // Hysteresis gain (3m threshold): seg1 (+15, +25 = +40) + seg2 (+25) = +65 (no false jump from 140 -> 300!)
    expect(geo.gainOf(segs, 3)).toBe(65);
    const gpx = geo.buildGPX(segs, '多段测试轨迹', 'WalkEarth Test');
    expect(gpx.match(/<trkseg>/g)?.length).toBe(2);
    expect(geo.distanceOf(segs)).toBeLessThan(5000); // doesn't add jump between 114.13 and 114.20
  });

  it('extracts MultiLineString and LineString GeoJSON geometries cleanly', () => {
    const multi = extractGeoJsonSegments({
      type: 'MultiLineString',
      coordinates: [
        [[114.1, 22.2, 50], [114.2, 22.3, 80]],
        [[114.3, 22.4, 90], [114.4, 22.5, 110]],
      ],
    });
    expect(multi).toHaveLength(2);
    expect(multi[1][1]).toEqual([114.4, 22.5, 110]);

    const single = extractGeoJsonSegments({
      type: 'LineString',
      coordinates: [[120.1, 30.2], [120.2, 30.3]],
    });
    expect(single).toHaveLength(1);
    expect(single[0]).toHaveLength(2);
  });

  it('unzips real Deflate-compressed KMZ archives directly via DecompressionStream', async () => {
    const sampleKml = `<?xml version="1.0" encoding="UTF-8"?>
<kml xmlns="http://www.opengis.net/kml/2.2">
  <Document><name>测试KMZ压缩山径</name>
    <Placemark><LineString><coordinates>
      114.198,22.256,210 114.201,22.259,248 114.205,22.263,295
    </coordinates></LineString></Placemark>
  </Document>
</kml>`;
    const kmzBuf = await buildZip([
      { name: 'images/marker.txt', data: new TextEncoder().encode('icon'), compress: false },
      { name: 'doc.kml', data: new TextEncoder().encode(sampleKml), compress: true },
    ]);
    expect(isZipBuffer(kmzBuf)).toBe(true);
    const extracted = await extractKmlFromKmz(kmzBuf);
    expect(extracted).toContain('测试KMZ压缩山径');
    expect(extracted).toContain('114.198,22.256,210');
  });
});
