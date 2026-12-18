# Security Policy

## Threat Model & Architecture

For a detailed analysis of trust boundaries, asset inventory, threat vectors, and active security controls in this codebase, please review the [Lightweight Threat Model](docs/THREAT_MODEL.md).

## Supported Versions

We maintain security updates on the default `main` branch.

| Version          | Supported          | Notes                                      |
| ---------------- | ------------------ | ------------------------------------------ |
| `main` Branch    | :white_check_mark: | Actively supported release branch.          |
| Older Commits    | :x:                | Upstream fixes should be merged to `main`. |

## Template Deployers & Self-Hosters

If you are deploying this template for your own event, please ensure:

1. You generate unique credentials for `ADMIN_PASSWORD` (using `scripts/generate-password-hash.mjs`), a unique `GUEST_PASSCODE`, and a distinct `GUEST_SESSION_SECRET` of at least 32 characters for signing `guest_auth` and `guest_invite_session` cookies. Runtime validation in `src/env.ts` rejects default fallback values (`wedding2026` and `default-guest-session-secret`), `GUEST_SESSION_SECRET` values shorter than 32 characters, and values matching `GUEST_PASSCODE` in production.
2. You configure `ALLOWED_HOSTS` to match your actual domain name(s) (and configure `CRON_SECRET` if scheduling `/api/cron/*` broadcast jobs).
3. If hosting publicly, replace the security contact email below with your own contact address in your fork or deployment settings.

## Reporting a Vulnerability

Found a security issue or vulnerability? We appreciate responsible disclosure to help keep the project safe.

**How to Report:**

* Please email details to `fpderuiter@gmail.com`. **Please do not open public GitHub issues for security vulnerabilities.**
* Include steps to reproduce, potential impact assessment, and any relevant code snippets or proof of concept.

**What Happens Next:**

* We aim to acknowledge reports within 48 hours.
* We will investigate the issue and communicate target resolution timelines within 7 business days.
* Once a fix is verified and deployed, security updates will be documented on the main branch.

Thanks for helping keep this project secure!

## Core Security Controls

* **No Default Passwords:** The system never ships with universal default administrative passwords.
* **Password Hashing:** Admin passwords use scrypt key derivation function (`scrypt:[saltBase64]:[keyBase64]`).
* **First-Run Bootstrap Protection:** First-run initialization requires validating against `ADMIN_PASSWORD`. Once initialized, setup endpoints reject unauthorized replay attempts (`403 Forbidden`).
* **Personalized Invite-Only Endpoints & Stripe Webhook Verification:** `/api/guest/address` and `/api/rsvp` require a signed `guest_invite_session` cookie (`getGuestInviteSession`), while `POST /api/registry/webhook/stripe` bypasses the Edge cookie gate on `POST` only and verifies cryptographic `stripe-signature` headers against `STRIPE_WEBHOOK_SECRET`.
* **Public Address Collection Throttling & Honeypot Defense:** Unauthenticated `POST /api/guest/address/public` ([src/app/api/guest/address/public/route.ts](src/app/api/guest/address/public/route.ts)) enforces an IP rate limit of `10` requests per `15` minutes (`public_address_collect`), silently drops automated bot submissions populating honeypot fields (`website`, `honeypot`, `hp_field`, `confirm_email`), and quarantines submissions with `partyTags: ['address-collection']` pending admin review.
* **Upload & Export Path Containment:** Local asset reads, image uploads, and media archive exports validate filesystem paths through [src/utils/pathContainment.ts](src/utils/pathContainment.ts) (`resolveContainedExistingPath`, `resolveContainedWritePath`, `PathContainmentError`), enforcing lexical `path.relative` bounds, canonical `fs.promises.realpath` containment, and `fs.lstat` symlink-escape rejection.
* **Broadcast Provider & Secret Isolation:** Outbound email/SMS credentials are masked in `toAdminAppConfig` and stripped from `toPublicAppConfig` ([src/lib/config.ts](src/lib/config.ts)) and `sanitizeAppConfigForBackup` ([src/lib/backupPersistence.ts](src/lib/backupPersistence.ts)), `emailProvider = "smtp"` (`sendSmtpEmail` in [src/features/broadcast/providers/index.ts](src/features/broadcast/providers/index.ts)) attempts live `node:net` / `node:tls` SMTP delivery when `smtpHost` is configured (returning `{ success: false }` when `smtpHost` is blank) while only `emailProvider = "none"` and `smsProvider = "none"` simulate delivery without network traffic, and `address-collection` leads and live `isSample: true` rows are excluded from broadcasts by default (see [Guest Broadcasts & Messaging](docs/BROADCASTS.md)).

