// Export the existing demo geometry with the same stable route ID and metadata.
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const output = process.argv[2];
if (!output) throw new Error('Usage: node tools/export-lanzhou-demo.cjs <output.json>');

const context = vm.createContext({ window: {} });
for (const file of ['core.js', 'data.js']) {
  const source = fs.readFileSync(path.join(__dirname, '..', 'assets', 'js', file), 'utf8');
  vm.runInContext(source, context, { filename: file });
}

const { data, geo } = context.window.WE;
const { points, photos, elevation, ...route } = data.getById('lanzhou-easy');
const credit = 'WalkEarth 模拟轨迹，仅作演示。';
fs.writeFileSync(output, JSON.stringify({
  route: { ...route, credit },
  geometry: { type: 'MultiLineString', coordinates: [points] },
  gpx: geo.buildGPX(points, route.name, credit),
  kml: geo.buildKML(points, route.name, credit)
}));
