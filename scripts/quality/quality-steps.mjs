/**
 * Canonical static and pre-push quality check definitions shared by
 * `scripts/check-quality.ts` (`--static`, `--pre-push`, full `quality`)
 * and `.githooks/pre-push` (pure Node.js ESM with zero `tsx` startup overhead).
 *
 * @typedef {object} QualityStep
 * @property {string} name
 * @property {string} script
 * @property {string} command
 * @property {string} [remediation]
 */

/** @type {QualityStep[]} */
export const staticSteps = [
  {
    name: 'Verify Environment Documentation',
    script: 'check:env-docs',
    command: 'npx tsx scripts/verify-env-docs.ts',
  },
  {
    name: 'Verify Deployment Runbooks',
    script: 'check:runbooks',
    command: 'npx tsx scripts/verify-deployment-runbooks.ts',
    remediation:
      'Deployment runbook, upgrade guide, or release changelog contract drift detected.\nRun "npm run check:runbooks" locally and reconcile "DEPLOYMENT.md", "docs/deployment/*.md", "docs/runtime-contract.md", "docs/upgrading.md", and "CHANGELOG.md" with live migrations, "src/env.ts", "src/lib/modules.ts", "Dockerfile", and "docker-compose.yml".',
  },
  {
    name: 'Verify Setup & Contributor Guides Contract',
    script: 'check:setup-guides',
    command: 'npm run check:setup-guides',
    remediation:
      'Setup, contributor, or testing guide contract drift detected.\nRun "npm run check:setup-guides" locally and reconcile ".env.example", "README.md", "docs/developer-setup.md", "CONTRIBUTING.md", ".github/TESTING.md", and "AGENTS.md" with live repository configurations.',
  },
  {
    name: 'Check Personal/Template Identifier Isolation',
    script: 'check:identifiers',
    command: 'npx tsx scripts/check-personal-identifiers.ts',
  },
  {
    name: 'Check Third-Party Action Pin Commit SHAs',
    script: 'check:action-pins',
    command: 'npm run check:action-pins',
  },
  {
    name: 'Validate GitHub Issue Templates & Labels',
    script: 'check:issue-templates',
    command: 'npm run check:issue-templates',
    remediation:
      'GitHub Issue Form schema or label contract drift detected.\nRun "npm run check:issue-templates" locally and ensure ".github/ISSUE_TEMPLATE/*.yml", ".github/ISSUE_TEMPLATE/config.yml", and ".github/labels.json" are valid with zero legacy Markdown templates or undeclared labels.',
  },
  {
    name: 'Check Container Digest Pins & Standalone Portability',
    script: 'check:standalone',
    command: 'npm run check:standalone',
    remediation:
      'Container digest, npm lockfile SHA-512 integrity, Prisma engine SHA-256 digest, or standalone portability violation detected.\nRun "npm run check:standalone -- --static-only" locally and ensure all external entries in "package-lock.json" and "docker/prisma-cli/package-lock.json" include "https://" resolved URLs and "sha512-" integrity digests, "Dockerfile" runs "npm ci --ignore-scripts" and "sha256sum -c" in "prisma-cli", and "docker/prisma-cli/engine-digests.json" matches "@prisma/engines-version" for "linux/amd64" and "linux/arm64".',
  },
  {
    name: 'Check Documentation Relative Links',
    script: 'check:links',
    command: 'npx tsx scripts/check-doc-links.ts',
  },
  {
    name: 'Check Documentation Prose Quality',
    script: 'check:prose',
    command: 'npm run check:prose',
    remediation:
      'Documentation prose or SVG label quality violation detected.\nRun "npm run check:prose" (or "python3 scripts/check-doc-prose.py") locally and remove any em dashes, en dashes, prose double hyphens, or banned buzzwords in "README.md", "CONTRIBUTING.md", "SECURITY.md", "CODE_OF_CONDUCT.md", and "docs/assets/*.svg".',
  },
  {
    name: 'Lint Root Markdown Documentation',
    script: 'lint:markdown',
    command: 'npm run lint:markdown',
    remediation:
      'Markdown lint violation detected in root documentation.\nRun "npm run lint:markdown" locally and fix the reported markdownlint rules (configured in ".markdownlint-cli2.jsonc") across "README.md", "CONTRIBUTING.md", "SECURITY.md", and "CODE_OF_CONDUCT.md".',
  },
  {
    name: 'Validate Shell & Python Scripts',
    script: 'check:scripts',
    command: 'npm run check:scripts',
    remediation:
      'Shell or Python script syntax or lint violation detected.\nRun "npm run check:scripts" locally (or "npm run check:scripts -- --strict" with shellcheck and ruff installed) and fix any bash/sh syntax errors, shellcheck findings, Python syntax errors, or ruff lint issues in tracked "*.sh" and "*.py" files.',
  },
  {
    name: 'Verify Specification Route & Symbol Contracts',
    script: 'check:spec-contracts',
    command: 'npm run check:spec-contracts',
    remediation:
      'Specification route, method, ENTITY_KEY, or symbol contract drift detected.\nRun "npm run check:spec-contracts" locally and reconcile cited "/api/*" endpoints, HTTP methods, dynamic admin entity keys, and TypeScript symbols in architectural Markdown files with live source files.',
  },
  {
    name: 'Validate Prisma Schema',
    script: 'check:prisma',
    command: 'npx tsx scripts/check-prisma-schema.ts --skip-generate',
  },
  {
    name: 'Verify Migration Compatibility',
    script: 'lint:migrations',
    command: 'npm run lint:migrations',
  },
  {
    name: 'Verify Release Version Parity',
    script: 'check:version-parity',
    command: 'npm run check:version-parity',
    remediation:
      'Version parity drift detected between package.json, package-lock.json, and CHANGELOG.md.\nRun "npm run check:version-parity" locally (or "npx tsx scripts/prepare-release.ts <X.Y.Z>" when cutting a release) so package.json, package-lock.json, and the latest versioned heading in CHANGELOG.md share the same three-part SemVer version.',
  },
  {
    name: 'Check Runtime EOL Dates',
    script: 'check:runtime-eol',
    command: 'npm run check:runtime-eol',
    remediation:
      'A pinned Node.js, Debian, or PostgreSQL runtime has passed its supported EOL date (or is missing from the checked-in EOL manifest).\nRun "npm run check:runtime-eol" locally and upgrade the affected runtime pin or update explicit LTS acknowledgment metadata in "scripts/check-runtime-eol.ts".',
  },
  {
    name: 'Verify Documentation Synchronization',
    script: 'check:doc-sync',
    command: 'npm run check:doc-sync',
    remediation:
      'Documentation drift detected or generation failed.\nRun "npx tsx scripts/generate-openapi.ts" and "npx tsx scripts/generate-docs.ts" to regenerate documentation, then commit changes to "public/openapi.json", "ARCHITECTURE.md", and "FEATURE_MODULES.md".',
  },
];

/** @type {QualityStep[]} */
export const prePushSteps = [
  ...staticSteps.map((step) =>
    step.script === 'check:standalone'
      ? {
        ...step,
        command: 'npm run check:standalone -- --static-only',
      }
      : step
  ),
  { name: 'TypeScript Typecheck', script: 'typecheck', command: 'npm run typecheck' },
  { name: 'ESLint Code Linting', script: 'lint', command: 'npm run lint' },
  { name: 'Knip Unused Export Analysis', script: 'lint:unused', command: 'npm run lint:unused' },
  {
    name: 'Security Dependency Audit',
    script: 'check:audit',
    command: 'npm run check:audit',
    remediation:
      'Moderate, high, or critical npm security advisories were detected in package-lock.json or docker/prisma-cli/package-lock.json.\nRun "npm run check:audit" locally (and inspect "npm audit --json" and "npm --prefix docker/prisma-cli audit --json") to upgrade or apply scoped range overrides for affected packages.',
  },
];