## Automated Static Analysis (CodeQL Advanced Setup)

Static application security testing runs under repository governance via [`.github/workflows/codeql.yml`](.github/workflows/codeql.yml) using GitHub CodeQL Advanced Setup rather than out-of-repo Default Setup:

* **Two-Job SARIF Isolation:** Top-level workflow `permissions` is `{}` so jobs inherit zero implicit scopes. The read-only `analyze` job (`contents: read`, `actions: read`) checks out the repository with `persist-credentials: false`, runs `github/codeql-action/init` (`languages: javascript-typescript`) and `github/codeql-action/analyze` (`upload: false`, `output: /tmp/codeql-sarif`), and exports the generated SARIF report via `actions/upload-artifact`. A separate checkout-free `upload-sarif` job (`needs: [ analyze ]`, `contents: read`, `security-events: write`, `actions: read`, zero `actions/checkout` steps) downloads the SARIF artifact and submits it to GitHub Code Scanning via `github/codeql-action/upload-sarif`. This preserves strict untrusted-PR write separation enforced by `npm run check:action-pins`.
* **Concurrency & Closed-PR Cancellation:** Configured with event-lane ref-scoped concurrency (`${{ github.event_name == 'workflow_dispatch' && format('codeql-dispatch-{0}', github.ref) || (github.event_name == 'schedule' && format('codeql-schedule-{0}', github.ref) || format('codeql-{0}', github.event.pull_request.number || github.ref)) }}`) and `cancel-in-progress: ${{ github.event_name == 'pull_request' }}`. Pull request runs (`opened`, `synchronize`, `reopened`, `closed` against `main`) share PR-scoped group `codeql-<pr-number>` with `cancel-in-progress: true`, `push` runs on `main` share `codeql-refs/heads/main` with `cancel-in-progress: false` (collapsing intermediate queued scans during rapid merges without canceling active runs), and weekly `schedule` (`codeql-schedule-<ref>`) and manual `workflow_dispatch` (`codeql-dispatch-<ref>`) runs use isolated lanes with `cancel-in-progress: false`. Both jobs check `if: github.event.action != 'closed'` so closing a pull request cancels in-progress scans without allocating a runner.
* **Administrator Cutover Prerequisite:** Before merging `.github/workflows/codeql.yml` to `main` (or enabling it in a fork), a repository administrator must disable CodeQL Default Setup under **GitHub Settings -> Code security -> CodeQL analysis** so Default Setup and Advanced Setup do not run concurrently or produce duplicate scans.

## Automated Secret Scanning (Gitleaks)

Automated credential and high-entropy secret detection runs on every `push`, `pull_request`, `merge_group`, and `workflow_dispatch` event via the read-only `secret-scan` job in [`.github/workflows/ci.yml`](.github/workflows/ci.yml):

* **Read-Only Isolation & Supply-Chain Integrity:** The `secret-scan` job declares `permissions: contents: read` with zero write scopes, checks out the repository using SHA-pinned `actions/checkout` with `persist-credentials: false` and `fetch-depth: 0` for complete commit-range scanning, installs a SHA-256 verified official Gitleaks release binary (`sha256sum --check --strict`) without requiring repository secrets or paid licenses, and binds all GitHub Actions context expressions through step `env:` variables.
* **Redacted CI Output & Fail-Closed Gating:** Gitleaks runs with `--redact --no-banner --config .gitleaks.toml` against the pull request, merge group, or pushed commit range (falling back to full git history on `workflow_dispatch` or new branches) so CI logs report the file, rule, and line number without re-exposing matched secret values. The `ci-complete` gate requires `secret-scan` to succeed and fails closed on findings or unexpected skips, blocking merges and downstream deployments until any leaked credential is removed and rotated.
* **Allowlist Policy (`.gitleaks.toml`):** The root [`.gitleaks.toml`](.gitleaks.toml) configuration extends Gitleaks default rules (`[extend] useDefault = true`) and allowlists only intentional non-secret fixtures (`.env.example`, `.env.test`, `scripts/check-personal-identifiers.ts`, and synthetic unit test fixtures under `__tests__/`, `*.test.*`, `src/testing/`, and `src/mocks/`), narrowly scoped non-secret placeholders, and verified historical pre-template commits. Never add real credentials or production secrets to `.gitleaks.toml`; remove and revoke them immediately instead.

