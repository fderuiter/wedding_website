# Contributing to Wedding Website & Custom Registry

Thank you for your interest in contributing. This guide covers the fastest path to setting up the repository, making verified changes, and opening a pull request.

For detailed Git hook internals, feature scaffolding conventions, and shared utility review rules, see [.github/CONTRIBUTING.md](./.github/CONTRIBUTING.md) and [.github/TESTING.md](./.github/TESTING.md).

## Quick Setup

Requires **Node.js v22.x LTS** (pinned in [`.nvmrc`](./.nvmrc)), **`npm@10.9.x`** (enforced via [`.npmrc`](./.npmrc)), and **PostgreSQL 15+**.

```bash
git clone https://github.com/fderuiter/wedding_website.git
cd wedding_website
nvm use
npm ci
cp .env.example .env
docker compose up -d db
npm run migrate:dev
npm run dev
```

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
