# Changelog

All notable changes to the `wedding_website` project will be documented in this file.

The format is based on [Keep a Changelog 1.1.0](https://keepachangelog.com/en/1.1.0/), and this project adheres to [Semantic Versioning 2.0.0](https://semver.org/spec/v2.0.0.html).

Release entries distinguish between:

- **🚀 Application Changes**
- **🗄️ Schema Changes**
- **⚙️ Configuration Changes**
- **🐳 Deployment & Infrastructure Changes**
- **⚠️ Breaking Changes & Migration Guide**

---

## [Unreleased]

> **Adopter Action Required**: Yes (Git-clone deployments using `docker-compose.ghcr.yml` must replace `WEDDING_IMAGE_TAG` with required `WEDDING_IMAGE_REF`, e.g., `WEDDING_IMAGE_REF=@sha256:<64-hex-digest>` or `WEDDING_IMAGE_REF=:v2.1.0`; GitHub Release `docker-compose.ghcr.yml` assets are now pinned to the immutable OCI index digest automatically; apply Prisma migration `20261214000300_add_session_version_counters` for server-side session token revocation and rotation)

### 🚀 Application Changes

- Persisted verified tenant `siteId` on `BroadcastMessage` rows, updated scheduled cron dispatch (`BroadcastService.processScheduledBroadcasts`) to load and cache `AppConfig` per unique broadcast `siteId` (failing closed in multi-site mode when `siteId` is missing), scoped broadcast admin `history`, `[id]`, `schedule/[id]`, and `retry` routes and service queries by verified `siteId`, and added backward-compatible `siteId` (default `'global'`) support to database backup export/import.
- Implemented server-side session token revocation and login rotation across admin (`admin_auth`), guest passcode (`guest_auth`), and household invitation (`guest_invite_session`) sessions using monotonic session version (`sv`) claims validated in Node runtime while keeping `src/proxy.ts` strictly Edge-safe.
- Updated `POST /api/admin/login`, `POST /api/guest/login`, and `issueGuestInviteSession` to always mint fresh tokens on re-authentication, `POST /api/admin/logout` and admin password bootstrap/change (`POST /api/admin/setup`) to increment `AppConfig.adminSessionVersion` and invalidate config cache, and `DELETE /api/guest/session` / `DELETE /api/registry/session` to increment `InvitationCode.sessionVersion` (with optional `?scope=all|passcode` or `?revokePasscode=1` on `DELETE /api/guest/session` to revoke `guest_auth` passcode sessions).

### 🗄️ Schema Changes

- Added additive N-1 compatible Prisma migration `20261215000000_add_broadcast_message_site_id` adding `BroadcastMessage.siteId` (`TEXT NOT NULL DEFAULT 'global'`) and dedicated single-statement concurrent index migration `20261215000100_add_broadcast_message_site_id_created_at_index` (`BroadcastMessage_siteId_createdAt_idx`).
- Added additive N-1 compatible Prisma migration `20261214000300_add_session_version_counters` adding `AppConfig.adminSessionVersion`, `AppConfig.guestSessionVersion`, and `InvitationCode.sessionVersion` integer columns (default `1`).

### 🐳 Deployment & Infrastructure Changes

- Pinned the attested `docker-compose.ghcr.yml` GitHub Release asset in [`.github/workflows/release.yml`](./.github/workflows/release.yml) (`prepare-release` and checkout-free `publish-release` verification) to the exact multi-platform OCI index digest (`ghcr.io/fderuiter/wedding_website@sha256:<64-hex>`) verified by SLSA provenance and `SHA256SUMS`.
- Switched [`docker-compose.ghcr.yml`](./docker-compose.ghcr.yml) from `:${WEDDING_IMAGE_TAG:-latest}` to fail-closed `${WEDDING_IMAGE_REF:?Set WEDDING_IMAGE_REF to @sha256:<digest> or :<tag>}` and tightened [`scripts/check-docker-build.ts`](./scripts/check-docker-build.ts) and [`scripts/verify-ghcr-release-parity.sh`](./scripts/verify-ghcr-release-parity.sh) to eliminate silent `:latest` pulls.

### ⚠️ Breaking Changes & Migration Guide

- **Git-Clone `docker-compose.ghcr.yml` Invocations**: Replace `WEDDING_IMAGE_TAG=<tag>` with `WEDDING_IMAGE_REF=@sha256:<64-hex-digest>` (recommended) or `WEDDING_IMAGE_REF=:<tag>` in `.env` or your shell. Running `docker compose -f docker-compose.yml -f docker-compose.ghcr.yml up -d` from a git clone without `WEDDING_IMAGE_REF` now fails fast instead of pulling `:latest`. Operators deploying the attested `docker-compose.ghcr.yml` asset downloaded from a GitHub Release do not need to set `WEDDING_IMAGE_REF`.

---

## [2.1.0] - 2026-12-15

> **Adopter Action Required**: Yes (Database schema migrations including `20261214000200_add_appconfig_admin_password_hash`, production 64-byte scrypt and session secret hardening, `ADMIN_SETUP_TOKEN` / `ADMIN_SESSION_SECRET` bootstrap support, and Docker Compose `:?` secret guards required)

### 🚀 Application Changes

- Surfaced visible Render, Railway, and Vercel one-click deploy buttons under `Setup & Installation` (`One-Click Cloud Deploy`) in [`README.md`](./README.md), added `buildCommand` migration execution to [`vercel.json`](./vercel.json), updated [`render.yaml`](./render.yaml) to auto-generate `GUEST_PASSCODE`, `ADMIN_SETUP_TOKEN`, and `ADMIN_SESSION_SECRET`, added zero-SDK platform defaults in [`src/env.ts`](./src/env.ts) and [`src/utils/hostValidation.ts`](./src/utils/hostValidation.ts), and added nullable `AppConfig.adminPasswordHash` (`20261214000200_add_appconfig_admin_password_hash`) with browser password bootstrap via `ADMIN_SETUP_TOKEN` and `ADMIN_SESSION_SECRET`.

- Implemented comprehensive downstream upgrade strategy ([`docs/upgrading.md`](./docs/upgrading.md)) covering Docker Compose, standalone Docker, and host Node.js workflows, alongside semantic versioning and release governance ([`docs/versioning.md`](./docs/versioning.md)).
- Added a read-only local environment preflight CLI ([`scripts/preflight-env.ts`](./scripts/preflight-env.ts), `npm run preflight:env`) supporting `dotenv -c` cascade discovery (`.env.<mode>.local`, `.env.local`, `.env.<mode>`, `.env`) and `--mode development|production` validation against `src/env.ts` secret blocklists and Docker Compose `:?` secret guards without printing raw secret values or connection URLs.
- Upgraded full-database JSON backups via `BACKUP_SCHEMA_VERSION` in [`src/app/api/admin/maintenance/export/route.ts`](./src/app/api/admin/maintenance/export/route.ts) to `schemaVersion: "2.0"` (`BACKUP_SCHEMA_VERSION = '2.0'`), streaming cursor-chunked exports across all 18 domain Prisma models (excluding ephemeral `AuthLockout` rows) while redacting raw messaging/server secrets and preserving backward-compatible `1.0` and legacy `2.0` backup imports.
- Added an external partner store registry directory (`ExternalRegistry`, `/api/registry/stores`, `/api/admin/external-registries`) allowing couples to link Amazon, Target, Crate & Barrel, Williams Sonoma, and custom store registries directly without product scraping.
- Added persistent per-event dress code guidance (`SubEvent.attireRules`), venue timezone labels, and address lookup in `SubEventEditorModal`, while gating `AddToCalendar` controls and `GET /api/schedule/[id]/ics` downloads on scheduled `startTime` values (`422`) and `showAddToCalendar` / `modules.addToCalendar` settings (`404`).
- Hardened authentication rate limiting and proxy-scoped client IP extraction (`src/utils/rateLimit.ts`, `src/utils/withApiMiddleware.ts`), synchronizing failed-attempt-only auth lockouts in PostgreSQL (`AuthLockout` with HMAC-SHA256 hashed IP keys and fail-open memory fallback) while isolating general API quotas per verified session, isolating `POST /api/guest/recover` per-IP concurrency locks (`guest-recover:<ip>`) from interactive guest/admin login endpoints, and deferring guest sign-in recovery delivery post-response via Next.js `after()` with targeted PostgreSQL `InvitationCode` lookups, early identifier/household cooldown checks, and 5-second bounded SMTP/Twilio timeouts.
- Added the five-step first-run `SetupWizard`, starter sample-data archetypes (`isSample` tracking), CSV guest-list import wizard, interactive drag-and-drop seating chart, multi-event access matrix and JSONB meal/custom-question RSVPs, RSVP deadline locking, QR-scoped guest photo upload sessions (`guest_photo_session`) with print-ready QR modal and live gallery auto-approval (`/api/admin/photos/qr`), cash funds with Stripe Elements checkout and fee coverage (`/api/registry/webhook/stripe`), shipping/order/refund lifecycle tracking, configurable registry access/shipping disclosure tiers with multi-item Claim & Fulfillment Hub (`/guest/claim`), and scheduled email/SMS guest broadcasts (`/api/cron/broadcasts`).

### 🗄️ Schema Changes

- Applied post-`0.1.0` Prisma migrations in [`prisma/migrations/`](./prisma/migrations/) (through `20261214000100_add_invitation_code_search_name_keys_index`), expanding [`prisma/schema.prisma`](./prisma/schema.prisma) and `AppConfig`:
  - **New Models**: `SeatingTable` (`20261007000000_add_seating_table`), `SubEvent`, `SubEventAccess`, and `SubEventRsvp` (`20261019000000_add_sub_event_access_matrix`, `20261120020000_add_rsvp_meals_and_questions_jsonb`, `20261202000000_add_sub_event_attire_rules`), `HouseholdMember` and `SubEventMemberRsvp` (`20261125000000_add_household_members_and_member_rsvps`, `20261201000000_backfill_household_roster_parity`, per-member reception table assignment `HouseholdMember.tableId` in `20261210000000_add_household_member_table_id`, and concurrent index `HouseholdMember_tableId_idx` in `20261210000100_add_household_member_table_id_index`), `ExternalRegistry` (`20261130000200_add_external_registries`), `BroadcastMessage` and `BroadcastRecipient` (`20261023000000_add_broadcast_messaging`, `20261027000000_add_broadcast_scheduled_for`, and concurrent composite recipient index `BroadcastRecipient_broadcastId_status_guestName_createdAt_idx` in `20261213000000_add_broadcast_recipient_status_guest_name_created_at_index`), plus `AuthLockout` (`20261123000000_add_auth_lockout`).
  - **`AppConfig` Additions**: Added `contactEmail`, `photoAlbumUrl`, guest photo QR and moderation controls (`autoApproveGuestPhotos`, `guestPhotoQrTokenVersion` in `20261123000000_add_guest_photo_qr_and_auto_approve`), theme and brand media tokens (`themePreset`, `themeTokens`, `scene3dConfig` in `20261208000000_add_appconfig_scene3d_config`, `brandMonogram`, `brandLogoUrl`, `brandLogoAlt`, `heroImageUrl`, `heroImageAlt`, `brandWatermarkUrl`, `brandWatermarkAlt`, `badgeGraphicUrl`, `badgeGraphicAlt`), layout tokens (`layoutContainerMaxWidth`, `layoutGridGap`, `layoutCardPadding`, `layoutBorderRadius`), persisted feature `modules` JSON (`20261120010000_add_appconfig_modules`), RSVP lock settings (`rsvpOpen`, `rsvpDeadlineDate`, `rsvpGracePeriodHours`, `rsvpClosedMessage` in `20261119000000_add_rsvp_deadline_and_lock`), configurable RSVP portal entry policy (`rsvpAccessMode` in `20261208000000_add_rsvp_access_mode`), outbound email/SMS delivery settings (`emailProvider`, `smtp*`, `resend*`, `sendgrid*`, `smsProvider`, `twilio*`, `broadcastBatchSize`, `broadcastBatchDelayMs`), registry shipping address fields (`shipping*` in `20261121000000_add_registry_shipping_and_order_tracking`), default cash-fund payment handles (`defaultPaymentHandleType`, `defaultPaymentHandle`), configurable registry access tiers and physical hold limits (`registryGiftAccessTier`, `shippingDisclosureTier`, `maxPendingReservations` in `20261124000000_add_registry_access_tiers_and_hold_limits`), and resumable onboarding setup completion state (`setupCompleted` in `20261123010000_add_appconfig_setup_completed`).
  - **Guest, Registry & Logistics Additions**: Added `WeddingPartySide` enum and `side` on `WeddingPartyMember`; hotel block fields (`promoCode`, `bookingUrl`, `roomRate`, `cutoffDate`, `shuttleInfo`) on `Attraction`; postal address, plus-one names, `householdName`, `partyGroup`, GIN-indexed `partyTags`, GIN-indexed normalized `searchNameKeys` (`20261214000000_add_invitation_code_search_name_keys` and concurrent index `InvitationCode_searchNameKeys_idx` in `20261214000100_add_invitation_code_search_name_keys_index`), B-tree-indexed `email` (`20261130000000_add_invitation_code_email_index`) and `guestName` (`20261130000100_add_invitation_code_guest_name_index`), GIN-indexed `extraFields` (`20261212000000_add_invitation_code_extra_fields_index`), and seating assignment (`tableId`, `seatNumber`, `plusOneSeatNumbers` in `20261123020000_add_plus_one_seat_numbers`) on `InvitationCode`; cash-fund `itemType`/`paymentHandle*`, `isMostWanted`, `displayOrder`, and required `imageId` foreign key (`20261122010000_reconcile_schema_migration_drift`, `20261123000000_reconcile_schema_drift_and_registry_media_contract`) on `RegistryItem`; thank-you tracking, contributor postal address & thank-you email timestamp (`20261123000000_add_contributor_address_and_email_sent_at`), `message`, `coverFee`/`feeAmount`, unique `stripePaymentIntentId`/`stripeChargeId`/`transactionTimestamp` (`20261116000000_add_stripe_transaction_fields`, `20261120000000_unique_stripe_payment_intent_id`), notification timestamps, order/carrier tracking, `refundedAmount`/`status` (`20261122000000_add_contributor_lifecycle_and_refunds`), uppercase status normalization (`20261208001200_normalize_contributor_status_uppercase`), and nullable `unitCount` (`20261207000000_add_contributor_unit_count`) on `Contributor`; `isSample` flags across sample-capable models; and composite/foreign-key indexes (`20261116010000_add_composite_and_fk_indexes`, `20261122010000_add_content_node_type_created_at_index` on `ContentNode(type, createdAt DESC)`, plus single-statement concurrent foreign-key B-tree indexes in `20261208000000_add_wedding_party_member_photo_id_index`, `20261208000100_add_attraction_image_id_index`, `20261208000200_add_invitation_code_table_id_index`, `20261208000300_add_sub_event_access_invitation_code_id_index`, and `20261208000400_add_sub_event_rsvp_invitation_code_id_index`, and single-statement concurrent composite/B-tree query indexes in `20261208000500_add_broadcast_message_status_scheduled_for_index`, `20261208000600_add_broadcast_message_created_at_index`, `20261208000700_add_snapshot_version_entity_type_created_at_index`, `20261208000800_add_registry_item_is_most_wanted_display_order_created_at_index`, `20261208000900_add_registry_item_price_index`, `20261208001000_add_sub_event_is_private_start_time_index`, and `20261208001100_add_registry_item_is_sample_index`, plus `Media` B-tree and `ContentNode` partial expression indexes in `20261209000000_add_media_url_index`, `20261209000100_add_media_created_at_index`, `20261209000200_add_content_node_photo_media_id_idx`, `20261209000300_add_content_node_photo_url_idx`, `20261209000400_add_content_node_public_photos_created_at_idx`, and `20261210000200_add_content_node_public_photos_updated_at_idx`).

### ⚙️ Configuration Changes

- Added **7 environment variables** to `envSchema` in [`src/env.ts`](./src/env.ts) (21 runtime schema keys total, documented in [`.env.example`](./.env.example)):
  - `GUEST_SESSION_SECRET`: Dedicated HMAC-SHA256 signing secret for `guest_auth` cookies (required in production, minimum 32 characters, distinct from `GUEST_PASSCODE`).
  - `RUN_MIGRATIONS`: Boolean container startup flag (default `false`) instructing [`docker-entrypoint.sh`](./docker-entrypoint.sh) to execute `prisma migrate deploy` for standalone `docker run` deployments.
  - `TRUST_PROXY`: Boolean or non-negative proxy hop count (default `false`; `1` for single-hop Caddy/Nginx/Vercel/Railway/Render, `2` for two-hop Cloud Run/CDN+LB) enabling trusted `X-Forwarded-For` / `X-Real-IP` rate-limit client IP extraction.
  - `CRON_SECRET`: Optional bearer secret authenticating scheduled `/api/cron/broadcasts` requests.
  - `STRIPE_SECRET_KEY`: Conditional server-side Stripe secret/restricted key (`sk_...` or `rk_...`), required whenever `NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY` is set.
  - `NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY`: Conditional client-side Stripe publishable key (`pk_...`), required whenever `STRIPE_SECRET_KEY` is set.
  - `STRIPE_WEBHOOK_SECRET`: Optional Stripe webhook signing secret (`whsec_...`) for `/api/registry/webhook/stripe`.
- Enforced strict production secret format validators in [`src/env.ts`](./src/env.ts):
  - `ADMIN_PASSWORD` must use strict `scrypt:[16-byte saltBase64]:[64-byte keyBase64]` format generated via `node scripts/generate-password-hash.mjs` (rejecting plaintext passwords, legacy non-64-byte scrypt hashes, build placeholders, and E2E test hashes when `NODE_ENV=production`).
  - `GUEST_PASSCODE` rejects the development fallback (`wedding2026`), `.env.example` placeholders, and E2E test passcodes when `NODE_ENV=production`.
  - `GUEST_SESSION_SECRET` rejects defaults, placeholders, E2E test secrets, values shorter than 32 characters, and values matching `GUEST_PASSCODE`.
  - `STRIPE_SECRET_KEY` and `NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY` must be paired together and reject mock placeholder keys outside `test`, while `S3_BUCKET`, `S3_REGION`, `S3_ACCESS_KEY_ID`, and `S3_SECRET_ACCESS_KEY` remain an all-or-nothing credential group.
- Updated `ModuleConfigSchema` in [`src/lib/modules.ts`](./src/lib/modules.ts) to persist **9 feature toggles** (`registry`, `groupGifting`, `weather`, `weddingParty`, `attractions`, `gallery`, `countdown`, `addToCalendar`, `interactive3D`) in `AppConfig.modules`, retiring the legacy `guestPasscode` toggle so guest authentication is enforced consistently via `GUEST_PASSCODE` and `GUEST_SESSION_SECRET`.

### 🐳 Deployment & Infrastructure Changes

- Hardened [`docker-compose.yml`](./docker-compose.yml) for production VPS self-hosting:
  - Enforced mandatory `:?` Compose secret guards with zero fallback defaults for `DB_PASSWORD`, `ADMIN_PASSWORD`, `GUEST_PASSCODE`, and `GUEST_SESSION_SECRET` (isolating disposable CI defaults inside `.env.ci` and `docker-compose.ci.yml`).
  - Added a dedicated one-shot `migration` service executing `./node_modules/.bin/prisma migrate deploy` offline (`restart: "no"`) before `app` starts (`condition: service_completed_successfully`), scoping container PostgreSQL overrides identically across `migration`, `app`, and `app-standby` via `${CONTAINER_DATABASE_URL:-...}` and `${CONTAINER_POSTGRES_URL_NON_POOLING:-}` so host `@localhost:5432` `DATABASE_URL` and `POSTGRES_URL_NON_POOLING` values never leak into containers, and setting `NODE_ENV: production`, `RUN_MIGRATIONS: ${RUN_MIGRATIONS:-false}`, `E2E_TEST: ${E2E_TEST:-false}`, and `HOSTNAME: "0.0.0.0"` on `app` alongside full 21-variable runtime forwarding.
  - Enforced `read_only: true`, `cap_drop: [ALL]`, `security_opt: [no-new-privileges:true]`, `init: true`, writable `tmpfs` mounts (`/tmp` and `/app/.next/cache`), loopback host port bindings (`127.0.0.1:${DB_PORT:-5432}:5432` and `127.0.0.1:${PORT:-3000}:3000`), built-in `/api/live` container `healthcheck`, and persistent named volumes `db_data` and `uploads_data` (`/app/public/uploads`).
- Updated [`Dockerfile`](./Dockerfile) (`node:22-bookworm-slim` digest-pinned build stages and minimal `debian:bookworm-slim` digest-pinned runner with stripped `node` and zero `npm`/`npx`/`corepack`/`yarn`) and [`docker-entrypoint.sh`](./docker-entrypoint.sh) with an isolated `/opt/prisma-cli` stage linked to `/app/node_modules/.bin/prisma`, `/usr/bin/tini` PID 1 entrypoint, `/api/live` `HEALTHCHECK`, `DATABASE_URL` and `POSTGRES_URL_NON_POOLING` URI normalization/preservation, and opt-in `RUN_MIGRATIONS=true` startup migrations for standalone containers.
- Extended [`scripts/verify-deployment-runbooks.ts`](./scripts/verify-deployment-runbooks.ts) (`npm run check:runbooks` in `.github/workflows/ci.yml` and `scripts/check-quality.ts`) to fail pull requests with actionable remediation hints when schema migrations, `src/env.ts` keys, module toggles, backup schema versions, or Docker Compose guards drift from `CHANGELOG.md` and `docs/upgrading.md`.
- Updated PR template (`.github/pull_request_template.md`) and contributing guide (`.github/CONTRIBUTING.md`) with release categorization and adopter action tracking.
- Exempted stateless read-only (`GET` and `HEAD`) probe requests to `/api/live`, `/api/health`, and `/api/ready` in `src/middleware.ts` from `ALLOWED_HOSTS` domain matching while enforcing syntactic `Host` validation (`isHostSyntaxValid` in [`src/utils/hostValidation.ts`](./src/utils/hostValidation.ts)) and `Cache-Control: no-store`, simplifying loopback container `/api/live` healthchecks across [`Dockerfile`](./Dockerfile), [`docker-compose.yml`](./docker-compose.yml), and [`docker-compose.rollout.yml`](./docker-compose.rollout.yml).
- Standardized releases on three-part Semantic Versioning (`v2.1.0`, advancing past legacy `v2.0.2`), added the prebuilt GHCR Docker Compose overlay ([`docker-compose.ghcr.yml`](./docker-compose.ghcr.yml), attached to GitHub Releases with `SHA256SUMS` and OIDC provenance alongside post-publish anonymous GHCR manifest verification in [`.github/workflows/release.yml`](./.github/workflows/release.yml)), added [`scripts/prepare-release.ts`](./scripts/prepare-release.ts) with static version-parity checks (`npm run check:version-parity`), and populated `package.json` metadata (`description`, `repository`, `homepage`, `keywords`).

### ⚠️ Breaking Changes & Migration Guide

1. **Back Up Data & Tag Rollback Image**:
   - Export a full-database JSON backup from `/admin/dashboard/maintenance` (**Export All Data**, `schemaVersion: "2.0"` — legacy `"1.0"` exports also remain importable) and/or run `pg_dump` against PostgreSQL.
   - On container hosts, tag the currently running image before pulling or rebuilding: `docker tag wedding-website:latest wedding-website:previous`.
2. **Populate Mandatory Production & Compose Secrets in `.env`**:
   - Regenerate `ADMIN_PASSWORD` if using a plaintext value or legacy non-64-byte scrypt hash: `node scripts/generate-password-hash.mjs "your-strong-password"`.
   - Set non-placeholder values for `GUEST_PASSCODE` (cannot be `wedding2026`) and `GUEST_SESSION_SECRET` (at least 32 characters and distinct from `GUEST_PASSCODE`, e.g., `openssl rand -hex 32`).
   - Set `DB_PASSWORD` in `.env` when using `docker-compose.yml` (`DB_PASSWORD`, `ADMIN_PASSWORD`, `GUEST_PASSCODE`, and `GUEST_SESSION_SECRET` enforce mandatory `${VAR:?...}` guards).
   - If enabling Stripe card checkout, configure both `STRIPE_SECRET_KEY` and `NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY` together (plus `STRIPE_WEBHOOK_SECRET` for `/api/registry/webhook/stripe`); set `TRUST_PROXY=true` when running behind Caddy or Nginx.
3. **Remove Retired `guestPasscode` Module Override Keys**:
   - If you customized `AppConfig.modules` JSON manually, remove any obsolete `guestPasscode` boolean property (`ModuleConfigSchema` now persists the 9 supported feature toggles and strips unknown keys).
4. **Run Local `.env` Preflight Before Restarting**:
   - Run `npm run preflight:env -- --mode production` (`npx tsx scripts/preflight-env.ts --mode production --env-file .env`, or add `--no-compose` for non-Compose host/standalone `.env` files) and resolve any reported secret or guard issues.
5. **Apply Forward-Only Migrations & Restart**:
   - **Docker Compose**: Run `docker compose up -d --build` (preserves `db_data` and `uploads_data` named volumes while running the one-shot `migration` service before `app`; never run `docker compose down -v` in production).
   - **Standalone Docker**: Run with `-e RUN_MIGRATIONS=true` (or execute `./node_modules/.bin/prisma migrate deploy` one-shot first) and mount persistent `/app/public/uploads` storage.
   - **Host Node.js**: Run `npm ci && npm run migrate:deploy && npm run prisma:generate && npm run build`, then restart `npm start` (see [`docs/upgrading.md`](./docs/upgrading.md) for full track-by-track commands and rollback steps).

---

## [0.1.0] - 2026-09-15

> **Adopter Action Required**: Yes (Initial setup and database migration)

### 🚀 Application Changes

- Initial release of the customizable wedding website template with App Router UI, interactive 3D heart scene, registry management, RSVP system, and admin dashboard.

### 🗄️ Schema Changes

- Created initial Prisma database schema (`prisma/schema.prisma`) including `AppConfig`, `Media`, `WeddingPartyMember`, `Attraction`, `RegistryItem`, `Contributor`, `InvitationCode`, `ContentNode`, and `SnapshotVersion`.

### ⚙️ Configuration Changes

- Added central Zod `AppConfigSchema` and environment variable validation schema (`src/env.ts`).

### 🐳 Deployment & Infrastructure Changes

- Containerized setup with `Dockerfile`, `docker-compose.yml`, and `docker-entrypoint.sh`.
