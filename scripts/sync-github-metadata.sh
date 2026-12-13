#!/usr/bin/env bash
# Idempotently applies or verifies GitHub repository metadata declared in
# `.github/repo-metadata.json` via the GitHub REST API using `gh api`.
#
# Usage:
#   ./scripts/sync-github-metadata.sh [OPTIONS]
#
# Options:
#   --dry-run             Show planned API changes without modifying GitHub
#   --check               Verify live GitHub settings match manifest (exit 1 on drift)
#   --repo <owner/repo>   Target repository (defaults to GITHUB_REPOSITORY or `gh repo view`)
#   --manifest <path>     Path to metadata JSON manifest (defaults to .github/repo-metadata.json)
#   -h, --help            Show usage information

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "${SCRIPT_DIR}/.." && pwd)"

MODE="apply"
MANIFEST_PATH="${REPO_ROOT}/.github/repo-metadata.json"
TARGET_REPO="${GITHUB_REPOSITORY:-}"

usage() {
  cat <<'EOF'
Usage: scripts/sync-github-metadata.sh [OPTIONS]

Idempotently syncs or audits GitHub repository description, topics, and feature
flags declared in .github/repo-metadata.json via `gh api`.

Options:
  --dry-run             Print planned REST API changes without writing to GitHub
  --check               Exit 0 if live GitHub settings match manifest, else exit 1
  --repo <owner/repo>   Override target repository (owner/repo)
  --manifest <path>     Path to JSON manifest (default: .github/repo-metadata.json)
  -h, --help            Display this help message
EOF
}

while [ "$#" -gt 0 ]; do
  case "$1" in
    --dry-run)
      if [ "$MODE" = "check" ]; then
        echo "Error: --dry-run and --check cannot be combined." >&2
        exit 1
      fi
      MODE="dry-run"
      shift
      ;;
    --check)
      if [ "$MODE" = "dry-run" ]; then
        echo "Error: --dry-run and --check cannot be combined." >&2
        exit 1
      fi
      MODE="check"
      shift
      ;;
    --repo)
      if [ "$#" -lt 2 ] || [ -z "${2:-}" ]; then
        echo "Error: --repo requires an <owner/repo> argument." >&2
        exit 1
      fi
      TARGET_REPO="$2"
      shift 2
      ;;
    --manifest)
      if [ "$#" -lt 2 ] || [ -z "${2:-}" ]; then
        echo "Error: --manifest requires a file path argument." >&2
        exit 1
      fi
      MANIFEST_PATH="$2"
      shift 2
      ;;
    -h|--help)
      usage
      exit 0
      ;;
    *)
      echo "Error: Unknown option '$1'." >&2
      usage >&2
      exit 1
      ;;
  esac
done

for required_cmd in gh jq; do
  if ! command -v "$required_cmd" >/dev/null 2>&1; then
    echo "Error: Required command '${required_cmd}' is not installed or not on PATH." >&2
    exit 1
  fi
done

if [ ! -f "$MANIFEST_PATH" ]; then
  echo "Error: Metadata manifest not found at '${MANIFEST_PATH}'." >&2
  exit 1
fi

if ! jq empty "$MANIFEST_PATH" >/dev/null 2>&1; then
  echo "Error: Metadata manifest '${MANIFEST_PATH}' is not valid JSON." >&2
  exit 1
fi

# Validate manifest schema and GitHub limits before making any network calls.
VALIDATION_ERROR="$(jq -r '
  if type != "object" then
    "Manifest root must be a JSON object."
  elif (.description | type) != "string" or (.description | length) == 0 then
    "Manifest \"description\" must be a non-empty string."
  elif (.description | length) > 350 then
    "Manifest \"description\" exceeds GitHub limit of 350 characters (\(.description | length))."
  elif (.topics | type) != "array" or (.topics | length) == 0 then
    "Manifest \"topics\" must be a non-empty array of strings."
  elif (.topics | length) > 20 then
    "Manifest \"topics\" exceeds GitHub limit of 20 topics (\(.topics | length))."
  elif ([.topics[] | select(type != "string" or (test("^[a-z0-9][a-z0-9-]{0,49}$") | not))] | length) > 0 then
    "Manifest \"topics\" must contain only lowercase hyphenated slugs (1-50 chars, matching ^[a-z0-9][a-z0-9-]{0,49}$)."
  elif ((.topics | unique | length) != (.topics | length)) then
    "Manifest \"topics\" contains duplicate entries."
  elif (.has_issues | type) != "boolean" then
    "Manifest \"has_issues\" must be a boolean."
  elif (.has_discussions | type) != "boolean" then
    "Manifest \"has_discussions\" must be a boolean."
  else
    empty
  end
' "$MANIFEST_PATH")"

if [ -n "$VALIDATION_ERROR" ]; then
  echo "Error: ${VALIDATION_ERROR}" >&2
  exit 1
fi

if [ -z "$TARGET_REPO" ]; then
  TARGET_REPO="$(gh repo view --json nameWithOwner -q .nameWithOwner 2>/dev/null || true)"
fi

if [[ ! "$TARGET_REPO" =~ ^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$ ]]; then
  echo "Error: Could not resolve a valid <owner/repo> target. Pass --repo <owner/repo> or set GITHUB_REPOSITORY." >&2
  exit 1
