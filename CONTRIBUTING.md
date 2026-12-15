# Contributing to Wedding Website & Custom Registry

Thank you for your interest in contributing. This guide covers the fastest path to setting up the repository, making verified changes, and opening a pull request.

For detailed Git hook internals, feature scaffolding conventions, and shared utility review rules, see [.github/CONTRIBUTING.md](./.github/CONTRIBUTING.md) and [.github/TESTING.md](./.github/TESTING.md).

## Quick Setup

Tested baseline: **Node.js v22.x LTS** (`>=22.22.1 <23.0.0`, pinned in [`.nvmrc`](./.nvmrc) and [`.node-version`](./.node-version)), **`npm@10.9.x`** (configured with local warnings via [`.npmrc`](./.npmrc)), and **PostgreSQL 15+**.

```bash
git clone https://github.com/fderuiter/wedding_website.git
cd wedding_website
nvm use
corepack enable npm
npm ci
npm run setup:local
npm run dev
```

For manual setup instead of `npm run setup:local`, copy `.env.example` to `.env`, generate a 64-byte scrypt hash with `node scripts/generate-password-hash.mjs "your_password"` and set `ADMIN_PASSWORD` in `.env`, start PostgreSQL with `docker compose up -d --wait db`, then run `npm run preflight:env`, `npm run migrate:dev`, and `npm run dev`.

To preview the interactive static showcase without Docker or PostgreSQL, run `npm run demo:local` (builds `out/` if missing and serves `http://127.0.0.1:4173/`).

## Development Workflow

1. Check [open issues](https://github.com/fderuiter/wedding_website/issues) and create a focused branch (`fix/...`, `feat/...`, or `docs/...`).
2. Scaffold new domain modules under `src/features/` with `npm run scaffold -- <feature-name>`, and import cross-feature code only through public barrel files (`@/features/<domain>`).
3. Run quality and documentation gates before opening a pull request:

```bash
# Fast static, contract, link, and workflow pin checks
npm run check:static

# TypeScript, ESLint (--max-warnings 0), and Knip unused export analysis
npm run typecheck && npm run lint && npm run lint:unused

# Sync generated OpenAPI and architecture docs if schemas or routes changed
npm run docs:sync

# Public documentation prose check (zero em/en dashes or banned buzzwords)
python3 scripts/check-doc-prose.py

# Full verification suite (static checks, builds, and Jest coverage)
npm run quality
```

## Documentation & Visual Assets

- Keep `README.md`, `CONTRIBUTING.md`, `SECURITY.md`, `CODE_OF_CONDUCT.md`, and `docs/assets/*.svg` free of em dashes, en dashes, double hyphens in prose, and filler buzzwords (`python3 scripts/check-doc-prose.py`).
- Refresh light and dark UI screenshots under `docs/assets/` deterministically with:

```bash
npx tsx scripts/capture-readme-assets.ts
```

- Verify all Markdown links and heading anchors with `npm run check:links` and `npm run check:setup-guides`.

## Pull Request Checklist

- Use the repository PR template ([.github/pull_request_template.md](./.github/pull_request_template.md)) and indicate whether downstream adopters need migration steps.
- Pin any third-party GitHub Actions in `.github/workflows/` to 40-character commit SHAs with an inline `# vX.Y.Z` comment (`npm run check:action-pins`).
- Never commit secrets, plaintext passwords, or unrequested build outputs.

## Security & License

- Follow our community standards in [CODE_OF_CONDUCT.md](./CODE_OF_CONDUCT.md).
- Report security vulnerabilities privately following [SECURITY.md](./SECURITY.md).
- By contributing, you agree that your contributions will be licensed under `AGPL-3.0-or-later` ([LICENSE](./LICENSE)).
