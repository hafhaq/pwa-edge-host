import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import process from 'node:process';

const EXCLUDED_CI_CREDENTIALS = new Set([
  'CLOUDFLARE_API_TOKEN',
  'CLOUDFLARE_ACCOUNT_ID',
  'GITHUB_TOKEN',
  'GH_TOKEN',
]);

const EXCLUDED_FROM_APP_VARS = new Set([
  ...EXCLUDED_CI_CREDENTIALS,
  'WORKER_NAME_PREFIX',
  'APP_CONFIG_JSON',
  'APP_SIGNING_SECRET',
  'APP_SECRETS_JSON',
]);

function parseArgs(argv) {
  const args = { app: '', env: 'staging', dryRun: false };
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (token === '--app') {
      args.app = argv[i + 1] ?? '';
      i += 1;
    } else if (token === '--env') {
      args.env = argv[i + 1] ?? '';
      i += 1;
    } else if (token === '--dry-run') {
      args.dryRun = true;
    } else if (token === '-h' || token === '--help') {
      console.log(
        'Usage: node scripts/deploy-app.mjs --app <slug> --env <staging|production> [--dry-run]',
      );
      process.exit(0);
    }
  }
  return args;
}

function parseJsonObject(raw, label) {
  if (!raw || raw.trim() === '') {
    return {};
  }
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch (err) {
    throw new Error(`Invalid JSON in ${label}: ${err instanceof Error ? err.message : String(err)}`);
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw new Error(`${label} must be a JSON object`);
  }
  return parsed;
}

function normalizeWorkerName(rawName) {
  const normalized = rawName
    .toLowerCase()
    .replace(/[^a-z0-9-]/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-+|-+$/g, '');
  if (!normalized) {
    throw new Error(`Unable to derive a valid Worker name from "${rawName}"`);
  }
  return normalized.slice(0, 63).replace(/-+$/g, '');
}

function isScalar(value) {
  return (
    typeof value === 'string' ||
    typeof value === 'number' ||
    typeof value === 'boolean'
  );
}

