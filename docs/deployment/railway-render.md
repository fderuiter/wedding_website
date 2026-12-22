# Deployment Recipe: Railway & Render (Low-Friction PaaS Targets)

**Support Tier**: Tier 2 — Community Supported PaaS Adapters  
**Target Platforms**: Railway.app and Render.com

---

## Overview

Platform-as-a-Service (PaaS) providers like Railway and Render offer low-friction deployment paths with managed PostgreSQL add-ons, automated Git deployments, and built-in SSL. The application deploys cleanly to either platform using native buildpacks or the provided root `Dockerfile`.

### One-Click Blueprint Deploy

Use the root [`render.yaml`](../../render.yaml) or [`railway.toml`](../../railway.toml) blueprint to build the root `Dockerfile`, run offline Prisma migrations automatically, and configure platform health checks:

[![Deploy to Render](https://render.com/images/deploy-to-render-button.svg)](https://render.com/deploy?repo=https://github.com/fderuiter/wedding_website) [![Deploy on Railway](https://railway.com/button.svg)](#railway-setup)

- **Render (`render.yaml`)**: Provisions free-tier managed PostgreSQL (`plan: free`) bound to `DATABASE_URL`, sets `TRUST_PROXY=1`, enables `RUN_MIGRATIONS=true` so `docker-entrypoint.sh` runs offline startup migrations on Render's free tier (Render restricts `preDeployCommand` to paid plans; paid services can opt into `Pre-Deploy Command` instead), configures `healthCheckPath: /api/live`, auto-generates `GUEST_SESSION_SECRET`, `CRON_SECRET`, `GUEST_PASSCODE`, `ADMIN_SETUP_TOKEN`, and `ADMIN_SESSION_SECRET` (`generateValue: true`), and automatically permits the exact assigned `RENDER_EXTERNAL_HOSTNAME` when `ALLOWED_HOSTS` is unset. Open the deployed site and enter `ADMIN_SETUP_TOKEN` in the First-Run Setup Wizard to choose your admin password in the browser.
- **Railway (`railway.toml`)**: Configures `builder = "DOCKERFILE"`, `dockerfilePath = "Dockerfile"`, the offline pre-deploy migration command, and `healthcheckPath = "/api/health"`. Provision a **PostgreSQL** service and explicitly reference `DATABASE_URL=${{Postgres.DATABASE_URL}}` in the web service's **Variables** tab (`postgres.railway.internal` URLs work without manual `sslmode` edits), then set `ADMIN_SETUP_TOKEN` + `ADMIN_SESSION_SECRET` (or a pre-hashed `ADMIN_PASSWORD`), `GUEST_PASSCODE`, and `GUEST_SESSION_SECRET` (`TRUST_PROXY` defaults to `1` and `ALLOWED_HOSTS` auto-permits `RAILWAY_PUBLIC_DOMAIN` when unset).

---

## 1. Database Provisioning & Connection

### Railway Setup
1. In the Railway Dashboard, create a new Project and select **Provision PostgreSQL**.
2. In your web service's **Variables** tab, explicitly bind the PostgreSQL connection string by setting `DATABASE_URL=${{Postgres.DATABASE_URL}}` (adjust `Postgres` if you renamed the database service). Railway resolves that reference to a private-network URL in the format:
   ```env
   DATABASE_URL="postgresql://postgres:password@postgres.railway.internal:5432/railway"
   ```
   Recognized Railway private-network hosts (`*.railway.internal`) default to `prefer` TLS when `sslmode` is omitted, negotiating TLS when supported and falling back cleanly over Railway's private network. Public Railway TCP proxy hosts continue to enforce strict `verify-full` TLS by default.

### Render Setup
1. Create a new **New PostgreSQL** database in the Render Dashboard (or let `render.yaml` provision `wedding-website-db` automatically).
2. Use the **Internal Database URL** (`dpg-*-a`, for services running inside Render) or **External Database URL** (`*.render.com`):
   ```env
   # Internal Database URL (auto-bound by render.yaml; defaults to prefer TLS for Render's self-signed internal transport)
   DATABASE_URL="postgresql://user:password@dpg-xxxx-a/wedding_db"
   ```
   ```env
   # External Database URL (public host; enforces strict verified TLS)
   DATABASE_URL="postgres://user:password@dpg-xxxx-a.render.com/wedding_db?ssl=true"
   ```

---

## 2. Platform Secrets & Service Configuration

For the complete environment variable matrix, defaults, and persisted `prisma/schema.prisma` entity rules, refer to the [Application Runtime Contract](../runtime-contract.md). Configure the following platform-specific settings in Railway (**Variables** tab) or Render (**Environment** tab):

*   **Core Production Credentials**: Set `NODE_ENV=production`, `DATABASE_URL` (explicitly bound via `DATABASE_URL=${{Postgres.DATABASE_URL}}` on Railway or copied from Render's Internal Database URL; mapped to `datasource.url` in `prisma.config.ts`), either `ADMIN_PASSWORD` (`scrypt:[saltBase64]:[keyBase64]`) or the browser-bootstrap pair `ADMIN_SETUP_TOKEN` (16+ characters, rejected once initial setup finishes) + `ADMIN_SESSION_SECRET` (32+ characters for stateless Edge cookie signing), `GUEST_PASSCODE`, and `GUEST_SESSION_SECRET` (32+ characters, distinct from `GUEST_PASSCODE`). When unset on Railway or Render, `TRUST_PROXY` defaults to `1` (set `TRUST_PROXY=2` behind an external CDN/proxy) and `ALLOWED_HOSTS` automatically permits only the exact injected `RAILWAY_PUBLIC_DOMAIN` or `RENDER_EXTERNAL_HOSTNAME` (configure explicit `ALLOWED_HOSTS` when adding custom domains; read-only `GET` and `HEAD` probes to `/api/live`, `/api/health`, and `/api/ready` enforce syntactic `Host` validation only, so internal probe hosts like `healthcheck.railway.app` do not need to be listed). If `DATABASE_URL` uses an external PgBouncer pooler, store a direct connection URL in `POSTGRES_URL_NON_POOLING` (`prisma.config.ts`) for release migration overrides.
*   **Storage & Optional Integrations**:
    *   **Railway**: Containers have ephemeral disks, so configure `S3_BUCKET`, `S3_REGION`, `S3_ACCESS_KEY_ID`, and `S3_SECRET_ACCESS_KEY` (plus `S3_ENDPOINT` / `S3_PUBLIC_URL` as needed; see Section 4) for durable uploads.
    *   **Render**: Either configure `S3_*` object storage or mount a Render Persistent Disk at `/app/public/uploads`.
    *   **Payments & Cron**: Optionally set `STRIPE_SECRET_KEY` + `NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY` (+ `STRIPE_WEBHOOK_SECRET`) for card checkout and `CRON_SECRET` for scheduled broadcast jobs.

| Variable | Required | Platform Binding Notes |
|---|---|---|
| `HOSTNAME` | Nixpacks only | Network interface bound by standalone `server.js`. Set `HOSTNAME=0.0.0.0` when deploying via Railway Nixpacks (preconfigured via `ENV HOSTNAME="0.0.0.0"` in `Dockerfile`). |
| `PORT` | Managed | Automatically injected by Railway and Render ingress (`ENV PORT=3000` default in `Dockerfile`). |

---

## 3. Migration Mechanism

Database migrations run automatically using the bundled offline Prisma CLI (`./node_modules/.bin/prisma`, with no `npx` or npm registry traffic):

### Railway Migration Command
Railway executes the pre-deploy migration step configured in `railway.toml` (**Settings > Deploy > Custom Build / Pre-deploy Command**) before routing traffic to the new deployment:
```bash
DATABASE_URL="${POSTGRES_URL_NON_POOLING:-$DATABASE_URL}" env -u POSTGRES_URL_NON_POOLING ./node_modules/.bin/prisma migrate deploy
```

### Render Migration Mechanism (Free Tier Startup vs. Paid Pre-Deploy Command)
- **Free Tier (`render.yaml` default)**: Render restricts `Pre-Deploy Command` to paid services, so the root `render.yaml` blueprint omits `preDeployCommand` and sets `RUN_MIGRATIONS="true"`. On container startup, `docker-entrypoint.sh` verifies the PostgreSQL TLS handshake and runs `DATABASE_URL="${POSTGRES_URL_NON_POOLING:-$DATABASE_URL}" env -u POSTGRES_URL_NON_POOLING ./node_modules/.bin/prisma migrate deploy` before launching the Next.js server.
- **Paid Tier Opt-In (`Pre-Deploy Command`)**: When running on a paid Render web service, you may decouple migrations from container startup by setting `RUN_MIGRATIONS="false"` and configuring **Web Service Settings > Build & Deploy > Pre-Deploy Command** (or `preDeployCommand` in `render.yaml`) to:
```bash
DATABASE_URL="${POSTGRES_URL_NON_POOLING:-$DATABASE_URL}" env -u POSTGRES_URL_NON_POOLING ./node_modules/.bin/prisma migrate deploy
```

*Note: The official `Dockerfile` packages the isolated offline Prisma CLI at `/usr/local/bin/prisma` symlinked at `./node_modules/.bin/prisma` (which also works on native Node.js/Nixpacks buildpacks without `npx` or npm registry traffic). `prisma.config.ts` binds `datasource.url` to `DATABASE_URL` and `datasource.shadowDatabaseUrl` to `POSTGRES_URL_NON_POOLING`. Supplying `DATABASE_URL="${POSTGRES_URL_NON_POOLING:-$DATABASE_URL}" env -u POSTGRES_URL_NON_POOLING` routes `prisma migrate deploy` directly to the unpooled PostgreSQL endpoint when `POSTGRES_URL_NON_POOLING` is set (falling back to `DATABASE_URL` when unset) and unsets `POSTGRES_URL_NON_POOLING` for the migration subprocess so Prisma acquires migration advisory locks without triggering `P3025`.*

---

## 4. Asset Storage

### Option A: Render Persistent Disk (Render Only)
Render allows mounting a persistent disk to preserve uploads without external object storage:
1. In Render Web Service settings, navigate to **Disks**.
2. Click **Add Disk**: Name `wedding-uploads`, Mount Path `/app/public/uploads`, Size `10 GB`.
3. In standalone mode (`server.js`), files written to `/app/public/uploads` are streamed dynamically at `/uploads/*` (`src/app/api/uploads/[...path]/route.ts`, with `X-Content-Type-Options: nosniff`) without restarting the container.

### Option B: S3 / Cloudflare R2 / Google Cloud Storage (Recommended for Railway & Render)
Configure all six S3-compatible environment variables as needed (`S3_BUCKET`, `S3_REGION`, `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY`, `S3_ENDPOINT`, and `S3_PUBLIC_URL`):
*   **Cloudflare R2**: Set `S3_BUCKET`, `S3_REGION=auto`, `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY`, `S3_ENDPOINT=https://<ACCOUNT_ID>.r2.cloudflarestorage.com`, and `S3_PUBLIC_URL=https://assets.wedding.mydomain.com` (an R2 Custom Domain or public `https://pub-<id>.r2.dev` URL; private `*.r2.cloudflarestorage.com` endpoints require `S3_PUBLIC_URL`).
*   **Google Cloud Storage (S3 Interoperability)**: Enable Cloud Storage HMAC keys and set `S3_BUCKET`, `S3_REGION=us-central1` (matching your bucket region), `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY`, `S3_ENDPOINT=https://storage.googleapis.com`, and optional `S3_PUBLIC_URL`.
*   **AWS S3**: Set `S3_BUCKET`, `S3_REGION`, `S3_ACCESS_KEY_ID`, and `S3_SECRET_ACCESS_KEY` (with `S3_ENDPOINT` omitted and `S3_PUBLIC_URL` optional for CloudFront).

---

## 5. Custom Domain & TLS

Both Railway and Render provide automatic TLS certificates via Let's Encrypt.

### Railway Domain Setup
1. Navigate to **Settings > Networking > Custom Domains**.
2. Enter your custom domain (e.g., `wedding.mydomain.com`).
3. Point your DNS provider's `CNAME` record to the target assigned by Railway (e.g., `xxxx.up.railway.app`).

### Render Domain Setup
1. Navigate to **Web Service Settings > Custom Domains**.
2. Click **Add Custom Domain** and enter `wedding.mydomain.com`.
3. Configure your DNS provider with the specified `CNAME` or `A` record. SSL is provisioned automatically within minutes.

---

## 6. Build & Deploy Commands

### Railway Deployment (Docker or Nixpacks)
*   **Option A — Docker (Recommended)**: Select **Docker** as the build provider to use the root `Dockerfile`, which installs build-time `devDependencies`, runs `postbuild`, sets `ENV HOSTNAME="0.0.0.0"`, and executes `docker-entrypoint.sh` automatically.
*   **Option B — Nixpacks**: Because `NODE_ENV=production` omits `devDependencies` (`prisma`, `typescript`, `@tailwindcss/postcss`, and `@types/*` in `package.json`) needed by `npm run build` (`prisma generate && next build`), and `npm start` launches `node .next/standalone/server.js`:
    *   **Variables**: Set `HOSTNAME=0.0.0.0` so standalone `server.js` binds to `0.0.0.0` for Railway ingress and healthcheck traffic.
    *   **Build Command**: `npm ci --include=dev && npm run build && npm run postbuild` (installs required build-time `devDependencies` and copies `.next/static` and `public` into `.next/standalone/`).
    *   **Start Command**: `npm start`

### Render Deployment
*   **Environment**: Docker (uses root `Dockerfile`).
*   **Build Command**: Handled by `Dockerfile`.
*   **Start Command**: Handled by `Dockerfile`.

---

## 7. Health Checks

Both platforms support HTTP health check probes for zero-downtime deployment rollouts alongside the container's built-in `/api/live` liveness `HEALTHCHECK`:

*   **Deployment Readiness Path (`/api/health`)**: Verifies PostgreSQL connectivity (`SELECT 1`) and returns HTTP 200 `{ "success": true, "data": { "status": "ok", "database": "connected", ... } }` before routing live user traffic to a newly deployed revision (or use `/api/ready` for unwrapped readiness responses with masked production error messages).
*   **Process Liveness Path (`/api/live`)**: Returns HTTP 200 `{ "status": "alive", "timestamp": "..." }` without querying PostgreSQL. Used by the `Dockerfile` `HEALTHCHECK` and recommended for continuous runtime liveness monitors so brief database blips do not trigger container restart loops.
*   **Railway Configuration**: In **Settings > Healthcheck Path** (deploy-time readiness gate), enter `/api/health`. Railway's internal probe sends `Host: healthcheck.railway.app`, which passes syntactic `Host` validation automatically without adding `healthcheck.railway.app` to `ALLOWED_HOSTS`.
*   **Render Configuration**: In **Web Service Settings > Health Check Path**, enter `/api/live` to prevent runtime restart loops during transient database maintenance (or `/api/health` if gating database connectivity exclusively at deploy time). Render's internal probe requests likewise succeed on `GET` and `HEAD` without extra `ALLOWED_HOSTS` entries.

---

## 8. Rollback Strategy

### Railway Rollback
1. Open the Railway project and navigate to the **Deployments** tab.
2. Select any previous successful deployment commit.
3. Click **Redeploy** to instantly roll back live traffic to that build version.

### Render Rollback
1. In the Render Dashboard, go to **Events** or **Deploys**.
2. Locate the last known good deployment.
3. Click **Rollback** to switch traffic back to the chosen release.

---

## 9. Webhooks & Scheduled Background Jobs

### Stripe `payment_intent.succeeded` Webhook
1. Configure `STRIPE_SECRET_KEY`, `NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY`, and `STRIPE_WEBHOOK_SECRET` (`whsec_...`) in Railway **Variables** or Render **Environment**.
2. In **Stripe Dashboard > Developers > Webhooks**, register `https://wedding.mydomain.com/api/registry/webhook/stripe` (ensuring the host is included in `ALLOWED_HOSTS`) and subscribe to **`payment_intent.succeeded`**.
3. `src/proxy.ts` exempts `/api/registry/webhook/stripe` from session cookies while checking `ALLOWED_HOSTS`, and the webhook route verifies `stripe-signature` against `STRIPE_WEBHOOK_SECRET`.

### Scheduled Broadcast Cron (`CRON_SECRET`)
1. Set `CRON_SECRET` on the web service in Railway or Render.
2. Trigger `/api/cron/broadcasts` with `Authorization: Bearer <CRON_SECRET>`:
   *   **Railway Cron Service**: Add an lightweight Alpine/curl service with a **Cron Schedule** (`*/5 * * * *`) running `curl -fsS -X POST https://wedding.mydomain.com/api/cron/broadcasts -H "Authorization: Bearer $CRON_SECRET"`.
   *   **Render Cron Job**: Create a **New Cron Job** (`*/5 * * * *`) sharing `CRON_SECRET` and running `curl -fsS -X POST https://wedding.mydomain.com/api/cron/broadcasts -H "Authorization: Bearer $CRON_SECRET"`.

---

## 10. Provider-Specific Limitations

1.  **Railway Ephemeral Disks**: Containers on Railway use ephemeral local filesystems. Local uploads will be wiped on restart unless using external S3/R2 storage.
2.  **Render Free Tier Spin-Down**: Render free web services automatically sleep after 15 minutes of inactivity, causing a 30–50 second cold start delay on the next request. Remedy: Upgrade to a paid instance ($7/mo) for 24/7 uptime.
3.  **Build Timeout**: Render free builds have a 15-minute execution cap; ensure `npm ci` and Next.js builds remain efficient.
