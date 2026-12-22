<div align="center">

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="./docs/assets/hero-banner-dark.svg">
  <source media="(prefers-color-scheme: light)" srcset="./docs/assets/hero-banner-light.svg">
  <img alt="Wedding Website and Custom Registry banner" src="./docs/assets/hero-banner-light.svg" width="100%">
</picture>

# Wedding Website & Custom Registry

Open-source, self-hostable wedding platform with multi-event RSVPs, seating charts, photo moderation, and a custom registry.

[![CI](https://github.com/fderuiter/wedding_website/actions/workflows/ci.yml/badge.svg)](https://github.com/fderuiter/wedding_website/actions/workflows/ci.yml)
[![GitHub Stars](https://img.shields.io/github/stars/fderuiter/wedding_website?style=flat&color=B45309)](https://github.com/fderuiter/wedding_website)
[![Latest Release](https://img.shields.io/github/v/release/fderuiter/wedding_website?style=flat&color=2563EB)](https://github.com/fderuiter/wedding_website/releases)
[![WCAG 2.2 AA](https://img.shields.io/badge/Accessibility-WCAG%202.2%20AA-15803D.svg)](./.github/TESTING.md)
[![License: AGPL-3.0-or-later](https://img.shields.io/badge/License-AGPL--3.0--or--later-B91C1C.svg)](./LICENSE)
[![Node.js 22 LTS](https://img.shields.io/badge/Node.js-22%20LTS-339933.svg)](./.nvmrc)
[![Live Demo](https://img.shields.io/badge/Live%20Demo-Interactive%20Showcase-B45309.svg)](https://fderuiter.github.io/wedding_website/demo/)

[Live Demo](https://fderuiter.github.io/wedding_website/demo/) | [Docs Portal](https://fderuiter.github.io/wedding_website/) | [API Explorer](https://fderuiter.github.io/wedding_website/api/) | [Storybook](https://fderuiter.github.io/wedding_website/storybook/) | [Quick Start](#setup--installation) | [Architecture](#architecture) | [Contributing](./CONTRIBUTING.md) | [Discussions](https://github.com/fderuiter/wedding_website/discussions)

</div>

<br>

<div align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="./docs/assets/preview-home-dark.png">
    <source media="(prefers-color-scheme: light)" srcset="./docs/assets/preview-home-light.png">
    <img alt="Wedding Website homepage preview showing live wedding countdown, schedule actions, and 3D keepsake card" src="./docs/assets/preview-home-light.png" width="100%">
  </picture>
  <p><em>Theme-aware guest homepage rendered in light and dark modes from seeded showcase data.</em></p>
</div>

> **Why self-host?** Keep 100% of cash gifts, own every guest record in PostgreSQL, and ship an accessible celebration portal without commercial platform restrictions.

| Capability | Self-Hosted Wedding Website | Commercial Wedding Platforms |
| --- | --- | --- |
| **Registry & Cash Fund Fees** | 0% platform fee with peer-to-peer handles or optional direct Stripe checkout | 2.5% to 5%+ cash fund fees, vendor markups, and paid feature tiers |
| **Data Ownership & Backups** | Full PostgreSQL ownership with streaming `v2.0` 18-model JSON/ZIP backups | Vendor-hosted silos with limited CSV exports and post-event retention limits |
| **Accessibility Audits** | Automated WCAG 2.2 AA gates across unit, E2E, static showcase, and Storybook suites | Unverified hosted templates with no automated accessibility checks |
| **3D & Theme Customization** | Interactive React Three Fiber and Rapier 3D scenes plus 5 customizable theme presets | Static page templates with locked layouts and branding badges |
| **Database-Free Evaluation** | Static HTML showcase via `npm run build:export` with zero database or account setup | Account registration required before previewing admin or guest workflows |

## Table of Contents

1. [Features](#features)
2. [Setup & Installation](#setup--installation)
   - [One-Click Cloud Deploy](#one-click-cloud-deploy)
   - [Browser IDE (GitHub Codespaces)](#browser-ide-github-codespaces)
   - [Instant Database-Free Showcase](#instant-database-free-showcase)
   - [Full Local Stack (Docker & PostgreSQL)](#full-local-stack-docker--postgresql)
3. [Architecture](#architecture)
4. [Project Structure](#project-structure)
5. [Roadmap](#roadmap)
6. [Contributing & Security](#contributing--security)
7. [License](#license)

## Features

Host your own celebration portal and gift registry in PostgreSQL without third-party platform fees or vendor lock-in.

<table>
  <tr>
    <td width="50%" valign="top">
      <strong>Invitation Codes &amp; Multi-Event RSVPs</strong><br>
      Household <strong>invitation codes</strong> (<code>InvitationCode</code>) with paginated 1,000-household catalog fetches, CSV imports, public <code>/guest/collect</code> postal address intake, private <strong>sub-events</strong> (<code>SubEvent</code>, <code>SubEventAccess</code>), Avery 5160/5163 QR label sheets, and per-event <strong>event responses</strong> (<code>SubEventRsvp</code>) with meal choices, dietary notes, plus-one rules, and venue-timezone deadlines.
    </td>
    <td width="50%" valign="top">
      <strong>Custom Gift Registry &amp; Group Gifting</strong><br>
      Physical gifts and cash or experience funds (<code>RegistryItem</code>, <code>Contributor</code>), single and batch product URL scraping, CSV imports, partial group gifting with live progress bars, peer-to-peer payment handles, optional Stripe card checkout with webhook verification, thank-you email dispatch, and printable mailing labels.
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <strong>Interactive Seating Charts</strong><br>
      Drag-and-drop <strong>seating charts</strong> (<code>SeatingTable</code>) with inline household and plus-one assignment, venue landmarks, table capacity tracking, cohort grouping, printable floorplans, caterer exports, and guest table lookup.
    </td>
    <td width="50%" valign="top">
      <strong>Guest Photo Uploads &amp; Moderation</strong><br>
      Mobile-friendly photo gallery uploads (<code>Media</code>) with worker-offloaded <code>HEIC</code>/<code>HEIF</code> transcoding, local disk or S3/R2 object storage, QR upload passes, and administrative <strong>moderation</strong> queues.
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <strong>Scheduled Broadcasts &amp; Messaging</strong><br>
      Cohort-filtered announcements, digital invitation cards, and scheduled email or SMS <strong>broadcasts</strong> (<code>BroadcastMessage</code>, <code>BroadcastRecipient</code>) across native SMTP, Resend, SendGrid, and Twilio adapters triggered via <code>/api/cron/broadcasts</code>.
    </td>
    <td width="50%" valign="top">
      <strong>3D Scenes &amp; Theme Presets</strong><br>
      Interactive React Three Fiber and Rapier 3D keepsake scenes at <code>/heart</code> with themed 2D fallbacks, 5 visual theme presets (<code>classic</code>, <code>modern</code>, <code>romantic</code>, <code>minimal</code>, <code>editorial</code>), light and dark modes, and 9 runtime feature toggles.
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <strong>Automated WCAG 2.2 AA Audits</strong><br>
      Continuous <code>jest-axe</code> and Playwright WCAG 2.2 AA verification across component unit suites, live E2E routes, 62+ static showcase scans, and all Storybook stories in light and dark themes (<a href="./.github/TESTING.md">.github/TESTING.md</a>).
    </td>
    <td width="50%" valign="top">
      <strong>Full-Site Backups &amp; Guest Utilities</strong><br>
      Streaming <code>v2.0</code> <strong>18-model full-site backups</strong> (JSON/ZIP export and restore across all 18 domain Prisma entities) from 14 admin workspaces at <code>/admin/dashboard</code>, plus calendar exports, live weather forecasts, wedding party profiles, and local travel guides.
    </td>
  </tr>
</table>

<br>

<table>
  <tr>
    <td width="50%" align="center">
      <picture>
        <source media="(prefers-color-scheme: dark)" srcset="./docs/assets/preview-registry-dark.png">
        <source media="(prefers-color-scheme: light)" srcset="./docs/assets/preview-registry-light.png">
        <img alt="Custom Wedding Registry showing gift cards, cash funds, and group-gifting progress bars" src="./docs/assets/preview-registry-light.png" width="100%">
      </picture>
      <sub><strong>Custom Gift Registry</strong> (<code>/registry</code>)</sub>
    </td>
    <td width="50%" align="center">
      <picture>
        <source media="(prefers-color-scheme: dark)" srcset="./docs/assets/preview-admin-dark.png">
        <source media="(prefers-color-scheme: light)" srcset="./docs/assets/preview-admin-light.png">
        <img alt="Admin Control Panel overview showing live RSVP metrics and setup checklist" src="./docs/assets/preview-admin-light.png" width="100%">
      </picture>
      <sub><strong>Admin Control Panel</strong> (<code>/admin/dashboard</code>)</sub>
    </td>
  </tr>
  <tr>
    <td width="50%" align="center">
      <picture>
        <source media="(prefers-color-scheme: dark)" srcset="./docs/assets/preview-seating-dark.png">
        <source media="(prefers-color-scheme: light)" srcset="./docs/assets/preview-seating-light.png">
        <img alt="Interactive Seating Chart and reception floorplan with table layout and guest assignment controls" src="./docs/assets/preview-seating-light.png" width="100%">
      </picture>
      <sub><strong>Interactive Seating Chart</strong> (<code>/admin/dashboard/seating-chart</code>)</sub>
    </td>
    <td width="50%" align="center">
      <picture>
        <source media="(prefers-color-scheme: dark)" srcset="./docs/assets/preview-3d-scene-dark.png">
        <source media="(prefers-color-scheme: light)" srcset="./docs/assets/preview-3d-scene-light.png">
        <img alt="Interactive React Three Fiber 3D heart keepsake scene with lighting controls and keyboard hints" src="./docs/assets/preview-3d-scene-light.png" width="100%">
      </picture>
      <sub><strong>Interactive 3D Keepsake Scene</strong> (<code>/heart</code>)</sub>
    </td>
  </tr>
  <tr>
    <td colspan="2" align="center">
      <picture>
        <source media="(prefers-color-scheme: dark)" srcset="./docs/assets/preview-rsvp-dark.png">
        <source media="(prefers-color-scheme: light)" srcset="./docs/assets/preview-rsvp-light.png">
        <img alt="Guest RSVP and Address Portal with household invitation code entry and sign-in link lookup" src="./docs/assets/preview-rsvp-light.png" width="50%">
      </picture>
      <br>
      <sub><strong>Guest RSVP &amp; Address Portal</strong> (<code>/guest</code>)</sub>
    </td>
  </tr>
</table>

## Setup & Installation

Tested baseline: **Node.js v22.x LTS** (`>=22.22.1 <23.0.0`, pinned in [`.nvmrc`](./.nvmrc) and [`.node-version`](./.node-version)) and **`npm@10.9.x`** (`^10.9.0`, configured with non-blocking local warnings via [`.npmrc`](./.npmrc) and [`package.json`](./package.json)). **PostgreSQL 15+** is required only for the full local stack.

### One-Click Cloud Deploy

Deploy a live PostgreSQL-backed instance directly from GitHub using the root [`render.yaml`](./render.yaml), [`railway.toml`](./railway.toml), and [`vercel.json`](./vercel.json) blueprints, with no local cloning or manual scrypt password hashing required:

[![Deploy to Render](https://render.com/images/deploy-to-render-button.svg)](https://render.com/deploy?repo=https://github.com/fderuiter/wedding_website) [![Deploy on Railway](https://railway.com/button.svg)](./docs/deployment/railway-render.md#railway-setup) [![Deploy with Vercel](https://vercel.com/button)](https://vercel.com/new/clone?repository-url=https%3A%2F%2Fgithub.com%2Ffderuiter%2Fwedding_website&env=DATABASE_URL,ADMIN_SETUP_TOKEN,ADMIN_SESSION_SECRET,GUEST_PASSCODE,GUEST_SESSION_SECRET&envDescription=Required%20PostgreSQL%20and%20auth%20secrets%3A%20ADMIN_SETUP_TOKEN%20needs%2016%2B%20chars%2C%20ADMIN_SESSION_SECRET%20and%20GUEST_SESSION_SECRET%20need%2032%2B%20chars%20each%2C%20and%20GUEST_SESSION_SECRET%20must%20differ%20from%20GUEST_PASSCODE&envLink=https%3A%2F%2Fgithub.com%2Ffderuiter%2Fwedding_website%2Fblob%2Fmain%2Fdocs%2Fdeployment%2Fvercel.md)

- **Render ([`render.yaml`](./render.yaml))**: Provisions free-tier managed PostgreSQL, applies offline startup migrations via `RUN_MIGRATIONS=true` (paid plans can opt into `preDeployCommand`; see [docs/deployment/railway-render.md](./docs/deployment/railway-render.md)), auto-generates `ADMIN_SETUP_TOKEN`, `ADMIN_SESSION_SECRET`, `GUEST_SESSION_SECRET`, `GUEST_PASSCODE`, and `CRON_SECRET`, and auto-allows the assigned `RENDER_EXTERNAL_HOSTNAME`. Open the deployed URL and enter `ADMIN_SETUP_TOKEN` in the First-Run Setup Wizard to choose your admin password in the browser.
- **Vercel ([`vercel.json`](./vercel.json))**: Prompts for the 5 required variables (`DATABASE_URL`, `ADMIN_SETUP_TOKEN` 16+ chars, `ADMIN_SESSION_SECRET` 32+ chars, `GUEST_PASSCODE`, and `GUEST_SESSION_SECRET` 32+ chars and distinct from `GUEST_PASSCODE`), validates production secrets via `scripts/preflight-env.ts` and runs `prisma migrate deploy` during `buildCommand`, auto-detects `TRUST_PROXY=1` and `VERCEL_PROJECT_PRODUCTION_URL` / `VERCEL_URL` when unset, and treats `POSTGRES_URL_NON_POOLING` and `CRON_SECRET` as optional.
- **Railway ([`railway.toml`](./railway.toml))**: Builds the root `Dockerfile` with pre-deploy migrations and `/api/health` readiness checks. Follow the [Railway setup guide](./docs/deployment/railway-render.md#railway-setup) to add a **PostgreSQL** service, bind `DATABASE_URL=${{Postgres.DATABASE_URL}}` explicitly in your web service's **Variables** tab, and set `ADMIN_SETUP_TOKEN` (16+ chars) + `ADMIN_SESSION_SECRET` (32+ chars) (or a pre-hashed `ADMIN_PASSWORD`), `GUEST_PASSCODE`, and `GUEST_SESSION_SECRET` (32+ chars, distinct from `GUEST_PASSCODE`); `TRUST_PROXY=1` and `RAILWAY_PUBLIC_DOMAIN` are auto-detected when unset.

### Browser IDE (GitHub Codespaces)

Launch a preconfigured Node 22 and PostgreSQL 15 workspace directly in your browser using the digest-pinned [`.devcontainer`](./.devcontainer/devcontainer.json) stack:

[![Open in GitHub Codespaces](https://github.com/codespaces/badge.svg)](https://codespaces.new/fderuiter/wedding_website?quickstart=1)

The post-create bootstrap script ([`.devcontainer/post-create.sh`](./.devcontainer/post-create.sh)) installs dependencies, configures local `.githooks`, copies `.env.example` when `.env` is absent, points `DATABASE_URL` to the bundled `db` service, adds `*.app.github.dev` to `ALLOWED_HOSTS`, enables `TRUST_PROXY=1`, generates a valid `scrypt` `ADMIN_PASSWORD` hash via `scripts/generate-password-hash.mjs` (saving the generated plaintext password to the gitignored `.devcontainer/.admin-password` file), applies Prisma migrations, and opens forwarded port `3000` in a browser tab. Run `npm run dev` and read `.devcontainer/.admin-password` for Step 1 of the First-Run Setup Wizard.

### Instant Database-Free Showcase

Evaluate the full interactive UI locally without Docker or PostgreSQL by exporting the static HTML showcase (`out/`):

```bash
git clone https://github.com/fderuiter/wedding_website.git
cd wedding_website
nvm use
corepack enable npm
npm ci
npm run build:export
npm run preview:export
```

You can also run `npm run demo:local` to build `out/` when missing and serve it at `http://127.0.0.1:4173/`. Both commands support optional `NEXT_PUBLIC_BASE_PATH` subpath routing; see [docs/developer-setup.md](./docs/developer-setup.md) for details on the interactive demo runtime.

### Full Local Stack (Docker & PostgreSQL)

For full server-side APIs, PostgreSQL persistence, and the First-Run Setup Wizard:

```bash
git clone https://github.com/fderuiter/wedding_website.git
cd wedding_website
nvm use
corepack enable npm
npm ci
npm run setup:local
npm run dev
```

`npm run setup:local` copies `.env.example` to `.env` if absent, generates a valid 64-byte scrypt hash for `ADMIN_PASSWORD` (printing the temporary password once), replaces placeholder guest secrets, starts healthy PostgreSQL via `docker compose up -d --wait db`, runs `npm run preflight:env`, and applies Prisma migrations. Open `http://localhost:3000` to complete the First-Run Setup Wizard.

<details>
<summary><strong>Manual Local Setup Steps</strong></summary>

```bash
cp .env.example .env
node scripts/generate-password-hash.mjs "your_password"
# Paste the generated scrypt hash into ADMIN_PASSWORD in .env
docker compose up -d --wait db
npm run preflight:env
npm run migrate:dev
npm run dev
```

</details>

<details>
<summary><strong>Environment Variables Quick Reference (.env.example)</strong></summary>

| Variable | Required | Purpose |
| --- | --- | --- |
| `DATABASE_URL` | Yes | PostgreSQL connection string (`postgresql://wedding:wedding123@localhost:5432/wedding?schema=public`) |
| `DB_PASSWORD` | Docker | Password for the bundled Docker Compose `db` container |
| `ADMIN_PASSWORD` | Auth* | 64-byte scrypt hash generated by `node scripts/generate-password-hash.mjs` (or use `ADMIN_SETUP_TOKEN` + `ADMIN_SESSION_SECRET` for browser password setup) |
| `ADMIN_SETUP_TOKEN` | Auth* | One-time 16+ char bootstrap token for creating the admin password in the First-Run Setup Wizard (paired with `ADMIN_SESSION_SECRET`) |
| `ADMIN_SESSION_SECRET` | Auth* | 32+ char Edge HMAC cookie signing secret paired with `ADMIN_SETUP_TOKEN` (or optional standalone admin session key) |
| `ALLOWED_HOSTS` | Optional | Comma-separated host allowlist (defaults to loopback plus exact Render/Railway/Vercel platform hostname when unset) |
| `GUEST_PASSCODE` | Prod | Global guest login passcode (dev fallback rejected in production) |
| `GUEST_SESSION_SECRET` | Prod | 32+ char HMAC-SHA256 secret distinct from `GUEST_PASSCODE` |
| `S3_BUCKET` / `S3_*` | Optional | Enables S3 or Cloudflare R2 media storage instead of local disk |
| `STRIPE_SECRET_KEY` | Optional | Enables Stripe card checkout on registry funds alongside publishable key |
| `CRON_SECRET` | Optional | Bearer secret for `/api/cron/broadcasts` scheduled delivery |

Validate your local `.env` at any time with `npm run preflight:env`. Full variable specifications live in [docs/runtime-contract.md](./docs/runtime-contract.md).

</details>

<details>
<summary><strong>Docker Compose &amp; Production Deployment Recipes</strong></summary>

Start PostgreSQL locally with bare `docker compose up -d db` (credentials come from `.env`). For production self-hosting, deploy prebuilt multi-platform GHCR images with zero local builds using the digest-pinned [`docker-compose.ghcr.yml`](./docker-compose.ghcr.yml) asset attached to each GitHub Release:

```bash
# Using the digest-pinned docker-compose.ghcr.yml from a verified GitHub Release:
docker compose -f docker-compose.yml -f docker-compose.ghcr.yml up -d

# Or from a git clone (fails closed unless WEDDING_IMAGE_REF is set to @sha256:<digest> or :<tag>):
WEDDING_IMAGE_REF=@sha256:<64-hex-digest> docker compose -f docker-compose.yml -f docker-compose.ghcr.yml up -d
```

Set `WEDDING_IMAGE_REF=@sha256:<64-hex-digest>` (recommended) or `WEDDING_IMAGE_REF=:v2.1.0` in your environment or `.env` when deploying from a git clone, or build from local source with `docker compose up -d --build`.

Production deployment guides are available in [DEPLOYMENT.md](./DEPLOYMENT.md) (see [One-Click Cloud Deploy](#one-click-cloud-deploy) above for Render, Railway, and Vercel launch buttons):

- [Docker / VPS](./docs/deployment/docker-vps.md)
- [Google Cloud Run](./docs/deployment/gcp-cloud-run.md)
- [Vercel](./docs/deployment/vercel.md)
- [Railway &amp; Render](./docs/deployment/railway-render.md)

</details>

Further setup and operations guides:

- **Local Setup &amp; First-Run Wizard:** [docs/developer-setup.md](./docs/developer-setup.md)
- **Testing &amp; Accessibility Audits:** [.github/TESTING.md](./.github/TESTING.md)
- **Runtime Contract &amp; Entities:** [docs/runtime-contract.md](./docs/runtime-contract.md)
- **Upgrading &amp; Versioning:** [docs/upgrading.md](./docs/upgrading.md) | [docs/versioning.md](./docs/versioning.md)

## Architecture

<picture>
  <img alt="System architecture diagram showing Guest Portal, Admin Studio, Edge Middleware, Next.js Route Handlers, 11 Feature Modules, PostgreSQL, Storage, and Adapters" src="./docs/assets/architecture.svg" width="100%">
</picture>

The platform runs as a single Next.js 16 (App Router) and TypeScript application backed by Prisma 7 and PostgreSQL 15+. Domain logic is isolated inside 11 feature barrels under `src/features/` (`admin`, `attractions`, `broadcast`, `content`, `logistics`, `media`, `registry`, `seating`, `sub-events`, `weather`, `wedding-party`), while `src/app/api/` route handlers share `withApiMiddleware` for Zod v4 validation, scrypt admin auth, and PostgreSQL-verified invite revocation.

> [!NOTE]
> The default topology is **one deployment per wedding site** (`AppConfig` id `"global"`). Subdomain profile switching (`MULTISITE_ENABLED=true`) switches branding rows only while sharing the remaining 18 tables.

Deep-dive specifications:

- [System Architecture (`ARCHITECTURE.md`)](./ARCHITECTURE.md)
- [Feature &amp; Module Toggles (`FEATURE_MODULES.md`)](./FEATURE_MODULES.md)
- [Asset Storage System (`docs/ASSET_STORAGE.md`)](./docs/ASSET_STORAGE.md)
- [Guest Broadcasts (`docs/BROADCASTS.md`)](./docs/BROADCASTS.md)
- [3D Technical Guide (`docs/3D_TECHNICAL_GUIDE.md`)](./docs/3D_TECHNICAL_GUIDE.md)
- [OpenAPI Specification (`public/openapi.json`)](./public/openapi.json) | [Interactive API Explorer](https://fderuiter.github.io/wedding_website/api/) (zero-backend Browser Sandbox for interactive API testing)

> [!TIP]
> Regenerate light and dark README screenshots deterministically against the static showcase with `npx tsx scripts/capture-readme-assets.ts` (or via the manual `workflow_dispatch` trigger in `.github/workflows/readme-maintenance.yml`).

## Project Structure

- `.devcontainer`: Digest-pinned Dev Container and GitHub Codespaces configuration (`devcontainer.json`, `docker-compose.yml`, and `post-create.sh`).
- `.githooks`: Repository Git hooks (`pre-commit` staged linting and `pre-push` workspace verification gates).
- `.github`: GitHub Actions CI/CD workflows, contributor and testing guides, and issue or PR templates.
- `.storybook`: Storybook 11 configuration and preview decorators for isolated UI component development.
- `assets`: Source brand assets and bundled fonts used during builds and image generation.
- `docker`: Isolated Prisma CLI lockfile and offline package stubs for the production container image.
- `docs`: Developer onboarding, runtime contract, feature specifications, deployment runbooks, and README visual assets (`docs/assets/`).
- `docs-portal`: VitePress documentation portal configuration, interactive OpenAPI explorer, and staged specs.
- `e2e`: End-to-end browser, smoke, and accessibility test suites (Playwright).
- `eslint-rules`: Custom workspace ESLint rules enforcing utility import boundaries.
- `prisma`: Database schema definition and SQL migrations.
- `public`: Static assets and generated OpenAPI specification.
- `scripts`: CLI verification, documentation sync, portal generation, static export (`scripts/build-export.mjs`), visual asset capture (`scripts/capture-readme-assets.ts`), and database seeding scripts.
- `src`: Application source code including Next.js App Router (`src/app`), shared UI (`src/components`), auth core (`src/core`), 11 domain feature modules (`src/features`), hooks (`src/hooks`), library helpers (`src/lib`), MSW mocks (`src/mocks`), test factories (`src/testing`), and stateless utilities (`src/utils`).

## Roadmap

- Expand Playwright visual regression coverage across all 5 theme presets (`classic`, `modern`, `romantic`, `minimal`, `editorial`).
- Add automated scheduled visual asset freshness checks alongside manual `workflow_dispatch` captures.
- Continue refining zero-downtime migration tooling and multi-cloud deployment recipes for self-hosters.

## Contributing & Security

- **Contributing:** Read [CONTRIBUTING.md](./CONTRIBUTING.md) for quick setup, Git hook, scaffolding (`npm run scaffold`), and code style rules.
- **Community Discussions:** Ask self-hosting, deployment, or configuration questions in [GitHub Discussions](https://github.com/fderuiter/wedding_website/discussions).
- **Code of Conduct:** Review [CODE_OF_CONDUCT.md](./CODE_OF_CONDUCT.md) for community expectations and enforcement guidelines.
- **Security:** Review [SECURITY.md](./SECURITY.md) and [docs/THREAT_MODEL.md](./docs/THREAT_MODEL.md) for security controls and responsible vulnerability disclosure instructions.

## License

This project is licensed under the **GNU Affero General Public License v3.0 or later** (`AGPL-3.0-or-later`). See [LICENSE](./LICENSE) for the full text.
