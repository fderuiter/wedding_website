# GitHub Repository Metadata & Label Sync Runbook

This runbook documents how maintainers audit and synchronize GitHub repository metadata (description, topics, Issues, Discussions flags, and the custom social preview image declared via `social_preview_path`) from [`.github/repo-metadata.json`](../.github/repo-metadata.json), synchronize repository labels from [`.github/labels.json`](../.github/labels.json), and audit or seed curated starter backlog issues from [`.github/starter-issues.json`](../.github/starter-issues.json) using [`scripts/sync-github-metadata.sh`](../scripts/sync-github-metadata.sh).

## Why Local `gh` CLI Execution

Repository settings, label updates, and starter-issue creation require repository administration or triage write permissions. Rather than storing a long-lived write-scoped Personal Access Token (PAT) or GitHub App private key in GitHub Actions secrets, maintainers apply metadata, label, and starter-issue updates locally with an authenticated `gh` CLI session. In [`.github/workflows/readme-maintenance.yml`](../.github/workflows/readme-maintenance.yml) (with top-level `permissions: {}` and job-level `contents: read`), `check-repo-metadata` runs offline manifest validation (`--validate-only`) on `push` to `main` (when metadata manifests, starter-issue manifests, Issue Forms, or the sync script change) so documentation and manifest updates stay green while live GitHub state awaits manual maintainer sync. On a weekly `schedule` and default manual `workflow_dispatch`, `check-repo-metadata` runs live read-only drift checks (`--check`) in advisory mode, emitting a `::warning::` annotation and writing drift details and remediation steps to `GITHUB_STEP_SUMMARY` while exiting `0`. Dispatching the workflow with `strict_metadata_check: true` fails `check-repo-metadata` on any remaining drift. Live GitHub Release and GHCR multi-platform image parity runs in an independent `check-ghcr-release-parity` job on `schedule` and `workflow_dispatch` so parity audits execute regardless of metadata drift.

## Prerequisites

- [GitHub CLI (`gh`)](https://cli.github.com/) authenticated with a maintainer account that has admin access to the target repository (`gh auth status`).
- `jq` installed on `PATH`.

## Usage

### 1. Validate Manifests Offline

Validate `.github/repo-metadata.json`, `.github/labels.json`, `.github/starter-issues.json`, and `docs/assets/social-preview.png` (JSON syntax, GitHub length/size limits, and label cross-references) offline without calling `gh api`:

```bash
./scripts/sync-github-metadata.sh --validate-only
```

### 2. Check for Drift (Read-Only)

Compare live GitHub settings, the live Open Graph social preview (`usesCustomOpenGraphImage` and `openGraphImageUrl` via `gh api graphql`), live repository labels, and open starter issues (at least 3 open non-PR issues carrying both `good first issue` and `help wanted`) against `.github/repo-metadata.json`, `.github/labels.json`, and `.github/starter-issues.json` without making changes. Exits `0` when in sync and `1` when drift is detected:

```bash
./scripts/sync-github-metadata.sh --check --repo fderuiter/wedding_website
```

### 3. Preview Planned Changes (Dry Run)

Print the exact REST API payloads that would be sent to `PATCH /repos/<owner>/<repo>`, `PUT /repos/<owner>/<repo>/topics`, `POST /repos/<owner>/<repo>/labels`, and `PATCH /repos/<owner>/<repo>/labels/<name>`, plus manual upload guidance if `social_preview` drift is detected. Pass `--seed-starter-issues` to also preview planned `POST /repos/<owner>/<repo>/issues` calls for missing starter issues:

```bash
./scripts/sync-github-metadata.sh --dry-run --repo fderuiter/wedding_website
./scripts/sync-github-metadata.sh --dry-run --seed-starter-issues --repo fderuiter/wedding_website
```

### 4. Apply Metadata & Label Updates (Idempotent)

Apply only the REST settings and labels that differ from the live repository state. Re-running the command after a sync is a safe no-op. If social preview drift is detected, the script prints the manual upload instructions without sending `PATCH` or `PUT` requests for the image:

```bash
./scripts/sync-github-metadata.sh --repo fderuiter/wedding_website
```

You can override any manifest path with `--manifest <path>`, `--labels-manifest <path>`, or `--starter-issues-manifest <path>`.

### Non-Destructive Label Policy

`scripts/sync-github-metadata.sh` only creates missing labels (`POST`) and updates mismatched names, colors, or descriptions (`PATCH`) declared in [`.github/labels.json`](../.github/labels.json). It **never** sends `DELETE` requests for labels that exist on GitHub but are absent from `.github/labels.json`, so automation and triage labels such as `codex`, `jules`, `loop:needs-human`, and `dependencies` remain intact.

Every label referenced by the YAML Issue Forms in [`.github/ISSUE_TEMPLATE/`](../.github/ISSUE_TEMPLATE) must be declared in `.github/labels.json`. This invariant is enforced locally and in CI by:

```bash
npm run check:issue-templates
```

## Seeding Starter Contributor Issues

Automated issue creation inside CI workflows is intentionally avoided so maintainers curate and own the public backlog manually. The curated starter issues live in [`.github/starter-issues.json`](../.github/starter-issues.json), where every entry defines a `title`, `body`, and `labels` declared in [`.github/labels.json`](../.github/labels.json).

Each starter issue in `.github/starter-issues.json` includes:
- A clear problem statement and target file(s)
- Concrete acceptance criteria and local verification commands
- A link to [`CONTRIBUTING.md`](../CONTRIBUTING.md)

Preview missing starter issues without mutating GitHub:

```bash
./scripts/sync-github-metadata.sh --dry-run --seed-starter-issues --repo fderuiter/wedding_website
```

Sync repository metadata, labels, and idempotently create only missing starter issues (checking both open and closed issues by exact title after label sync so completed starter issues are never recreated):

```bash
./scripts/sync-github-metadata.sh --seed-starter-issues --repo fderuiter/wedding_website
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

Expected results after merging community health files to `main`, running `./scripts/sync-github-metadata.sh --seed-starter-issues --repo fderuiter/wedding_website`, and uploading `docs/assets/social-preview.png` at [Repository Settings](https://github.com/fderuiter/wedding_website/settings):

- `./scripts/sync-github-metadata.sh --check --repo fderuiter/wedding_website` exits `0` with no drift across metadata, labels, `social_preview`, or `starter_issues`.
- `usesCustomOpenGraphImage` is `true` and `openGraphImageUrl` no longer points to `opengraph.githubassets.com`.
- `health_percentage` equals `100`.
- `has_issues` and `has_discussions` are both `true`.
- `topics` matches `.github/repo-metadata.json` and every label in `.github/labels.json` exists with matching color and description.
- 3 to 5 open starter issues labeled `good first issue` and `help wanted` appear on the Issues tab.
