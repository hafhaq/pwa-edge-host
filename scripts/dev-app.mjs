import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

const appSlug = process.argv[2];
if (!appSlug) {
  console.error('Usage: node scripts/dev-app.mjs <app-slug>');
  process.exit(1);
}

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const appDir = path.join(repoRoot, 'apps', appSlug);
if (!fs.existsSync(appDir)) {
  console.error(`App directory not found: ${appDir}`);
  process.exit(1);
}

const npmBin = process.platform === 'win32' ? 'npm.cmd' : 'npm';

const worker = spawn(npmBin, ['run', 'dev:worker'], {
  cwd: appDir,
  stdio: 'inherit',
});

const client = spawn(npmBin, ['run', 'dev:client'], {
  cwd: appDir,
  stdio: 'inherit',
});

let shuttingDown = false;
function shutdown(code = 0) {
  if (shuttingDown) {
    return;
  }
  shuttingDown = true;
  worker.kill('SIGTERM');
  client.kill('SIGTERM');
  process.exit(code);
}

process.on('SIGINT', () => shutdown(0));
process.on('SIGTERM', () => shutdown(0));

worker.on('exit', (code) => {
  if (!shuttingDown) {
    shutdown(code ?? 1);
  }
});

client.on('exit', (code) => {
  if (!shuttingDown) {
    shutdown(code ?? 1);
  }
});
