import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';

const RESERVED_NAMES = new Set(['all', 'template', 'shared', 'pwa-kit']);

function toDisplayName(slug) {
  return slug
    .split('-')
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(' ');
}

function copyTemplate(srcDir, dstDir) {
  fs.mkdirSync(dstDir, { recursive: true });
  for (const entry of fs.readdirSync(srcDir, { withFileTypes: true })) {
    if (['dist', 'node_modules', '.wrangler', '.dev.vars'].includes(entry.name)) {
      continue;
    }
    const srcPath = path.join(srcDir, entry.name);
    const dstPath = path.join(dstDir, entry.name);
    if (entry.isDirectory()) {
      copyTemplate(srcPath, dstPath);
    } else {
      fs.copyFileSync(srcPath, dstPath);
    }
  }
}

function replaceInFile(filePath, replacements) {
  let content = fs.readFileSync(filePath, 'utf8');
  for (const [search, replacement] of replacements) {
    content = content.replaceAll(search, replacement);
  }
  fs.writeFileSync(filePath, content, 'utf8');
}

function main() {
  const args = process.argv.slice(2);
  const slug = args[0];
  if (!slug || !/^[a-z][a-z0-9-]{1,30}$/.test(slug) || RESERVED_NAMES.has(slug)) {
    console.error('Usage: npm run new:app -- <slug> ["Display Name"]');
    console.error('Slug must match /^[a-z][a-z0-9-]{1,30}$/ and not be reserved.');
    process.exit(1);
  }

  const displayName = args[1]?.trim() || toDisplayName(slug);
  const rootDir = process.cwd();
  const templateDir = path.join(rootDir, 'apps', 'pulse');
  const targetDir = path.join(rootDir, 'apps', slug);

  if (!fs.existsSync(templateDir)) {
    throw new Error(`Template app not found at ${templateDir}`);
  }
  if (fs.existsSync(targetDir)) {
    throw new Error(`Target app already exists at ${targetDir}`);
  }

  copyTemplate(templateDir, targetDir);

  replaceInFile(path.join(targetDir, 'package.json'), [
    ['@pwa-edge-host/pulse', `@pwa-edge-host/${slug}`],
    ['dev-app.mjs pulse', `dev-app.mjs ${slug}`],
  ]);

  replaceInFile(path.join(targetDir, 'wrangler.jsonc'), [
    ['"name": "pulse"', `"name": "${slug}"`],
    ['"APP_NAME": "Pulse"', `"APP_NAME": "${displayName}"`],
  ]);

  replaceInFile(path.join(targetDir, 'public', 'manifest.webmanifest'), [
    ['"name": "Pulse"', `"name": "${displayName}"`],
    ['"short_name": "Pulse"', `"short_name": "${displayName}"`],
  ]);

  replaceInFile(path.join(targetDir, 'public', 'sw.js'), [
    ["'pulse-__SW_CACHE_VERSION__'", `'${slug}-__SW_CACHE_VERSION__'`],
  ]);

  replaceInFile(path.join(targetDir, 'index.html'), [
    ['<title>Pulse — Offline Mobile Field Notes</title>', `<title>${displayName} — Offline Mobile PWA</title>`],
    ['<h1>Pulse</h1>', `<h1>${displayName}</h1>`],
    ['content="Pulse"', `content="${displayName}"`],
    ['alt="Pulse app icon"', `alt="${displayName} app icon"`],
    ['Add Pulse directly', `Add ${displayName} directly`],
    ['Open <strong>Pulse</strong>', `Open <strong>${displayName}</strong>`],
  ]);

  replaceInFile(path.join(targetDir, 'src', 'storage.ts'), [
    ["'pulse.notes.v1'", `'${slug}.notes.v1'`],
  ]);

  replaceInFile(path.join(targetDir, 'worker', 'index.ts'), [
    ["app: 'pulse'", `app: '${slug}'`],
    ["getPublicConfig(c.env, 'pulse')", `getPublicConfig(c.env, '${slug}')`],
  ]);

  replaceInFile(path.join(targetDir, 'worker', 'index.test.ts'), [
    ['Pulse Worker API', `${displayName} Worker API`],
    ["app: 'pulse'", `app: '${slug}'`],
    ["APP_NAME: 'Pulse'", `APP_NAME: '${displayName}'`],
    ["name: 'Pulse'", `name: '${displayName}'`],
  ]);

  console.log(`Created new mobile PWA at apps/${slug} (${displayName}).`);
  console.log('Next steps:');
  console.log('  1. npm install');
  console.log('  2. npm test && npm run build && npm run verify:pwa');
  console.log(`  3. Customize icons in apps/${slug}/public/icons/`);
}

try {
  main();
} catch (err) {
  console.error(`new-app error: ${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
}
