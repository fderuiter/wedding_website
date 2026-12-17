# GitHub Repository Metadata & Label Sync Runbook

This runbook documents how maintainers audit and synchronize GitHub repository metadata (description, topics, Issues, Discussions flags, and the custom social preview image declared via `social_preview_path`) from [`.github/repo-metadata.json`](../.github/repo-metadata.json), synchronize repository labels from [`.github/labels.json`](../.github/labels.json) using [`scripts/sync-github-metadata.sh`](../scripts/sync-github-metadata.sh), and seed curated starter backlog issues for new contributors.

## Why Local `gh` CLI Execution

Repository settings and label updates require repository administration or triage write permissions. Rather than storing a long-lived write-scoped Personal Access Token (PAT) or GitHub App private key in GitHub Actions secrets, maintainers apply metadata and label updates locally with an authenticated `gh` CLI session. Read-only drift checks run automatically on `push` to `main` (when metadata manifests, Issue Forms, or the sync script change), on a weekly schedule, and via manual `workflow_dispatch` in [`.github/workflows/readme-maintenance.yml`](../.github/workflows/readme-maintenance.yml) using `contents: read` permissions.

## Prerequisites

- [GitHub CLI (`gh`)](https://cli.github.com/) authenticated with a maintainer account that has admin access to the target repository (`gh auth status`).
- `jq` installed on `PATH`.

## Usage

### 1. Check for Drift (Read-Only)

Compare live GitHub settings, the live Open Graph social preview (`usesCustomOpenGraphImage` and `openGraphImageUrl` via `gh api graphql`), and live repository labels against `.github/repo-metadata.json` and `.github/labels.json` without making changes. Exits `0` when in sync and `1` when drift is detected:

```bash
./scripts/sync-github-metadata.sh --check --repo fderuiter/wedding_website
```

### 2. Preview Planned Changes (Dry Run)

Print the exact REST API payloads that would be sent to `PATCH /repos/<owner>/<repo>`, `PUT /repos/<owner>/<repo>/topics`, `POST /repos/<owner>/<repo>/labels`, and `PATCH /repos/<owner>/<repo>/labels/<name>`, plus manual upload guidance if `social_preview` drift is detected:

```bash
./scripts/sync-github-metadata.sh --dry-run --repo fderuiter/wedding_website
```

### 3. Apply Metadata & Label Updates (Idempotent)

Apply only the REST settings and labels that differ from the live repository state. Re-running the command after a sync is a safe no-op. If social preview drift is detected, the script prints the manual upload instructions without sending `PATCH` or `PUT` requests for the image:

```bash
./scripts/sync-github-metadata.sh --repo fderuiter/wedding_website
```

You can override either manifest path with `--manifest <path>` or `--labels-manifest <path>`.

### Non-Destructive Label Policy

`scripts/sync-github-metadata.sh` only creates missing labels (`POST`) and updates mismatched names, colors, or descriptions (`PATCH`) declared in [`.github/labels.json`](../.github/labels.json). It **never** sends `DELETE` requests for labels that exist on GitHub but are absent from `.github/labels.json`, so automation and triage labels such as `codex`, `jules`, `loop:needs-human`, and `dependencies` remain intact.

Every label referenced by the YAML Issue Forms in [`.github/ISSUE_TEMPLATE/`](../.github/ISSUE_TEMPLATE) must be declared in `.github/labels.json`. This invariant is enforced locally and in CI by:

```bash
npm run check:issue-templates
```

## Seeding Starter Contributor Issues

Automated issue creation inside CI workflows is intentionally avoided so maintainers curate and own the public backlog manually. After syncing `.github/labels.json`, maintainers can seed 3 to 5 well-scoped starter issues tagged `good first issue` and `help wanted` using `gh issue create`.

Each starter issue should include:
- A clear problem statement and target file(s)
- Concrete acceptance criteria and local verification commands
- A link to [`CONTRIBUTING.md`](../CONTRIBUTING.md)

Example repeatable commands:

```bash
REPO="fderuiter/wedding_website"

# 1. Documentation & Onboarding
gh issue create --repo "$REPO" \
  --title "[Docs]: Add reverse-proxy TLS examples for Caddy and Traefik in DEPLOYMENT.md" \
  --label "good first issue,help wanted,documentation" \
  --body "$(cat <<'EOF'
## Goal
Add concise, copy-pasteable Caddy and Traefik reverse-proxy configuration snippets to `DEPLOYMENT.md` for self-hosters running Docker Compose.

## Acceptance Criteria
- [ ] Add Caddy and Traefik examples forwarding `Host` and `X-Forwarded-Proto` headers to port `3000`.
- [ ] Note `ALLOWED_HOSTS` alignment for custom domains.
- [ ] Pass `npm run check:links`, `npm run check:runbooks`, and `python3 scripts/check-doc-prose.py`.

See [`CONTRIBUTING.md`](https://github.com/fderuiter/wedding_website/blob/main/CONTRIBUTING.md) to get started.
EOF
)"

# 2. Accessibility & UI Polish
gh issue create --repo "$REPO" \
  --title "[A11y/UX]: Add keyboard shortcut hint for closing the registry checkout modal" \
  --label "good first issue,help wanted,accessibility,ui/ux" \
  --body "$(cat <<'EOF'
## Goal
Surface a subtle, accessible keyboard hint (e.g., `Esc` to close) in the registry checkout modal and verify focus returns to the triggering button when dismissed.

## Acceptance Criteria
- [ ] Verify `Esc` closes the modal and restores focus cleanly.
- [ ] Confirm light and dark theme contrast meets WCAG 2.2 AA.
- [ ] Pass `npm test`, `npm run lint`, and `npm run typecheck`.

See [`CONTRIBUTING.md`](https://github.com/fderuiter/wedding_website/blob/main/CONTRIBUTING.md) to get started.
EOF
)"

# 3. Self-Hosting & Deployment Ergonomics
gh issue create --repo "$REPO" \
  --title "[Deploy]: Add healthcheck troubleshooting table to DEPLOYMENT.md" \
  --label "good first issue,help wanted,deployment,documentation" \
  --body "$(cat <<'EOF'
## Goal
Document common `/api/live` and `/api/health` failure modes (database unreachable, missing `ADMIN_PASSWORD` hash, `ALLOWED_HOSTS` mismatch) with remediation steps.

## Acceptance Criteria
- [ ] Add a concise troubleshooting table referencing `npm run preflight:env`.
- [ ] Pass `npm run check:links` and `npm run check:runbooks`.

See [`CONTRIBUTING.md`](https://github.com/fderuiter/wedding_website/blob/main/CONTRIBUTING.md) to get started.
EOF
)"

# 4. Feature Enhancement
gh issue create --repo "$REPO" \
  --title "[Feature]: Allow CSV export of dietary restrictions summary from Admin RSVP view" \
  --label "good first issue,help wanted,enhancement" \
  --body "$(cat <<'EOF'
## Goal
Add a focused dietary summary CSV export option in the Admin RSVP panel so couples can share meal counts with caterers quickly.

## Acceptance Criteria
- [ ] Reuse existing CSV escaping utilities and feature barrel boundaries.
- [ ] Add unit tests covering special characters and empty dietary notes.
- [ ] Pass `npm test`, `npm run typecheck`, `npm run lint`, and `npm run lint:unused`.

See [`CONTRIBUTING.md`](https://github.com/fderuiter/wedding_website/blob/main/CONTRIBUTING.md) to get started.
EOF
)"
```

Verify the seeded backlog is visible publicly:

```bash
gh issue list --repo fderuiter/wedding_website --label "good first issue" --state open
```

## Manual Social Preview Upload

GitHub does not expose a public REST or GraphQL API endpoint to upload or replace a repository social preview image. When `scripts/sync-github-metadata.sh` reports `Drift [social_preview]`, a repository maintainer must upload [`docs/assets/social-preview.png`](assets/social-preview.png) manually:

1. Open [Repository Settings](https://github.com/fderuiter/wedding_website/settings) (`https://github.com/fderuiter/wedding_website/settings`).
2. Under **General** -> **Social preview**, click **Edit** and select **Upload an image...**.
3. Upload `docs/assets/social-preview.png` (1280x640 PNG, under 1 MB).
4. Wait for GitHub to process the uploaded image, then run the verification step below.

### Regenerating `docs/assets/social-preview.png`

The branded 1280x640 social preview artwork is defined in [`docs/assets/social-preview.svg`](assets/social-preview.svg) and rendered to [`docs/assets/social-preview.png`](assets/social-preview.png) by `renderSocialPreviewPng` in [`scripts/capture-readme-assets.ts`](../scripts/capture-readme-assets.ts). After editing `docs/assets/social-preview.svg`, regenerate the PNG locally with:

```bash
npx tsx scripts/capture-readme-assets.ts
```

Commit the updated `docs/assets/social-preview.png` and re-upload it in repository Settings.

## Post-Apply Verification

Confirm that repository metadata, labels, the custom social preview image, and the community health profile match expectations:

```bash
./scripts/sync-github-metadata.sh --check --repo fderuiter/wedding_website
gh api repos/fderuiter/wedding_website --jq '{description, topics, has_issues, has_discussions}'
gh api repos/fderuiter/wedding_website/labels --paginate --jq '.[].name'
gh api graphql -f query='query($owner: String!, $name: String!) { repository(owner: $owner, name: $name) { usesCustomOpenGraphImage openGraphImageUrl } }' -f owner=fderuiter -f name=wedding_website
gh api repos/fderuiter/wedding_website/community/profile --jq '{health_percentage, code_of_conduct: .files.code_of_conduct.name, issue_template: .files.issue_template}'
```

Expected results after merging community health files to `main`, running the sync script, uploading the social preview image, and seeding starter issues:

- `./scripts/sync-github-metadata.sh --check --repo fderuiter/wedding_website` exits `0` with no drift across metadata, labels, or `social_preview`.
- `usesCustomOpenGraphImage` is `true` and `openGraphImageUrl` no longer points to `opengraph.githubassets.com`.
- `health_percentage` equals `100`.
- `has_issues` and `has_discussions` are both `true`.
- `topics` matches `.github/repo-metadata.json` and every label in `.github/labels.json` exists with matching color and description.
- 3 to 5 open starter issues labeled `good first issue` and `help wanted` appear on the Issues tab.
