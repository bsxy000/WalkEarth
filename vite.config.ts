import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig, type Plugin } from 'vite';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const ASSETS_DIR = path.join(ROOT, 'assets');
const DIST_DIR = path.join(ROOT, 'dist');

function copyRecursive(src: string, dest: string) {
  if (!fs.existsSync(src)) return;
  const stat = fs.statSync(src);
  if (stat.isDirectory()) {
    fs.mkdirSync(dest, { recursive: true });
    for (const entry of fs.readdirSync(src)) {
      copyRecursive(path.join(src, entry), path.join(dest, entry));
    }
  } else {
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.copyFileSync(src, dest);
  }
}

function walkEarthAssetsPlugin(): Plugin {
  const staticEntries = ['scenery', 'tracks', 'walkearth-logo.png'];
  return {
    name: 'walkearth-static-assets',
    transformIndexHtml: {
      order: 'post',
      handler(html, ctx) {
        if (!ctx.bundle) return html;
        // Production build strips WorkBuddy local proxy block and guarantees keyless Tencent Map SDK
        const stripped = html.replace(
          /\s*<script type="text\/javascript">\s*window\._TMapSecurityConfig[\s\S]*?<\/script>/,
          ''
        );
        if (/map\.qq\.com\/api\/gljs\?[^"']*key=/i.test(stripped)) {
          throw new Error('Refusing to emit dist/index.html containing a Tencent Map key parameter');
        }
        return stripped;
      },
    },
    configureServer(server) {
      server.middlewares.use('/assets', (req, res, next) => {
        const clean = (req.url || '').split('?')[0].replace(/^\/+/, '');
        if (clean === 'data/osm-catalog.json') {
          const osmPath = path.join(ASSETS_DIR, 'tracks', 'osm', 'catalog.json');
          if (fs.existsSync(osmPath)) {
            res.setHeader('Content-Type', 'application/json; charset=utf-8');
            fs.createReadStream(osmPath).pipe(res);
            return;
          }
        }
        if (clean === 'data/afcd-catalog.json') {
          const afcdPath = path.join(ASSETS_DIR, 'js', 'afcd-catalog.js');
          if (fs.existsSync(afcdPath)) {
            const raw = fs.readFileSync(afcdPath, 'utf-8');
            const marker = 'WE.data.addAfcdTrails(';
            const start = raw.indexOf(marker);
            const end = raw.lastIndexOf(');');
            if (start >= 0 && end > start) {
              res.setHeader('Content-Type', 'application/json; charset=utf-8');
              res.end(raw.slice(start + marker.length, end).trim());
              return;
            }
          }
        }
        const filePath = path.join(ASSETS_DIR, clean);
        if (!filePath.startsWith(ASSETS_DIR) || !fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
          return next();
        }
        const ext = path.extname(filePath).toLowerCase();
        const mime: Record<string, string> = {
          '.json': 'application/json; charset=utf-8',
          '.webp': 'image/webp',
          '.png': 'image/png',
          '.jpg': 'image/jpeg',
          '.jpeg': 'image/jpeg',
          '.gpx': 'application/gpx+xml; charset=utf-8',
          '.kml': 'application/vnd.google-earth.kml+xml; charset=utf-8',
          '.geojson': 'application/geo+json; charset=utf-8',
          '.js': 'application/javascript; charset=utf-8',
        };
        res.setHeader('Content-Type', mime[ext] || 'application/octet-stream');
        fs.createReadStream(filePath).pipe(res);
      });
    },
    closeBundle() {
      const distAssets = path.join(DIST_DIR, 'assets');
      for (const item of staticEntries) {
        copyRecursive(path.join(ASSETS_DIR, item), path.join(distAssets, item));
      }
      // Keep static fallback catalogs accessible at dist/assets/data/
      const dataDest = path.join(distAssets, 'data');
      fs.mkdirSync(dataDest, { recursive: true });
      const afcdPath = path.join(ASSETS_DIR, 'js', 'afcd-catalog.js');
      if (fs.existsSync(afcdPath)) {
        const raw = fs.readFileSync(afcdPath, 'utf-8');
        const marker = 'WE.data.addAfcdTrails(';
        const start = raw.indexOf(marker);
        const end = raw.lastIndexOf(');');
        if (start >= 0 && end > start) {
          fs.writeFileSync(path.join(dataDest, 'afcd-catalog.json'), raw.slice(start + marker.length, end).trim() + '\n');
        }
      }
      const osmPath = path.join(ASSETS_DIR, 'tracks', 'osm', 'catalog.json');
      if (fs.existsSync(osmPath)) {
        fs.copyFileSync(osmPath, path.join(dataDest, 'osm-catalog.json'));
      }
    },
  };
}

export default defineConfig({
  base: './',
  publicDir: false,
  plugins: [walkEarthAssetsPlugin()],
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    sourcemap: false,
    target: 'es2022',
  },
  server: {
    host: '127.0.0.1',
    port: 5173,
    proxy: {
      '/api': 'http://127.0.0.1:8011',
      '/route-files': 'http://127.0.0.1:8011',
    },
  },
});