fi

DESIRED_DESCRIPTION="$(jq -r '.description' "$MANIFEST_PATH")"
DESIRED_HAS_ISSUES="$(jq -r '.has_issues' "$MANIFEST_PATH")"
DESIRED_HAS_DISCUSSIONS="$(jq -r '.has_discussions' "$MANIFEST_PATH")"
DESIRED_TOPICS_SORTED="$(jq -c '.topics | sort' "$MANIFEST_PATH")"
DESIRED_TOPICS_PAYLOAD="$(jq -c '{names: .topics}' "$MANIFEST_PATH")"

LIVE_JSON="$(gh api \
  -H "Accept: application/vnd.github+json" \
  -H "X-GitHub-Api-Version: 2022-11-28" \
  "repos/${TARGET_REPO}")"

LIVE_DESCRIPTION="$(printf '%s' "$LIVE_JSON" | jq -r '.description // ""')"
LIVE_HAS_ISSUES="$(printf '%s' "$LIVE_JSON" | jq -r '.has_issues')"
LIVE_HAS_DISCUSSIONS="$(printf '%s' "$LIVE_JSON" | jq -r '.has_discussions')"
LIVE_TOPICS_SORTED="$(printf '%s' "$LIVE_JSON" | jq -c '(.topics // []) | sort')"

REPO_SETTINGS_DRIFT=0
TOPICS_DRIFT=0

if [ "$LIVE_DESCRIPTION" != "$DESIRED_DESCRIPTION" ]; then
  REPO_SETTINGS_DRIFT=1
  echo "Drift [description]:"
  echo "  live:    ${LIVE_DESCRIPTION}"
  echo "  desired: ${DESIRED_DESCRIPTION}"
fi

if [ "$LIVE_HAS_ISSUES" != "$DESIRED_HAS_ISSUES" ]; then
  REPO_SETTINGS_DRIFT=1
  echo "Drift [has_issues]: live=${LIVE_HAS_ISSUES} desired=${DESIRED_HAS_ISSUES}"
fi

if [ "$LIVE_HAS_DISCUSSIONS" != "$DESIRED_HAS_DISCUSSIONS" ]; then
  REPO_SETTINGS_DRIFT=1
  echo "Drift [has_discussions]: live=${LIVE_HAS_DISCUSSIONS} desired=${DESIRED_HAS_DISCUSSIONS}"
fi

if [ "$LIVE_TOPICS_SORTED" != "$DESIRED_TOPICS_SORTED" ]; then
  TOPICS_DRIFT=1
  echo "Drift [topics]:"
  echo "  live:    ${LIVE_TOPICS_SORTED}"
  echo "  desired: ${DESIRED_TOPICS_SORTED}"
fi

if [ "$REPO_SETTINGS_DRIFT" -eq 0 ] && [ "$TOPICS_DRIFT" -eq 0 ]; then
  echo "Repository metadata for ${TARGET_REPO} is already in sync with ${MANIFEST_PATH}."
  exit 0
fi

if [ "$MODE" = "check" ]; then
  echo "Metadata drift detected for ${TARGET_REPO}. Run scripts/sync-github-metadata.sh locally to apply." >&2
  exit 1
fi

PATCH_PAYLOAD="$(jq -nc \
  --arg description "$DESIRED_DESCRIPTION" \
  --argjson has_issues "$DESIRED_HAS_ISSUES" \
  --argjson has_discussions "$DESIRED_HAS_DISCUSSIONS" \
  '{description: $description, has_issues: $has_issues, has_discussions: $has_discussions}')"

if [ "$MODE" = "dry-run" ]; then
  echo "[dry-run] Planned GitHub REST API calls for ${TARGET_REPO}:"
  if [ "$REPO_SETTINGS_DRIFT" -eq 1 ]; then
    echo "  PATCH repos/${TARGET_REPO}"
    echo "  Payload: ${PATCH_PAYLOAD}"
  fi
  if [ "$TOPICS_DRIFT" -eq 1 ]; then
    echo "  PUT repos/${TARGET_REPO}/topics"
    echo "  Payload: ${DESIRED_TOPICS_PAYLOAD}"
  fi
  exit 0
fi

if [ "$REPO_SETTINGS_DRIFT" -eq 1 ]; then
  echo "Applying repository settings (description, has_issues, has_discussions) to ${TARGET_REPO}..."
  printf '%s' "$PATCH_PAYLOAD" | gh api \
    --method PATCH \
    -H "Accept: application/vnd.github+json" \
    -H "X-GitHub-Api-Version: 2022-11-28" \
    "repos/${TARGET_REPO}" \
    --input - >/dev/null
fi

if [ "$TOPICS_DRIFT" -eq 1 ]; then
  echo "Applying repository topics to ${TARGET_REPO}..."
  printf '%s' "$DESIRED_TOPICS_PAYLOAD" | gh api \
    --method PUT \
    -H "Accept: application/vnd.github+json" \
    -H "X-GitHub-Api-Version: 2022-11-28" \
    "repos/${TARGET_REPO}/topics" \
    --input - >/dev/null
fi

echo "Successfully synced GitHub repository metadata for ${TARGET_REPO}."
