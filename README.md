# pwa-edge-host

A **public multi-PWA monorepo** that deploys installable mobile Progressive Web Apps (PWAs) with edge compute to **Cloudflare Workers + Static Assets** — **free forever, no credit card required, no cold sleep**, with **GitHub Environments (`staging` and `production`)** as the single source of truth for configuration and secrets.

Includes the flagship offline-capable mobile reference PWA **`pulse`** under `apps/pulse` and a one-command app generator (`npm run new:app`) to spin up additional isolated mobile apps.

---

## Why Cloudflare Workers + Static Assets?

| Feature | Cloudflare Workers Free Tier | Why It Matters for Mobile PWAs |
| :--- | :--- | :--- |
| **Credit Card Required?** | **No** | Sign up with email only; hard quota stop means **$0 surprise bills forever**. |
| **Static Assets (HTML/JS/CSS/Icons)** | **Unlimited** requests & bandwidth | Your PWA shell, manifest, Service Worker, and assets never burn compute quota. |
| **Edge Compute (API / Auth / Signing)** | **100,000 req/day** (10 ms CPU/req) | Instant execution at 300+ global edge locations — **never sleeps** like Render/Railway free containers. |
| **Free Apps per Account** | **Up to 100 Workers** | Deploy each mobile PWA to its own origin (`<app>.<subdomain>.workers.dev`) for clean iOS/Android install isolation. |
| **Commercial Use** | **Allowed** | Unlike Vercel Hobby (non-commercial only), personal and small commercial apps are permitted. |
| **Included No-Card Storage** | **D1** (5 GB SQLite), **KV** (1 GB), **SQLite DOs** (5 GB) | Add persistence later without entering a payment method. *(Avoid Cloudflare R2 if staying strictly card-free, as R2 activation may prompt for a payment method.)* |

---

## 3-Minute Zero-Credit-Card Setup

### 1. Create a Free Cloudflare Account (No Credit Card)
1. Sign up at [dash.cloudflare.com](https://dash.cloudflare.com/sign-up) (email + password only — skip any payment screens).
2. Open **Workers & Pages → Overview** and copy your **Account ID** (right sidebar).
3. Claim a `*.workers.dev` subdomain if prompted.
4. Go to **My Profile → API Tokens → Create Token** → choose the **Edit Cloudflare Workers** template → create token and copy `CLOUDFLARE_API_TOKEN`.

### 2. Configure GitHub Environments (`gh env`)
Because this repository is **public**, GitHub Free gives you full **GitHub Environments** (environment secrets, environment variables, branch deployment rules, and unlimited free Actions minutes).

Copy `.env.example` to `.env.production` (gitignored), fill in your values, and sync via [`scripts/gh-env-sync.sh`](scripts/gh-env-sync.sh):

```bash
cp .env.example .env.production
# Fill in CLOUDFLARE_API_TOKEN, CLOUDFLARE_ACCOUNT_ID, and APP_SIGNING_SECRET (e.g. openssl rand -hex 32)

./scripts/gh-env-sync.sh production .env.production
```

Optionally create a `staging` environment too:

```bash
cp .env.example .env.staging
./scripts/gh-env-sync.sh staging .env.staging
```

> **Note:** On the very first push to `main` before you add Cloudflare credentials, `.github/workflows/deploy.yml` prints setup instructions in the Job Summary and exits cleanly instead of failing red.

### 3. Deploy
- **Automatic Production Deploy:** Push any commit to `main` (only changed apps deploy; shared package/script changes redeploy all apps).
- **Manual Staging or Targeted Deploy:** Go to **Actions → Deploy PWAs → Run workflow**, choose `staging` or `production`, and specify an app slug or `all`.

---

## How Config & Secrets Work (`gh env`)

[`env.schema.json`](env.schema.json) and [`scripts/deploy-app.mjs`](scripts/deploy-app.mjs) enforce a strict three-tier boundary:

| Tier | Where Stored | Keys | Where It Goes |
| :--- | :--- | :--- | :--- |
| **1. Deploy Credentials** | GitHub Environment **Secrets** | `CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID` | Used only by GitHub Actions runner; **never** uploaded into any Worker or client bundle. |
| **2. Config Variables** | GitHub Environment **Variables** | `APP_ENV`, `WORKER_NAME_PREFIX`, `PUBLIC_ORG_NAME`, `APP_CONFIG_JSON` | `PUBLIC_*` vars are exposed at Vite build time (`VITE_PUBLIC_*`) and passed to Wrangler via `--var`. Other vars go only to the Worker via `--var`. |
| **3. Runtime App Secrets** | GitHub Environment **Secrets** | `APP_SIGNING_SECRET`, `APP_SECRETS_JSON` | Written to an ephemeral `0600` JSON file in the runner and uploaded encrypted via `wrangler deploy --secrets-file`, then immediately deleted. |

### Per-App Overrides in Multi-PWA Monorepo
You can configure shared defaults across all PWAs and override individual apps cleanly:

```env
# GitHub Environment Variable: APP_CONFIG_JSON
APP_CONFIG_JSON={"pulse":{"APP_NAME":"Pulse Field Notes","PUBLIC_ORG_NAME":"Field Ops"}}

# GitHub Environment Secret: APP_SECRETS_JSON
APP_SECRETS_JSON={"pulse":{"APP_SIGNING_SECRET":"..."},"notes-two":{"APP_SIGNING_SECRET":"..."}}
```

### Public Repository Security Guardrails
- `production` environment is restricted to the `main` branch only (add yourself as a **Required Reviewer** in GitHub Settings → Environments → `production` for one-tap approval gates).
- `.github/workflows/ci.yml` runs on pull requests with **no environment and no secrets**.
- `.github/workflows/deploy.yml` **never** runs on `pull_request` or `pull_request_target`, preventing fork PR secret exfiltration.

---

## Adding Another Mobile PWA

Each folder under `apps/<slug>` deploys as its own Cloudflare Worker (`<prefix><slug>` in production, `<prefix><slug>-staging` in staging) with its own `manifest.webmanifest`, Service Worker scope, and home-screen install identity:

```bash
npm run new:app -- field-log "Field Log"
npm install
npm test && npm run build && npm run verify:pwa
```

---

## Local Development & Verification

```bash
# Install dependencies
npm install

# Run Pulse PWA (Vite dev server on :5173 proxying /api/* to Wrangler on :8787)
npm run dev:pulse

# Typecheck, run Worker & pwa-kit unit tests, build, and verify PWA compliance
npm run typecheck
npm test
npm run build
npm run verify:pwa

# Preview exact deployment arguments without touching Cloudflare
node scripts/deploy-app.mjs --app pulse --env staging --dry-run
```

To test `/api/sign` locally, create `apps/pulse/.dev.vars` (gitignored):

```env
APP_SIGNING_SECRET=local-dev-secret-change-me
```

---

## Architecture Highlights

- **SPA + API Routing Safety:** Every app's `wrangler.jsonc` pairs `assets.not_found_handling = "single-page-application"` with `assets.run_worker_first = ["/api/*"]`, ensuring direct browser hits to `/api/*` invoke the Worker instead of returning `index.html`.
- **Automatic SW Cache Rotation:** [`apps/pulse/vite.config.ts`](apps/pulse/vite.config.ts) hashes the built bundle into `dist/sw.js` at build time and [`apps/pulse/public/_headers`](apps/pulse/public/_headers) marks `/sw.js` as `no-cache, no-store, must-revalidate`.
- **Portable Code:** Workers use standard Web Fetch APIs (`Hono`) and Web Crypto (`crypto.subtle` HMAC-SHA256) with zero proprietary lock-in.

## License

MIT
