#!/usr/bin/env bash
# Idempotently applies or verifies GitHub repository metadata declared in
# `.github/repo-metadata.json` and repository labels declared in
# `.github/labels.json` via the GitHub REST/GraphQL APIs using `gh api`.
#
# Usage:
#   ./scripts/sync-github-metadata.sh [OPTIONS]
#
# Options:
#   --dry-run                  Show planned API changes without modifying GitHub
#   --check                    Verify live GitHub settings and labels match manifests (exit 1 on drift)
#   --repo <owner/repo>        Target repository (defaults to GITHUB_REPOSITORY or `gh repo view`)
#   --manifest <path>          Path to metadata JSON manifest (defaults to .github/repo-metadata.json)
#   --labels-manifest <path>   Path to labels JSON manifest (defaults to .github/labels.json)
#   -h, --help                 Show usage information

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "${SCRIPT_DIR}/.." && pwd)"

MODE="apply"
MANIFEST_PATH="${REPO_ROOT}/.github/repo-metadata.json"
LABELS_MANIFEST_PATH="${REPO_ROOT}/.github/labels.json"
TARGET_REPO="${GITHUB_REPOSITORY:-}"

usage() {
  cat <<'EOF'
Usage: scripts/sync-github-metadata.sh [OPTIONS]

Idempotently syncs or audits GitHub repository description, topics, feature
flags declared in .github/repo-metadata.json, and repository labels declared in
.github/labels.json via `gh api` (without deleting untracked labels).

Options:
  --dry-run                  Print planned REST API changes without writing to GitHub
  --check                    Exit 0 if live GitHub settings and labels match manifests, else exit 1
  --repo <owner/repo>        Override target repository (owner/repo)
  --manifest <path>          Path to metadata JSON manifest (default: .github/repo-metadata.json)
  --labels-manifest <path>   Path to labels JSON manifest (default: .github/labels.json)
  -h, --help                 Display this help message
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
    --labels-manifest)
      if [ "$#" -lt 2 ] || [ -z "${2:-}" ]; then
        echo "Error: --labels-manifest requires a file path argument." >&2
        exit 1
      fi
      LABELS_MANIFEST_PATH="$2"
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
  elif has("social_preview_path") and ((.social_preview_path | type) != "string" or (.social_preview_path | length) == 0) then
    "Manifest \"social_preview_path\" must be a non-empty string."
  else
    empty
  end
' "$MANIFEST_PATH")"

if [ -n "$VALIDATION_ERROR" ]; then
  echo "Error: ${VALIDATION_ERROR}" >&2
  exit 1
fi