function main() {
  const { app, env, dryRun } = parseArgs(process.argv.slice(2));
  if (!app || !/^[a-z][a-z0-9-]{1,30}$/.test(app)) {
    throw new Error(`Invalid or missing --app slug: "${app}"`);
  }
  if (!['staging', 'production'].includes(env)) {
    throw new Error(`Invalid --env "${env}". Expected "staging" or "production".`);
  }

  const rootDir = process.cwd();
  const appDir = path.join(rootDir, 'apps', app);
  const wranglerConfigPath = path.join(appDir, 'wrangler.jsonc');
  if (!fs.existsSync(wranglerConfigPath)) {
    throw new Error(`Missing wrangler.jsonc at ${wranglerConfigPath}`);
  }

  const ghEnvVars = parseJsonObject(process.env.GH_ENV_VARS, 'GH_ENV_VARS');
  const prefixRaw =
    (typeof ghEnvVars.WORKER_NAME_PREFIX === 'string' && ghEnvVars.WORKER_NAME_PREFIX) ||
    process.env.WORKER_NAME_PREFIX ||
    '';
  const workerName = normalizeWorkerName(
    `${prefixRaw}${app}${env === 'production' ? '' : `-${env}`}`,
  );

  // Resolve public/non-secret runtime vars from GitHub Environment vars + per-app overrides.
  const mergedVars = {};
  for (const [key, val] of Object.entries(ghEnvVars)) {
    if (EXCLUDED_FROM_APP_VARS.has(key) || !isScalar(val)) {
      continue;
    }
    const strVal = String(val).trim();
    if (strVal !== '') {
      mergedVars[key] = strVal;
    }
  }

  const appConfigRaw =
    typeof ghEnvVars.APP_CONFIG_JSON === 'string'
      ? ghEnvVars.APP_CONFIG_JSON
      : process.env.APP_CONFIG_JSON;
  const appConfigMap = parseJsonObject(appConfigRaw, 'APP_CONFIG_JSON');
  const perAppOverrides = appConfigMap[app];
  if (perAppOverrides !== undefined) {
    if (typeof perAppOverrides !== 'object' || perAppOverrides === null || Array.isArray(perAppOverrides)) {
      throw new Error(`APP_CONFIG_JSON.${app} must be a JSON object`);
    }
    for (const [key, val] of Object.entries(perAppOverrides)) {
      if (!EXCLUDED_FROM_APP_VARS.has(key) && isScalar(val)) {
        mergedVars[key] = String(val);
      }
    }
  }

  if (!mergedVars.APP_ENV) {
    mergedVars.APP_ENV = env;
  }

  // Build-time PUBLIC_* variables passed into Vite build as PUBLIC_* and VITE_*.
  const buildEnv = { ...process.env };
  const buildPublicEnvKeys = [];
  for (const [key, val] of Object.entries(mergedVars)) {
    if (key.startsWith('PUBLIC_')) {
      buildEnv[key] = val;
      buildEnv[`VITE_${key}`] = val;
      buildPublicEnvKeys.push(key);
    }
  }

  // Resolve Worker runtime secrets (strictly excluding deploy/CI credentials).
  const runtimeSecrets = {};
  const secretsJsonMap = parseJsonObject(process.env.APP_SECRETS_JSON, 'APP_SECRETS_JSON');
  for (const [key, val] of Object.entries(secretsJsonMap)) {
    if (
      EXCLUDED_CI_CREDENTIALS.has(key) ||
      key === 'APP_SECRETS_JSON' ||
      key === 'APP_CONFIG_JSON'
    ) {
      continue;
    }
    if (isScalar(val) && String(val).trim() !== '') {
      runtimeSecrets[key] = String(val);
    }
  }
  const perAppSecrets = secretsJsonMap[app];
  if (perAppSecrets && typeof perAppSecrets === 'object' && !Array.isArray(perAppSecrets)) {
    for (const [key, val] of Object.entries(perAppSecrets)) {
      if (
        !EXCLUDED_CI_CREDENTIALS.has(key) &&
        key !== 'APP_SECRETS_JSON' &&
        key !== 'APP_CONFIG_JSON' &&
        isScalar(val) &&
        String(val).trim() !== ''
      ) {
        runtimeSecrets[key] = String(val);
      }
    }
  }

  if (typeof process.env.APP_SIGNING_SECRET === 'string' && process.env.APP_SIGNING_SECRET.trim() !== '') {
    runtimeSecrets.APP_SIGNING_SECRET = process.env.APP_SIGNING_SECRET.trim();
  }

  const varArgs = [];
  for (const [key, val] of Object.entries(mergedVars)) {
    varArgs.push('--var', `${key}:${val}`);
  }

  const secretKeys = Object.keys(runtimeSecrets).sort();
  if (dryRun) {
    console.log(
      JSON.stringify(
        {
          dryRun: true,
          app,
          env,
          workerName,
          buildPublicEnvKeys: buildPublicEnvKeys.sort(),
          runtimeVars: mergedVars,
          runtimeSecretKeys: secretKeys,
          wranglerArgsPreview: [
            'wrangler',
            'deploy',
            '--name',
            workerName,
            ...varArgs,
            ...(secretKeys.length > 0 ? ['--secrets-file', '<ephemeral-0600-json>'] : []),
          ],
        },
        null,
        2,
      ),
    );
    return;
  }

  // 1. Build shared package and target PWA frontend.
  const npmBin = process.platform === 'win32' ? 'npm.cmd' : 'npm';
  const npxBin = process.platform === 'win32' ? 'npx.cmd' : 'npx';

  console.log(`==> Building @pwa-edge-host/${app} for ${env}...`);
  const kitBuild = spawnSync(
    npmBin,
    ['run', 'build', '--workspace=@pwa-edge-host/pwa-kit'],
    { cwd: rootDir, env: buildEnv, stdio: 'inherit' },
  );
  if (kitBuild.status !== 0) {
    process.exit(kitBuild.status ?? 1);
  }

  const appBuild = spawnSync(
    npmBin,
    ['run', 'build', `--workspace=apps/${app}`],
    { cwd: rootDir, env: buildEnv, stdio: 'inherit' },
  );
  if (appBuild.status !== 0) {
    process.exit(appBuild.status ?? 1);
  }

  // 2. Write ephemeral secrets file (if any runtime secrets exist) and deploy with Wrangler.
  let tmpDir = null;
  try {
    const wranglerArgs = ['wrangler', 'deploy', '--name', workerName, ...varArgs];
    if (secretKeys.length > 0) {
      tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pwa-edge-secrets-'));
      const secretsPath = path.join(tmpDir, 'secrets.json');
      fs.writeFileSync(secretsPath, JSON.stringify(runtimeSecrets), { mode: 0o600 });
      wranglerArgs.push('--secrets-file', secretsPath);
      console.log(`==> Deploying Worker "${workerName}" with ${secretKeys.length} secret(s) (${secretKeys.join(', ')})...`);
    } else {
      console.log(`==> Deploying Worker "${workerName}" (no runtime secrets supplied; existing Worker secrets preserved)...`);
    }

    const deployRes = spawnSync(npxBin, wranglerArgs, {
      cwd: appDir,
      env: process.env,
      encoding: 'utf8',
    });

    if (deployRes.stdout) {
      process.stdout.write(deployRes.stdout);
    }
    if (deployRes.stderr) {
      process.stderr.write(deployRes.stderr);
    }
    if (deployRes.status !== 0) {
      process.exit(deployRes.status ?? 1);
    }

    const combinedOutput = `${deployRes.stdout ?? ''}\n${deployRes.stderr ?? ''}`;
    const urlMatch = combinedOutput.match(/https:\/\/[a-z0-9.-]+\.workers\.dev/i);
    const deployedUrl = urlMatch ? urlMatch[0] : '';

    if (process.env.GITHUB_OUTPUT) {
      fs.appendFileSync(
        process.env.GITHUB_OUTPUT,
        `worker_name=${workerName}\nurl=${deployedUrl}\n`,
        'utf8',
      );
    }

    console.log(`==> Deployed ${app} (${env}) -> ${deployedUrl || workerName}`);
  } finally {
    if (tmpDir) {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  }
}

try {
  main();
} catch (err) {
  console.error(`deploy-app error: ${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
}
