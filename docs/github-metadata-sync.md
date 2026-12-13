# GitHub Repository Metadata Sync Runbook

This runbook documents how maintainers audit and synchronize GitHub repository metadata (description, topics, Issues, and Discussions flags) from the tracked manifest at [`.github/repo-metadata.json`](../.github/repo-metadata.json) using [`scripts/sync-github-metadata.sh`](../scripts/sync-github-metadata.sh).

## Why Local `gh` CLI Execution

Repository settings updates require repository administration permissions. Rather than storing a long-lived write-scoped Personal Access Token (PAT) or GitHub App private key in GitHub Actions secrets, maintainers apply metadata updates locally with an authenticated `gh` CLI session.

## Prerequisites

- [GitHub CLI (`gh`)](https://cli.github.com/) authenticated with a maintainer account that has admin access to the target repository (`gh auth status`).
- `jq` installed on `PATH`.

## Usage

### 1. Check for Drift (Read-Only)

Compare live GitHub settings against `.github/repo-metadata.json` without making changes. Exits `0` when in sync and `1` when drift is detected:

```bash
./scripts/sync-github-metadata.sh --check --repo fderuiter/wedding_website
```

### 2. Preview Planned Changes (Dry Run)

Print the exact REST API payloads that would be sent to `PATCH /repos/<owner>/<repo>` and `PUT /repos/<owner>/<repo>/topics`:

```bash
./scripts/sync-github-metadata.sh --dry-run --repo fderuiter/wedding_website
```

### 3. Apply Metadata Updates (Idempotent)

Apply only the settings that differ from the live repository state. Re-running the command after a sync is a safe no-op:

```bash
./scripts/sync-github-metadata.sh --repo fderuiter/wedding_website
```

## Post-Apply Verification

Confirm that repository metadata and the community health profile match expectations:

```bash
./scripts/sync-github-metadata.sh --check --repo fderuiter/wedding_website
gh api repos/fderuiter/wedding_website --jq '{description, topics, has_issues, has_discussions}'
gh api repos/fderuiter/wedding_website/community/profile --jq '{health_percentage, code_of_conduct: .files.code_of_conduct.name, issue_template: .files.issue_template}'
```

Expected results after merging community health files to `main` and running the sync script:

- `health_percentage` equals `100`.
- `has_issues` and `has_discussions` are both `true`.
- `topics` matches `.github/repo-metadata.json`.
