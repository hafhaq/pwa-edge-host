import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';

const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

function stripJsonComments(input) {
  let out = '';
  let inString = false;
  let escaped = false;
  let inLineComment = false;
  let inBlockComment = false;

  for (let i = 0; i < input.length; i += 1) {
    const ch = input[i];
    const next = input[i + 1];

    if (inLineComment) {
      if (ch === '\n') {
        inLineComment = false;
        out += ch;
      }
      continue;
    }

    if (inBlockComment) {
      if (ch === '*' && next === '/') {
        inBlockComment = false;
        i += 1;
      }
      continue;
    }

    if (inString) {
      out += ch;
      if (escaped) {
        escaped = false;
      } else if (ch === '\\') {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }

    if (ch === '"') {
      inString = true;
      out += ch;
    } else if (ch === '/' && next === '/') {
      inLineComment = true;
      i += 1;
    } else if (ch === '/' && next === '*') {
      inBlockComment = true;
      i += 1;
    } else {
      out += ch;
    }
  }

  return out.replace(/,\s*([}\]])/g, '$1');
}

function assert(condition, message) {
  if (!condition) {
    throw new Error(message);
  }
}

function isRealPng(filePath) {
  let fd;
  try {
    fd = fs.openSync(filePath, 'r');
  } catch (err) {
    if (err && typeof err === 'object' && 'code' in err && err.code === 'ENOENT') {
      return false;
    }
    throw err;
  }
  try {
    const header = Buffer.alloc(8);
    const bytesRead = fs.readSync(fd, header, 0, 8, 0);
    return bytesRead === 8 && header.equals(PNG_MAGIC);
  } finally {
    fs.closeSync(fd);
  }
}

function verifyApp(appDir, slug) {
  const wranglerPath = path.join(appDir, 'wrangler.jsonc');
  assert(fs.existsSync(wranglerPath), `[${slug}] missing wrangler.jsonc`);
  const wrangler = JSON.parse(stripJsonComments(fs.readFileSync(wranglerPath, 'utf8')));

  assert(typeof wrangler.name === 'string' && wrangler.name.length > 0, `[${slug}] wrangler.name missing`);
  assert(wrangler.assets?.not_found_handling === 'single-page-application', `[${slug}] assets.not_found_handling must be "single-page-application"`);
  assert(
    Array.isArray(wrangler.assets?.run_worker_first) &&
      wrangler.assets.run_worker_first.includes('/api/*'),
    `[${slug}] assets.run_worker_first must include "/api/*"`,
  );

  const publicDir = path.join(appDir, 'public');
  const manifestPath = path.join(publicDir, 'manifest.webmanifest');
  assert(fs.existsSync(manifestPath), `[${slug}] missing public/manifest.webmanifest`);
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));

  assert(typeof manifest.name === 'string' && manifest.name.length > 0, `[${slug}] manifest.name missing`);
  assert(typeof manifest.short_name === 'string' && manifest.short_name.length > 0, `[${slug}] manifest.short_name missing`);
  assert(typeof manifest.start_url === 'string' && manifest.start_url.length > 0, `[${slug}] manifest.start_url missing`);
  assert(manifest.display === 'standalone', `[${slug}] manifest.display must be "standalone"`);
  assert(Array.isArray(manifest.icons) && manifest.icons.length >= 3, `[${slug}] manifest.icons must list 192, 512, and maskable icons`);

  const sizesSeen = new Set();
  let hasMaskable = false;

  for (const icon of manifest.icons) {
    assert(typeof icon.src === 'string' && icon.src.startsWith('/'), `[${slug}] invalid icon src: ${icon.src}`);
    const diskIconPath = path.join(publicDir, icon.src.slice(1));
    assert(isRealPng(diskIconPath), `[${slug}] icon is missing or not a valid PNG: ${diskIconPath}`);
    if (typeof icon.sizes === 'string') {
      sizesSeen.add(icon.sizes);
    }
    if (typeof icon.purpose === 'string' && icon.purpose.split(/\s+/).includes('maskable')) {
      hasMaskable = true;
    }
  }

  assert(sizesSeen.has('192x192'), `[${slug}] manifest.icons must include 192x192`);
  assert(sizesSeen.has('512x512'), `[${slug}] manifest.icons must include 512x512`);
  assert(hasMaskable, `[${slug}] manifest.icons must include a maskable icon`);

  const swPath = path.join(publicDir, 'sw.js');
  assert(fs.existsSync(swPath), `[${slug}] missing public/sw.js`);

  const headersPath = path.join(publicDir, '_headers');
  assert(fs.existsSync(headersPath), `[${slug}] missing public/_headers`);
  const headersContent = fs.readFileSync(headersPath, 'utf8');
  assert(
    headersContent.includes('/sw.js') && headersContent.includes('no-cache'),
    `[${slug}] public/_headers must disable caching on /sw.js`,
  );

  const distDir = path.join(appDir, 'dist');
  if (fs.existsSync(distDir)) {
    assert(fs.existsSync(path.join(distDir, 'index.html')), `[${slug}] missing dist/index.html`);
    assert(fs.existsSync(path.join(distDir, 'manifest.webmanifest')), `[${slug}] missing dist/manifest.webmanifest`);
    const distSwPath = path.join(distDir, 'sw.js');
    assert(fs.existsSync(distSwPath), `[${slug}] missing dist/sw.js`);
    const distSw = fs.readFileSync(distSwPath, 'utf8');
    assert(
      !distSw.includes('__SW_CACHE_VERSION__'),
      `[${slug}] dist/sw.js still contains unreplaced __SW_CACHE_VERSION__`,
    );
  }
}

function main() {
  const appsRoot = path.join(process.cwd(), 'apps');
  const entries = fs.readdirSync(appsRoot, { withFileTypes: true }).filter((e) => e.isDirectory());
  assert(entries.length > 0, 'No apps found under apps/');

  for (const entry of entries) {
    verifyApp(path.join(appsRoot, entry.name), entry.name);
    console.log(`✔ Verified PWA manifest, PNG icons, SW, and Wrangler routing for apps/${entry.name}`);
  }
}

try {
  main();
} catch (err) {
  console.error(`verify-pwa failed: ${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
}
