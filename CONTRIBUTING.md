# Contributing to Wedding Website & Custom Registry

Thank you for your interest in contributing. This guide covers environment setup, issue reporting, development workflow, Git hook verification, code style, shared utility standards, and pull request requirements.

For testing isolation, Playwright E2E, accessibility audits, and container smoke tests, see [`.github/TESTING.md`](./.github/TESTING.md).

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

## Before Filing an Issue

1. **Ask Questions in Discussions:** For self-hosting, deployment, or configuration questions, start a thread in [GitHub Discussions](https://github.com/fderuiter/wedding_website/discussions) instead of opening an issue.
2. **Check Existing Issues:** Review [open issues](https://github.com/fderuiter/wedding_website/issues) before creating a new report or proposal so duplicate discussions stay consolidated.
3. **Use the Issue Forms:** When opening a new issue, select the matching YAML Issue Form in [`.github/ISSUE_TEMPLATE/`](./.github/ISSUE_TEMPLATE) ([`Bug Report`](./.github/ISSUE_TEMPLATE/bug_report.yml), [`Feature Request`](./.github/ISSUE_TEMPLATE/feature_request.yml), [`Deployment Support`](./.github/ISSUE_TEMPLATE/deployment_support.yml), [`Documentation Improvement`](./.github/ISSUE_TEMPLATE/documentation.yml), or [`Accessibility & UX`](./.github/ISSUE_TEMPLATE/accessibility_ux.yml)).

## Development Workflow

1. **Fork the Repository:** Create your own fork of `fderuiter/wedding_website` on GitHub.
2. **Clone Your Fork:**

   ```bash
   git clone https://github.com/YOUR_USERNAME/wedding_website.git
   cd wedding_website
   ```

3. **Set Up Locally:** Follow the setup steps above, the [Developer Setup Guide](./docs/developer-setup.md), or the root [README.md](./README.md#setup--installation), and confirm `npm run dev` runs cleanly.
4. **Create a Branch:** Create a focused branch with a descriptive prefix such as `fix/...`, `feat/...`, or `docs/...`:

   ```bash
   git checkout -b fix/registry-typo
   ```

5. **Make Your Changes:** Follow the repository TypeScript, React, Tailwind CSS, and ESLint rules:
   - **Scaffold New Feature Modules:** When introducing a new domain feature under `src/features/`, run `npm run scaffold -- <feature-name>` ([`scripts/scaffold-feature.mjs`](./scripts/scaffold-feature.mjs), kebab-case) to generate the standard `api/`, `components/`, `hooks/`, `lib/`, `schemas.ts`, `types.ts`, `repository.ts`, `service.ts`, and public `index.ts` barrel structure.
   - **Strict ESLint Enforcement:** Run `npm run lint` (or `npm run lint:fix`). [`eslint.config.mjs`](./eslint.config.mjs) enforces **error-level** rules that fail builds, pre-commit hooks, and CI, including single quotes (`@stylistic/quotes`), 2-space indentation (`@stylistic/indent`), required semicolons (`@stylistic/semi`), `prefer-const`, public feature barrel imports only (`no-restricted-imports` banning `@/features/*/*`), utility import boundaries (`local-rules/no-restricted-utility-imports`), no `require()` imports outside `.cjs` (`@typescript-eslint/no-require-imports`), zero unused imports or variables (`unused-imports/no-unused-imports`, `unused-imports/no-unused-vars`), React Hook dependencies (`react-hooks/exhaustive-deps`), JSX entities and ARIA role support (`react/no-unescaped-entities`, `jsx-a11y/role-supports-aria-props`), Next.js image/navigation guardrails (`@next/next/no-img-element`, `@next/next/no-location-assign-relative-destination`), and `@typescript-eslint/no-explicit-any` outside the shrink-only `LEGACY_EXPLICIT_ANY_BASELINE_FILES` list, with `--max-warnings 0` enforced in `npm run lint` and `--max-warnings=0` on staged files in `lint-staged`.
6. **Test Your Changes & Run Quality Gates:** Ensure all relevant quality and documentation gates pass locally before opening a pull request:
   - **Run All Quality Checks:**

     ```bash
     npm run quality
     # or: npm run check:all
     ```

     Executes all static checks, linters, documentation portal (`npm run docs:build`), Storybook (`npm run build-storybook`), and static HTML showcase (`npm run build:export`) builds, and unit/integration tests (`npm run test:cov`) via [`scripts/check-quality.ts`](./scripts/check-quality.ts) (see [AGENTS.md](./AGENTS.md) and [`.github/TESTING.md`](./.github/TESTING.md) for details).

   - **Targeted Quality & Documentation Sync Commands:**
     - `npm run check:static` - Run the shared static and container configuration checks defined in [`scripts/quality/quality-steps.mjs`](./scripts/quality/quality-steps.mjs) via [`scripts/check-quality.ts`](./scripts/check-quality.ts) (`--static`).
     - `npm run check:prose` - Validate `README.md`, `CONTRIBUTING.md`, `SECURITY.md`, `CODE_OF_CONDUCT.md`, and `docs/assets/*.svg` via `python3 scripts/check-doc-prose.py`.
     - `npm run lint:markdown` - Lint `README.md`, `CONTRIBUTING.md`, `SECURITY.md`, and `CODE_OF_CONDUCT.md` with `markdownlint-cli2` using [`.markdownlint-cli2.jsonc`](./.markdownlint-cli2.jsonc).
     - `npm run check:scripts` - Validate tracked `.sh` and `.py` scripts via [`scripts/check-scripts.mjs`](./scripts/check-scripts.mjs) (`bash -n`/`sh -n` and in-memory `python3 -B` syntax checks on every machine, plus `shellcheck` and `ruff check --no-cache` whenever installed; CI sets `CI=true` and fails closed if either linter is missing, matching `npm run check:scripts -- --strict`). Optionally install `shellcheck` and `ruff` locally (for example, `brew install shellcheck ruff` on macOS or `apt-get install shellcheck` and `pipx install ruff` on Linux) for full CI parity.
     - `npm run check:doc-sync` & `npm run docs:sync` - Verify generated documentation (`public/openapi.json`, `ARCHITECTURE.md`, and `FEATURE_MODULES.md`) is synchronized with codebase schemas in memory without modifying files on disk (`--check`), or explicitly regenerate them on disk with `npm run docs:sync` (`npx tsx scripts/generate-openapi.ts && npx tsx scripts/generate-docs.ts --skip-openapi`).
     - `npm run typecheck`, `npm run lint`, & `npm run lint:unused` - Check TypeScript types (see [AGENTS.md](./AGENTS.md) for the five-file `tsconfig*.json` split), ESLint rules (`--max-warnings 0` with content-hashed `.eslintcache` via `--cache-strategy content` and the shrink-only `LEGACY_EXPLICIT_ANY_BASELINE_FILES` ratchet), and Knip unused exports.
     - `npm test`, `npm run test:cov`, `npm run test:e2e`, & `npm run test:a11y` - Run fast local Jest unit/integration tests (`npm test`, or `npm test -- <path>`), enforce global `80%` line / `68%` branch coverage (`npm run test:cov`), run Playwright E2E specs, and run WCAG 2.2 AA accessibility audits (see [`.github/TESTING.md`](./.github/TESTING.md) for `wedding_test` database isolation, E2E secret alignment, and container smoke tests).
7. **Commit Your Changes:** Write clear, concise commit messages (for example, `fix: Correct spelling on registry item description` or `feat: Add animation to RSVP button`).

   ```bash
   git add .
   git commit -m "fix: Correct spelling on registry item description"
   ```

   Committing triggers [`.githooks/pre-commit`](./.githooks/pre-commit) (installed automatically by `npm ci`), which materializes the staged Git index (`git write-tree`) into an ephemeral snapshot directory (hydrating `node_modules` and path-rewritten `.eslintcache` via [`scripts/quality/worktree-cache.mjs`](./scripts/quality/worktree-cache.mjs)), runs `npx lint-staged` (`--no-stash --no-revert --no-hide-partially-staged --diff=--staged --diff-filter=ACMRD`: `eslint --cache --cache-location .eslintcache --cache-strategy content --no-warn-ignored --no-error-on-unmatched-pattern --fix --max-warnings=0` via a single unified `{*.{js,jsx,ts,tsx,mjs,cjs,mts,cts},**/*.{js,jsx,ts,tsx,mjs,cjs,mts,cts},.githooks/*}` glob, plus `check:action-pins`, `check:issue-templates`, `lint:migrations`, `check:prisma -- --skip-generate`, `check:standalone -- --static-only`, `check:links`, `check:prose`, `lint:markdown`, `check:scripts` (`node scripts/check-scripts.mjs` on `{*.sh,**/*.sh,*.py,**/*.py}`), `check:setup-guides`, `check:runtime-eol`, and `check:runbooks` on staged workflows, issue templates and `.github/labels.json`, SQL migrations, `prisma/schema.prisma` and `src/lib/readinessManifest.ts`, container and `.devcontainer/**` files, `package.json` and `package-lock.json` manifests, added/modified/deleted Markdown docs and `docs-portal/.vitepress/config.mts`, public documentation and `docs/assets/*.svg` prose targets, root Markdown docs and `.markdownlint-cli2.jsonc`, shell and Python scripts, `.nvmrc`, `.node-version`, and `.npmrc`, runtime-pin files and `scripts/check-runtime-eol.ts`, and `next.config.ts`), writes `eslint --fix` blobs back to the active Git index, and applies non-conflicting fix hunks to the working tree without stashing or resetting unstaged edits or untracked files.

8. **Push to Your Fork:**

   ```bash
   git push origin fix/registry-typo
   ```

   Pushing triggers [`.githooks/pre-push`](./.githooks/pre-push) (installed automatically by `npm ci`):
   - **Ref Inspection & Ephemeral Worktree Isolation:** Parses pushed refs from `stdin` (skipping branch deletions and up-to-date refs) and runs in place when `HEAD`, tracked files, and non-ignored untracked files (`git status --porcelain --untracked-files=normal`) match the pushed commit, or inside an ephemeral detached `git worktree` (hydrating `node_modules` with isolated `node_modules/.prisma` whenever `prisma/schema.prisma` diverges, `.eslintcache` rewritten to worktree paths via [`scripts/quality/worktree-cache.mjs`](./scripts/quality/worktree-cache.mjs), content-hashed `*.tsbuildinfo`, and `next-env.d.ts` plus `.next/types` only when `.next/types/.route-manifest.json` matches the worktree route digest) without stashing or resetting local files.
   - **Parallel Verification Profile:** Prepares Prisma Client once (`ensurePrismaClientReady`) before launching checks in parallel via a bounded worker pool ([`scripts/quality/parallel-pool.mjs`](./scripts/quality/parallel-pool.mjs)) derived directly from `prePushSteps` in [`scripts/quality/quality-steps.mjs`](./scripts/quality/quality-steps.mjs) (shared with `npm run check:pre-push` in [`scripts/check-quality.ts`](./scripts/check-quality.ts) `--pre-push`: `typecheck` via [`scripts/quality/run-typecheck.mjs`](./scripts/quality/run-typecheck.mjs), `lint`, `lint:unused`, `check:prose`, `lint:markdown`, `check:prisma -- --skip-generate`, conditional `check:audit` when pushed commits modify `package.json`, `package-lock.json`, `docker/prisma-cli/package.json`, or `docker/prisma-cli/package-lock.json`, and all lightweight static checks including `check:standalone -- --static-only` for container digest pins and `package.json` lockfile specifier sync).

9. **Open a Pull Request (PR):** Open a pull request against `fderuiter/wedding_website` using [`.github/pull_request_template.md`](./.github/pull_request_template.md):
   - Provide a clear title and description explaining what changed and why.
   - Reference any related issues (for example, `Fixes #123`).
   - Pin any third-party GitHub Actions in `.github/workflows/` to 40-character commit SHAs with an inline `# vX.Y.Z` comment (`npm run check:action-pins`).
   - Never commit secrets, plaintext passwords, or unrequested build outputs.

## Documentation & Visual Assets

- Keep `README.md`, `CONTRIBUTING.md`, `SECURITY.md`, `CODE_OF_CONDUCT.md`, and `docs/assets/*.svg` free of em dashes, en dashes, double hyphens in prose, and filler buzzwords (`npm run check:prose` / `python3 scripts/check-doc-prose.py`).
- Refresh light and dark UI screenshots under `docs/assets/` deterministically with:

```bash
npx tsx scripts/capture-readme-assets.ts
```

- Verify all Markdown links and heading anchors with `npm run check:links` and `npm run check:setup-guides`.

## Documentation & Upstream Compatibility

Upstream compatibility is a core contract of this template. If your pull request introduces changes that affect downstream adopters (such as database migrations, configuration schema changes, environment variables, or breaking changes):

1. **Categorize Changes:** Check the appropriate categories in the PR template (`Application`, `Schema`, `Configuration`, `Deployment`, `Breaking Change`, `Documentation`).
2. **Flag Adopter Action:** Explicitly flag whether the change requires downstream adopter action (`Adopter Action Required: Yes | No`).
3. **Migration Instructions:** Include clear, step-by-step migration instructions in the PR description if database migrations, environment variable additions, or breaking changes are involved.
4. **Docs Sync:** Keep documentation in sync. For details on versioning guidelines and release categorization, refer to [`docs/versioning.md`](./docs/versioning.md) and [`docs/upgrading.md`](./docs/upgrading.md).

## Shared Code and Reusability Guidelines

To prevent duplication and keep shared modules clean, verify whether a suitable component or helper already exists before creating a new one.

### Step-by-Step Verification Process

1. **Search Existing Codebase:**
   - Check `src/components/ui/` for existing visual primitives (such as buttons, overlays, and form inputs).
   - Check `src/utils/` and `src/lib/` for common helper logic (such as date helpers, class merging utilities, and client wrappers).
2. **Review Existing Files Directly:**
   - Inspect `src/components/ui/` and `src/utils/` to see if an existing component or function can be extended or configured via props or arguments instead of introducing a duplicate.
3. **Consult Contributors & Open PRs:**
   - For non-trivial logic, check open pull requests or discuss with maintainers before adding new shared abstractions.
4. **Determine Placement:**
   - Place domain-specific logic (for example, an RSVP list table or weather widget) under `src/features/<feature-name>/{components,hooks}/`.
   - Place general-purpose, reusable, domain-agnostic primitives in `src/components/ui/` and stateless helpers in `src/utils/`.

### Standards for Shared Utility Functions

All new utility functions placed in `src/utils/` must follow these standards:

- **Domain-Agnostic:** Generic and decoupled from specific business logic, wedding details, or feature schemas. For example, a date formatting helper (`formatDate`) belongs in `src/utils/`, while RSVP-specific registry formatting belongs in the registry feature folder.
- **Stateless and Pure:** Pure functions with no side effects, no global state, no mutable external variables, and no asynchronous networking. Given the same inputs, they always return the same outputs.
- **TypeScript & Quality:** Explicitly define TypeScript argument and return types and avoid `any`.
- **Placement:**
  - Place domain-agnostic, stateless helpers in `src/utils/` (as standalone utility files or additions to an existing domain-agnostic utility file).
  - Keep feature-specific logic isolated under `src/features/` (use `npm run scaffold -- <feature-name>` when creating a new feature module).

## Code Style

- **TypeScript:** Strict mode (`strict`, `noUnusedLocals`, `noUnusedParameters`) is enforced across all five `tsconfig*.json` files. Explicitly define types and avoid `any`.
- **React:** Use functional components with Hooks.
- **Tailwind CSS:** Prefer utility classes first and avoid custom CSS unless necessary.
- **Formatting & Imports (`eslint.config.mjs`):** Single quotes, 2-space indentation, semicolons, `prefer-const`, zero unused imports or variables (`unused-imports/no-unused-imports`, `unused-imports/no-unused-vars`), no `require()` outside `.cjs`, cross-feature imports strictly via `@/features/<domain>` public barrels, React Hook dependencies (`react-hooks/exhaustive-deps`), JSX entity/ARIA role rules (`react/no-unescaped-entities`, `jsx-a11y/role-supports-aria-props`), Next.js image/navigation rules (`@next/next/no-img-element`, `@next/next/no-location-assign-relative-destination`), and `@typescript-eslint/no-explicit-any` outside the shrink-only legacy baseline are enforced as **errors** by `npm run lint` (`--max-warnings 0`; use `npm run lint:fix` to auto-format) and `lint-staged` (`--max-warnings=0`).

## Community Standards, Security & License

- Participation in this project is governed by the [Code of Conduct](./CODE_OF_CONDUCT.md). Review it before participating and report unacceptable behavior using the contact channel listed there.
- Report security vulnerabilities privately following [SECURITY.md](./SECURITY.md).
- By contributing, you agree that your contributions will be licensed under `AGPL-3.0-or-later` ([LICENSE](./LICENSE)).
