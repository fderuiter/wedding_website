# GitHub Repository Metadata Sync Runbook

This runbook documents how maintainers audit and synchronize GitHub repository metadata (description, topics, Issues, Discussions flags, and the custom social preview image declared via `social_preview_path`) from the tracked manifest at [`.github/repo-metadata.json`](../.github/repo-metadata.json) using [`scripts/sync-github-metadata.sh`](../scripts/sync-github-metadata.sh).

## Why Local `gh` CLI Execution

Repository settings updates require repository administration permissions. Rather than storing a long-lived write-scoped Personal Access Token (PAT) or GitHub App private key in GitHub Actions secrets, maintainers apply metadata updates locally with an authenticated `gh` CLI session. Read-only drift checks run automatically on a weekly schedule and via manual `workflow_dispatch` in [`.github/workflows/readme-maintenance.yml`](../.github/workflows/readme-maintenance.yml) using `contents: read` permissions.

## Prerequisites

- [GitHub CLI (`gh`)](https://cli.github.com/) authenticated with a maintainer account that has admin access to the target repository (`gh auth status`).
- `jq` installed on `PATH`.

## Usage

### 1. Check for Drift (Read-Only)

Compare live GitHub settings and the live Open Graph social preview (`usesCustomOpenGraphImage` and `openGraphImageUrl` via `gh api graphql`) against `.github/repo-metadata.json` without making changes. Exits `0` when in sync and `1` when drift is detected:

```bash
./scripts/sync-github-metadata.sh --check --repo fderuiter/wedding_website
```

### 2. Preview Planned Changes (Dry Run)

Print the exact REST API payloads that would be sent to `PATCH /repos/<owner>/<repo>` and `PUT /repos/<owner>/<repo>/topics`, plus manual upload guidance if `social_preview` drift is detected:

```bash
./scripts/sync-github-metadata.sh --dry-run --repo fderuiter/wedding_website
```

### 3. Apply Metadata Updates (Idempotent)

Apply only the REST settings that differ from the live repository state. Re-running the command after a sync is a safe no-op. If social preview drift is detected, the script prints the manual upload instructions without sending `PATCH` or `PUT` requests for the image:

```bash
./scripts/sync-github-metadata.sh --repo fderuiter/wedding_website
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

Confirm that repository metadata, the custom social preview image, and the community health profile match expectations:

```bash
./scripts/sync-github-metadata.sh --check --repo fderuiter/wedding_website
gh api repos/fderuiter/wedding_website --jq '{description, topics, has_issues, has_discussions}'
gh api graphql -f query='query($owner: String!, $name: String!) { repository(owner: $owner, name: $name) { usesCustomOpenGraphImage openGraphImageUrl } }' -f owner=fderuiter -f name=wedding_website
gh api repos/fderuiter/wedding_website/community/profile --jq '{health_percentage, code_of_conduct: .files.code_of_conduct.name, issue_template: .files.issue_template}'
```

Expected results after merging community health files to `main`, running the sync script, and uploading the social preview image:

- `./scripts/sync-github-metadata.sh --check --repo fderuiter/wedding_website` exits `0` with no `Drift [social_preview]` warning.
- `usesCustomOpenGraphImage` is `true` and `openGraphImageUrl` no longer points to `opengraph.githubassets.com`.
- `health_percentage` equals `100`.
- `has_issues` and `has_discussions` are both `true`.
- `topics` matches `.github/repo-metadata.json`.
