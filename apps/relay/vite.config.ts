import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { defineConfig, type Plugin } from 'vite';

function collectDistDigest(dir: string, rootDir: string, hash: ReturnType<typeof createHash>): void {
  const entries = fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) =>
    a.name.localeCompare(b.name),
  );
  for (const entry of entries) {
    const fullPath = path.join(dir, entry.name);
    const relPath = path.relative(rootDir, fullPath);
    if (entry.isDirectory()) {
      collectDistDigest(fullPath, rootDir, hash);
    } else if (entry.isFile() && relPath !== 'sw.js') {
      hash.update(relPath);
      hash.update(fs.readFileSync(fullPath));
    }
  }
}

function injectSwVersion(): Plugin {
  let outDir = 'dist';
  return {
    name: 'inject-sw-version',
    apply: 'build',
    configResolved(config) {
      outDir = path.resolve(config.root, config.build.outDir);
    },
    closeBundle() {
      const swPath = path.join(outDir, 'sw.js');
      let source: string;
      try {
        source = fs.readFileSync(swPath, 'utf8');
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
          return;
        }
        throw err;
      }
      const hash = createHash('sha256');
      collectDistDigest(outDir, outDir, hash);
      const version = hash.digest('hex').slice(0, 12);
      const updated = source.replaceAll('__SW_CACHE_VERSION__', version);
      fs.writeFileSync(swPath, updated, 'utf8');
    },
  };
}

export default defineConfig({
  plugins: [injectSwVersion()],
  define: {
    __PUBLIC_ORG_NAME__: JSON.stringify(
      process.env.PUBLIC_ORG_NAME ?? process.env.VITE_PUBLIC_ORG_NAME ?? '',
    ),
  },
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    sourcemap: false,
  },
  server: {
    port: 5173,
    proxy: {
      '/api': {
        target: 'http://127.0.0.1:8787',
        changeOrigin: true,
        ws: true,
      },
    },
  },
});