SOCIAL_PREVIEW_PATH="$(jq -r 'if has("social_preview_path") then .social_preview_path else empty end' "$MANIFEST_PATH")"
if [ -n "$SOCIAL_PREVIEW_PATH" ]; then
  if [[ "$SOCIAL_PREVIEW_PATH" != *.png ]]; then
    echo "Error: Manifest \"social_preview_path\" must use a .png extension ('${SOCIAL_PREVIEW_PATH}')." >&2
    exit 1
  fi

  if [[ "$SOCIAL_PREVIEW_PATH" = /* ]]; then
    SOCIAL_PREVIEW_FILE="$SOCIAL_PREVIEW_PATH"
  else
    SOCIAL_PREVIEW_FILE="${REPO_ROOT}/${SOCIAL_PREVIEW_PATH}"
  fi

  if [ ! -f "$SOCIAL_PREVIEW_FILE" ]; then
    echo "Error: Social preview image not found at '${SOCIAL_PREVIEW_FILE}' (from social_preview_path='${SOCIAL_PREVIEW_PATH}')." >&2
    exit 1
  fi

  SOCIAL_PREVIEW_SIZE="$(wc -c < "$SOCIAL_PREVIEW_FILE" | tr -d '[:space:]')"
  if [ "$SOCIAL_PREVIEW_SIZE" -gt 1048576 ]; then
    echo "Error: Social preview image '${SOCIAL_PREVIEW_PATH}' exceeds GitHub limit of 1048576 bytes (${SOCIAL_PREVIEW_SIZE} bytes)." >&2
    exit 1
  fi
fi

if [ ! -f "$LABELS_MANIFEST_PATH" ]; then
  echo "Error: Labels manifest not found at '${LABELS_MANIFEST_PATH}'." >&2
  exit 1
fi

if ! jq empty "$LABELS_MANIFEST_PATH" >/dev/null 2>&1; then
  echo "Error: Labels manifest '${LABELS_MANIFEST_PATH}' is not valid JSON." >&2
  exit 1
fi

LABELS_VALIDATION_ERROR="$(jq -r '
  if type != "array" or length == 0 then
    "Labels manifest root must be a non-empty JSON array."
  elif ([.[] | select(type != "object")] | length) > 0 then
    "Labels manifest entries must be JSON objects."
  elif ([.[] | select((.name | type) != "string" or (.name | length) == 0 or (.name | length) > 50)] | length) > 0 then
    "Each label \"name\" must be a non-empty string up to 50 characters."
  elif (([.[] | (.name | ascii_downcase)] | unique | length) != length) then
    "Labels manifest contains duplicate label names (case-insensitive)."
  elif ([.[] | select((.color | type) != "string" or (.color | test("^[0-9a-fA-F]{6}$") | not))] | length) > 0 then
    "Each label \"color\" must be a 6-character hex string without leading \"#\"."
  elif ([.[] | select((.description | type) != "string" or (.description | length) > 100)] | length) > 0 then
    "Each label \"description\" must be a string up to 100 characters."
  else
    empty
  end
' "$LABELS_MANIFEST_PATH")"

if [ -n "$LABELS_VALIDATION_ERROR" ]; then
  echo "Error: ${LABELS_VALIDATION_ERROR}" >&2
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
SOCIAL_PREVIEW_DRIFT=0
LABELS_DRIFT=0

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

if [ -n "$SOCIAL_PREVIEW_PATH" ]; then
  REPO_OWNER="${TARGET_REPO%%/*}"
  REPO_NAME="${TARGET_REPO#*/}"
  # shellcheck disable=SC2016
  GRAPHQL_QUERY='query($owner: String!, $name: String!) { repository(owner: $owner, name: $name) { usesCustomOpenGraphImage openGraphImageUrl } }'

  if ! GRAPHQL_JSON="$(gh api graphql \
    -f "query=${GRAPHQL_QUERY}" \
    -f "owner=${REPO_OWNER}" \
    -f "name=${REPO_NAME}")"; then
    echo "Error: Failed to query repository social preview metadata via 'gh api graphql' for ${TARGET_REPO}." >&2
    exit 1
  fi

  if ! printf '%s' "$GRAPHQL_JSON" | jq -e '(.errors | not) and (.data.repository | type == "object") and (.data.repository.usesCustomOpenGraphImage | type == "boolean")' >/dev/null 2>&1; then
    echo "Error: Unexpected GraphQL response while querying social preview metadata for ${TARGET_REPO}." >&2
    exit 1
  fi

  LIVE_USES_CUSTOM_OG="$(printf '%s' "$GRAPHQL_JSON" | jq -r '.data.repository.usesCustomOpenGraphImage')"
  LIVE_OG_IMAGE_URL="$(printf '%s' "$GRAPHQL_JSON" | jq -r '.data.repository.openGraphImageUrl // ""')"

  if [ "$LIVE_USES_CUSTOM_OG" != "true" ] || [[ "$LIVE_OG_IMAGE_URL" == *"opengraph.githubassets.com"* ]]; then
    SOCIAL_PREVIEW_DRIFT=1
    echo "Drift [social_preview]:"
    echo "  usesCustomOpenGraphImage: ${LIVE_USES_CUSTOM_OG}"
    echo "  openGraphImageUrl:        ${LIVE_OG_IMAGE_URL}"
    echo "  desired_asset:            ${SOCIAL_PREVIEW_PATH}"
  fi
fi

LIVE_LABELS_RAW="$(gh api \
  --paginate \
  --slurp \
  -H "Accept: application/vnd.github+json" \
  -H "X-GitHub-Api-Version: 2022-11-28" \
  "repos/${TARGET_REPO}/labels?per_page=100")"

LIVE_LABELS_JSON="$(printf '%s' "$LIVE_LABELS_RAW" | jq -c 'if (type == "array" and length > 0 and (.[0] | type) == "array") then add else (. // []) end')"

LABEL_ACTIONS_JSON="$(jq -nc \
  --argjson live "$LIVE_LABELS_JSON" \
  --slurpfile desired_wrapped "$LABELS_MANIFEST_PATH" \
  '
  ($desired_wrapped[0]) as $desired |
  ($live | map({key: (.name | ascii_downcase), value: .}) | from_entries) as $live_map |
  [
    $desired[] |
    . as $d |
    ($d.name | ascii_downcase) as $key |
    $live_map[$key] as $l |
    if $l == null then
      {
        action: "create",
        name: $d.name,
        color: ($d.color | ascii_downcase),
        description: $d.description,
        payload: {name: $d.name, color: ($d.color | ascii_downcase), description: $d.description}
      }
    elif ($l.name != $d.name) or (($l.color // "" | ascii_downcase) != ($d.color | ascii_downcase)) or (($l.description // "") != $d.description) then
      {
        action: "update",
        live_name: $l.name,
        encoded_live_name: ($l.name | @uri),
        name: $d.name,
        live_color: ($l.color // "" | ascii_downcase),
        color: ($d.color | ascii_downcase),
        live_description: ($l.description // ""),
        description: $d.description,
        payload: {new_name: $d.name, color: ($d.color | ascii_downcase), description: $d.description}
      }
    else
      empty
    end
  ]
  ')"

LABEL_ACTIONS_COUNT="$(printf '%s' "$LABEL_ACTIONS_JSON" | jq 'length')"
if [ "$LABEL_ACTIONS_COUNT" -gt 0 ]; then
  LABELS_DRIFT=1
  echo "Drift [labels]:"
  printf '%s' "$LABEL_ACTIONS_JSON" | jq -r '
    .[] |
    if .action == "create" then
      "  missing: \(.name) (color=\(.color), description=\(.description))"
    else
      "  update:  \(.live_name) -> \(.name) (color: \(.live_color) -> \(.color), description: \"\(.live_description)\" -> \"\(.description)\")"
    end
  '
fi

if [ "$REPO_SETTINGS_DRIFT" -eq 0 ] && [ "$TOPICS_DRIFT" -eq 0 ] && [ "$SOCIAL_PREVIEW_DRIFT" -eq 0 ] && [ "$LABELS_DRIFT" -eq 0 ]; then
  echo "Repository metadata and labels for ${TARGET_REPO} are already in sync with ${MANIFEST_PATH} and ${LABELS_MANIFEST_PATH}."
  exit 0
fi

if [ "$MODE" = "check" ]; then
  if [ "$SOCIAL_PREVIEW_DRIFT" -eq 1 ]; then
    echo "Metadata drift detected for ${TARGET_REPO} (including social preview). Run scripts/sync-github-metadata.sh locally and upload ${SOCIAL_PREVIEW_PATH} at https://github.com/${TARGET_REPO}/settings." >&2
  else
    echo "Metadata drift detected for ${TARGET_REPO}. Run scripts/sync-github-metadata.sh locally to apply." >&2
  fi
  exit 1
fi

PATCH_PAYLOAD="$(jq -nc \
  --arg description "$DESIRED_DESCRIPTION" \
  --argjson has_issues "$DESIRED_HAS_ISSUES" \
  --argjson has_discussions "$DESIRED_HAS_DISCUSSIONS" \
  '{description: $description, has_issues: $has_issues, has_discussions: $has_discussions}')"

print_social_preview_manual_steps() {
  echo "Manual action required for [social_preview] (GitHub has no public API to upload repository social preview images):"
  echo "  Asset: ${SOCIAL_PREVIEW_PATH}"
  echo "  Upload at: https://github.com/${TARGET_REPO}/settings"
}

if [ "$MODE" = "dry-run" ]; then
  if [ "$REPO_SETTINGS_DRIFT" -eq 1 ] || [ "$TOPICS_DRIFT" -eq 1 ] || [ "$LABELS_DRIFT" -eq 1 ]; then
    echo "[dry-run] Planned GitHub REST API calls for ${TARGET_REPO}:"
    if [ "$REPO_SETTINGS_DRIFT" -eq 1 ]; then
      echo "  PATCH repos/${TARGET_REPO}"
      echo "  Payload: ${PATCH_PAYLOAD}"
    fi
    if [ "$TOPICS_DRIFT" -eq 1 ]; then
      echo "  PUT repos/${TARGET_REPO}/topics"
      echo "  Payload: ${DESIRED_TOPICS_PAYLOAD}"
    fi
    if [ "$LABELS_DRIFT" -eq 1 ]; then
      while IFS= read -r action_row; do
        [ -z "$action_row" ] && continue
        action_type="$(printf '%s' "$action_row" | jq -r '.action')"
        action_payload="$(printf '%s' "$action_row" | jq -c '.payload')"
        if [ "$action_type" = "create" ]; then
          echo "  POST repos/${TARGET_REPO}/labels"
          echo "  Payload: ${action_payload}"
        else
          encoded_name="$(printf '%s' "$action_row" | jq -r '.encoded_live_name')"
          echo "  PATCH repos/${TARGET_REPO}/labels/${encoded_name}"
          echo "  Payload: ${action_payload}"
        fi
      done < <(printf '%s' "$LABEL_ACTIONS_JSON" | jq -c '.[]')
    fi
  fi
  if [ "$SOCIAL_PREVIEW_DRIFT" -eq 1 ]; then
    echo "[dry-run] No REST API call will be sent for social preview."
    print_social_preview_manual_steps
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

if [ "$LABELS_DRIFT" -eq 1 ]; then
  echo "Applying repository labels to ${TARGET_REPO} (untracked labels will be preserved)..."
  while IFS= read -r action_row; do
    [ -z "$action_row" ] && continue
    action_type="$(printf '%s' "$action_row" | jq -r '.action')"
    action_payload="$(printf '%s' "$action_row" | jq -c '.payload')"
    if [ "$action_type" = "create" ]; then
      printf '%s' "$action_payload" | gh api \
        --method POST \
        -H "Accept: application/vnd.github+json" \
        -H "X-GitHub-Api-Version: 2022-11-28" \
        "repos/${TARGET_REPO}/labels" \
        --input - >/dev/null
    else
      encoded_name="$(printf '%s' "$action_row" | jq -r '.encoded_live_name')"
      printf '%s' "$action_payload" | gh api \
        --method PATCH \
        -H "Accept: application/vnd.github+json" \
        -H "X-GitHub-Api-Version: 2022-11-28" \
        "repos/${TARGET_REPO}/labels/${encoded_name}" \
        --input - >/dev/null
    fi
  done < <(printf '%s' "$LABEL_ACTIONS_JSON" | jq -c '.[]')
fi

if [ "$SOCIAL_PREVIEW_DRIFT" -eq 1 ]; then
  print_social_preview_manual_steps
fi

if [ "$REPO_SETTINGS_DRIFT" -eq 1 ] || [ "$TOPICS_DRIFT" -eq 1 ] || [ "$LABELS_DRIFT" -eq 1 ]; then
  echo "Successfully synced GitHub repository metadata and labels for ${TARGET_REPO}."
fi
