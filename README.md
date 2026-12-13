<div align="center">

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="./docs/assets/hero-banner-dark.svg">
  <source media="(prefers-color-scheme: light)" srcset="./docs/assets/hero-banner-light.svg">
  <img alt="Wedding Website and Custom Registry banner" src="./docs/assets/hero-banner-light.svg" width="100%">
</picture>

# Wedding Website & Custom Registry

Open-source, self-hostable wedding platform with multi-event RSVPs, seating charts, photo moderation, and a custom registry.

[![CI](https://github.com/fderuiter/wedding_website/actions/workflows/ci.yml/badge.svg)](https://github.com/fderuiter/wedding_website/actions/workflows/ci.yml)
[![License: AGPL-3.0-or-later](https://img.shields.io/badge/License-AGPL--3.0--or--later-B91C1C.svg)](./LICENSE)
[![Node.js 22 LTS](https://img.shields.io/badge/Node.js-22%20LTS-339933.svg)](./.nvmrc)
[![Live Demo](https://img.shields.io/badge/Live%20Demo-Interactive%20Showcase-B45309.svg)](https://fderuiter.github.io/wedding_website/demo/)

[Live Demo](https://fderuiter.github.io/wedding_website/demo/) | [Docs Portal](https://fderuiter.github.io/wedding_website/) | [Storybook](https://fderuiter.github.io/wedding_website/storybook/) | [Quick Start](#setup--installation) | [Architecture](#architecture) | [Contributing](./CONTRIBUTING.md)

</div>

<br>

<div align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="./docs/assets/preview-home-dark.png">
    <source media="(prefers-color-scheme: light)" srcset="./docs/assets/preview-home-light.png">
    <img alt="Wedding Website homepage preview showing countdown, schedule actions, and 3D keepsake card" src="./docs/assets/preview-home-light.png" width="100%">
  </picture>
  <p><em>Theme-aware guest homepage rendered in light and dark modes from seeded showcase data.</em></p>
</div>

## Table of Contents

1. [Features](#features)
2. [Setup & Installation](#setup--installation)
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
      <strong>3D Experiences, Themes &amp; Backups</strong><br>
      Interactive React Three Fiber and Rapier 3D scenes, 5 theme presets with 9 runtime feature toggles, calendar exports, live weather forecasts, wedding party profiles, local travel guides, and streaming <code>v2.0</code> <strong>15-model full-site backups</strong> (JSON/ZIP export and restore across all 15 domain Prisma entities) from 14 admin workspaces at <code>/admin/dashboard</code>.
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
        <img alt="Custom Wedding Registry interface with store links, shipping card, and search filters" src="./docs/assets/preview-registry-light.png" width="100%">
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
</table>

## Setup & Installation

Requires **Node.js v22.x LTS** (`>=22.22.1 <23.0.0`, pinned in [`.nvmrc`](./.nvmrc)), **`npm@10.9.x`** (`^10.9.0`, enforced via [`.npmrc`](./.npmrc) and [`package.json`](./package.json)), and **PostgreSQL 15+**.

```bash
git clone https://github.com/fderuiter/wedding_website.git
cd wedding_website
nvm use
corepack enable
npm ci
npm run setup:local
npm run dev
```

`npm run setup:local` copies `.env.example` to `.env` if absent, generates a valid 64-byte scrypt hash for `ADMIN_PASSWORD` (printing the temporary password once), replaces placeholder guest secrets, starts healthy PostgreSQL via `docker compose up -d --wait db`, runs `npm run preflight:env`, and applies Prisma migrations. Open `http://localhost:3000` to complete the First-Run Setup Wizard.

To evaluate the database-free static HTML showcase (`out/`) without Docker or PostgreSQL, run `npm run demo:local` (builds `out/` when missing and serves it at `http://127.0.0.1:4173/`, or run `npm run build:export` followed by `npm run preview:export`; supports optional `NEXT_PUBLIC_BASE_PATH` subpath routing; see [docs/developer-setup.md](./docs/developer-setup.md) for the interactive demo runtime).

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
| `ADMIN_PASSWORD` | Yes | 64-byte scrypt hash generated by `node scripts/generate-password-hash.mjs` |
| `ALLOWED_HOSTS` | Yes | Comma-separated host allowlist (`localhost,127.0.0.1,*.localhost`) |
| `GUEST_PASSCODE` | Prod | Global guest login passcode (dev fallback rejected in production) |
| `GUEST_SESSION_SECRET` | Prod | 32+ char HMAC-SHA256 secret distinct from `GUEST_PASSCODE` |
| `S3_BUCKET` / `S3_*` | Optional | Enables S3 or Cloudflare R2 media storage instead of local disk |
| `STRIPE_SECRET_KEY` | Optional | Enables Stripe card checkout on registry funds alongside publishable key |
| `CRON_SECRET` | Optional | Bearer secret for `/api/cron/broadcasts` scheduled delivery |

Validate your local `.env` at any time with `npm run preflight:env`. Full variable specifications live in [docs/runtime-contract.md](./docs/runtime-contract.md).

</details>

<details>
<summary><strong>Docker Compose &amp; Production Deployment Recipes</strong></summary>

Start PostgreSQL locally with bare `docker compose up -d db` (credentials come from `.env`), or run the full containerized stack with `docker compose up -d --build`.

Production deployment guides are available in [DEPLOYMENT.md](./DEPLOYMENT.md):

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
  <img alt="System architecture diagram showing Guest Portal, Admin Studio, Edge Middleware, Next.js Route Handlers, 8 Feature Modules, PostgreSQL, Storage, and Adapters" src="./docs/assets/architecture.svg" width="100%">
</picture>

The platform runs as a single Next.js 16 (App Router) and TypeScript application backed by Prisma 7 and PostgreSQL 15+. Domain logic is isolated inside eight feature barrels under `src/features/` (`broadcast`, `content`, `logistics`, `media`, `registry`, `seating`, `sub-events`, `weather`), while `src/app/api/` route handlers share `withApiMiddleware` for Zod v4 validation, scrypt admin auth, and PostgreSQL-verified invite revocation.

> [!NOTE]
> The default topology is **one deployment per wedding site** (`AppConfig` id `"global"`). Subdomain profile switching (`MULTISITE_ENABLED=true`) switches branding rows only while sharing the remaining 15 tables.

Deep-dive specifications:

- [System Architecture (`ARCHITECTURE.md`)](./ARCHITECTURE.md)
- [Feature &amp; Module Toggles (`FEATURE_MODULES.md`)](./FEATURE_MODULES.md)
- [Asset Storage System (`docs/ASSET_STORAGE.md`)](./docs/ASSET_STORAGE.md)
- [Guest Broadcasts (`docs/BROADCASTS.md`)](./docs/BROADCASTS.md)
- [3D Technical Guide (`docs/3D_TECHNICAL_GUIDE.md`)](./docs/3D_TECHNICAL_GUIDE.md)
- [OpenAPI Specification (`public/openapi.json`)](./public/openapi.json)

> [!TIP]
> Regenerate light and dark README screenshots deterministically against the static showcase with `npx tsx scripts/capture-readme-assets.ts` (or via the manual `workflow_dispatch` trigger in `.github/workflows/readme-maintenance.yml`).

## Project Structure

- `.githooks`: Repository Git hooks (`pre-commit` staged linting and `pre-push` workspace verification gates).
- `.github`: GitHub Actions CI/CD workflows, contributor and testing guides, and issue or PR templates.
- `.storybook`: Storybook 10 configuration and preview decorators for isolated UI component development.
- `assets`: Source brand assets and bundled fonts used during builds and image generation.
- `docker`: Isolated Prisma CLI lockfile and offline package stubs for the production container image.
- `docs`: Developer onboarding, runtime contract, feature specifications, deployment runbooks, and README visual assets (`docs/assets/`).
- `docs-portal`: VitePress documentation portal configuration, interactive OpenAPI explorer, and staged specs.
- `e2e`: End-to-end browser, smoke, and accessibility test suites (Playwright).
- `eslint-rules`: Custom workspace ESLint rules enforcing utility import boundaries.
- `prisma`: Database schema definition and SQL migrations.
- `public`: Static assets and generated OpenAPI specification.
- `scripts`: CLI verification, documentation sync, portal generation, static export (`scripts/build-export.mjs`), visual asset capture (`scripts/capture-readme-assets.ts`), and database seeding scripts.
- `src`: Application source code including Next.js App Router (`src/app`), shared UI (`src/components`), auth core (`src/core`), 8 domain feature modules (`src/features`), hooks (`src/hooks`), library helpers (`src/lib`), MSW mocks (`src/mocks`), test factories (`src/testing`), and stateless utilities (`src/utils`).

## Roadmap

- Expand Playwright visual regression coverage across all 5 theme presets (`classic`, `modern`, `romantic`, `minimal`, `editorial`).
- Add automated scheduled visual asset freshness checks alongside manual `workflow_dispatch` captures.
- Continue refining zero-downtime migration tooling and multi-cloud deployment recipes for self-hosters.

## Contributing & Security

- **Contributing:** Read [CONTRIBUTING.md](./CONTRIBUTING.md) for a quick contributor guide, or [.github/CONTRIBUTING.md](./.github/CONTRIBUTING.md) for full Git hook, scaffolding (`npm run scaffold`), and code style rules.
- **Code of Conduct:** Review [CODE_OF_CONDUCT.md](./CODE_OF_CONDUCT.md) for community expectations and enforcement guidelines.
- **Security:** Review [SECURITY.md](./SECURITY.md) and [docs/THREAT_MODEL.md](./docs/THREAT_MODEL.md) for security controls and responsible vulnerability disclosure instructions.

## License

This project is licensed under the **GNU Affero General Public License v3.0 or later** (`AGPL-3.0-or-later`). See [LICENSE](./LICENSE) for the full text.
