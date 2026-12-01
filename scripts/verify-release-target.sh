#!/usr/bin/env bash
# Verifies that a target release commit or immutable v* release tag is eligible
# for database migration or deployment across release workflows.
#
# Enforced invariants:
#   1. Fetches `+refs/heads/main:refs/remotes/origin/main` and
#      `+refs/tags/v*:refs/tags/v*` from `origin` using explicit `GH_TOKEN` /
#      `GITHUB_TOKEN` HTTP basic auth headers (compatible with
#      `persist-credentials: false`).
#   2. Resolves `--release-tag <v*>` (if supplied) from `refs/tags/<v*>` and
#      verifies `--target-sha` is a valid 40-character commit SHA in git history.
#   3. Verifies `target_sha` descends from `refs/remotes/origin/main`
#      (`git merge-base --is-ancestor`), OR (when `--require-main-ancestry` is
#      not set) matches a `refs/tags/v*` maintenance release with valid OIDC
#      build provenance signed by `<repo>/.github/workflows/publish-artifact.yml`.
#   4. Rejects unmerged branches and unmerged `v*` tags that fail `origin/main`
#      ancestry without valid `publish-artifact.yml` OIDC provenance.
#   5. Requires a completed passing `ci.yml` workflow run (`event` in `push` or
#      `workflow_dispatch`, non-null `head_repository` matching
#      `GITHUB_REPOSITORY` case-insensitively, paginated with
#      `exclude_pull_requests=true&per_page=100`, and latest completed run by
#      `updated_at` descending having `conclusion == "success"`) for
#      `target_sha` on `GITHUB_REPOSITORY` (unless `--skip-ci-check` is
#      explicitly passed by a downstream job whose upstream gate already
#      verified `ci.yml`). Supports `--ci-only` and `--poll-ci` modes so
#      read-only preflight jobs share a single trusted CI verification gate.
#
# Output format on stdout (pipe-delimited):
#   <target_sha>|<verification_source>|<matched_tag>|<verified_ci_run_id>

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

TARGET_SHA=""
RELEASE_TAG=""
IMAGE_DIGEST=""
IMAGE_URI=""
REQUIRE_MAIN_ANCESTRY="false"
SKIP_CI_CHECK="false"
CI_ONLY="false"
POLL_CI="false"

while [ "$#" -gt 0 ]; do
  case "$1" in
    --target-sha)
      TARGET_SHA="${2:-}"
      shift 2
      ;;
    --release-tag)
      RELEASE_TAG="${2:-}"
      shift 2
      ;;
    --image-digest)
      IMAGE_DIGEST="${2:-}"
      shift 2
      ;;
    --image-uri)
      IMAGE_URI="${2:-}"
      shift 2
      ;;
    --require-main-ancestry)
      REQUIRE_MAIN_ANCESTRY="true"
      shift 1
      ;;
    --skip-ci-check)
      SKIP_CI_CHECK="true"
      shift 1
      ;;
    --ci-only)
      CI_ONLY="true"
      shift 1
      ;;
    --poll-ci)
      POLL_CI="true"
      shift 1
      ;;
    *)
      echo "::error::Unknown option '$1' passed to verify-release-target.sh" >&2
      exit 1
      ;;
  esac
done

if [ "$CI_ONLY" = "true" ] && [ "$POLL_CI" = "true" ]; then
  echo "::error::--ci-only and --poll-ci are mutually exclusive." >&2
  exit 1
fi

if [ "$SKIP_CI_CHECK" = "true" ] && { [ "$CI_ONLY" = "true" ] || [ "$POLL_CI" = "true" ]; }; then
  echo "::error::--skip-ci-check cannot be combined with --ci-only or --poll-ci." >&2
  exit 1
fi

if [ -n "$RELEASE_TAG" ]; then
  if [[ "${RELEASE_TAG,,}" == "latest" ]]; then
    echo "::error::Unpinned 'latest' release tag is forbidden. Provide an immutable v* release tag or 40-character commit SHA." >&2
    exit 1
  fi
  if [[ ! "$RELEASE_TAG" =~ ^v[0-9][a-zA-Z0-9_.+-]*$ ]]; then
    echo "::error::Invalid release tag '${RELEASE_TAG}'. Must match ^v[0-9][a-zA-Z0-9_.+-]*$." >&2
    exit 1
  fi
fi

if [ -n "$TARGET_SHA" ]; then
  if [[ ! "$TARGET_SHA" =~ ^[a-fA-F0-9]{40}$ ]]; then
    echo "::error::Invalid target commit SHA '${TARGET_SHA}'. Must be a 40-character hexadecimal commit SHA." >&2
    exit 1
  fi
  TARGET_SHA=$(printf '%s' "$TARGET_SHA" | tr '[:upper:]' '[:lower:]')
fi

if { [ "$CI_ONLY" = "true" ] || [ "$POLL_CI" = "true" ]; } && [ -z "$TARGET_SHA" ]; then
  echo "::error::verify-release-target.sh --ci-only / --poll-ci requires --target-sha <40-hex>." >&2
  exit 1
fi

if [ -z "$TARGET_SHA" ] && [ -z "$RELEASE_TAG" ]; then
  echo "::error::verify-release-target.sh requires --target-sha <40-hex> and/or --release-tag <v*>." >&2
  exit 1
fi

if [ -n "$IMAGE_DIGEST" ] && [[ ! "$IMAGE_DIGEST" =~ ^sha256:[a-f0-9]{64}$ ]]; then
  echo "::error::Invalid image digest '${IMAGE_DIGEST}'. Must match ^sha256:[a-f0-9]{64}$." >&2
  exit 1
fi

EFFECTIVE_GIT_TOKEN="${GH_TOKEN:-${GITHUB_TOKEN:-}}"
MATCHED_TAG=""
VERIFICATION_SOURCE=""

if [ "$CI_ONLY" = "true" ] || [ "$POLL_CI" = "true" ]; then
  if [ "$POLL_CI" = "true" ]; then
    VERIFICATION_SOURCE="poll-ci"
  else
    VERIFICATION_SOURCE="ci-only"
  fi
else
  GIT_AUTH_ARGS=()
  ORIGIN_URL=$(git remote get-url origin 2>/dev/null || true)
  if [ -n "$EFFECTIVE_GIT_TOKEN" ] && [[ "$ORIGIN_URL" =~ ^https?://[^/]+ ]]; then
    ORIGIN_SERVER="${BASH_REMATCH[0]}"
    BASIC_TOKEN=$(printf 'x-access-token:%s' "$EFFECTIVE_GIT_TOKEN" | base64 | tr -d '\r\n')
    GIT_AUTH_ARGS=(-c "http.${ORIGIN_SERVER}/.extraheader=AUTHORIZATION: basic ${BASIC_TOKEN}")
  fi

  if git remote get-url origin >/dev/null 2>&1; then
    if [ "$(git rev-parse --is-shallow-repository 2>/dev/null || echo false)" = "true" ]; then
      git "${GIT_AUTH_ARGS[@]}" fetch --unshallow --no-tags origin \
        "+refs/heads/main:refs/remotes/origin/main" \
        "+refs/tags/v*:refs/tags/v*"
    else
      git "${GIT_AUTH_ARGS[@]}" fetch --no-tags origin \
        "+refs/heads/main:refs/remotes/origin/main" \
        "+refs/tags/v*:refs/tags/v*"
    fi
  fi

  if ! git show-ref --verify --quiet refs/remotes/origin/main; then
    echo "::error::Missing refs/remotes/origin/main reference required to verify main branch ancestry." >&2
    exit 1
  fi

  if [ -n "$RELEASE_TAG" ]; then
    TAG_COMMIT_SHA=$(git rev-parse --verify "refs/tags/${RELEASE_TAG}^{commit}" 2>/dev/null | tr '[:upper:]' '[:lower:]' || true)
    if [[ ! "$TAG_COMMIT_SHA" =~ ^[a-f0-9]{40}$ ]] && [[ "$RELEASE_TAG" == *_* ]]; then
      MATCHED_PLUS_TAG=""
      MATCHED_PLUS_COUNT=0
      while IFS= read -r existing_v_tag; do
        [ -z "$existing_v_tag" ] && continue
        if [ "${existing_v_tag//+/_}" = "$RELEASE_TAG" ]; then
          MATCHED_PLUS_TAG="$existing_v_tag"
          MATCHED_PLUS_COUNT=$((MATCHED_PLUS_COUNT + 1))
        fi
      done < <(git tag --list 'v*' 2>/dev/null || true)
      if [ "$MATCHED_PLUS_COUNT" -eq 1 ] && [ -n "$MATCHED_PLUS_TAG" ]; then
        RELEASE_TAG="$MATCHED_PLUS_TAG"
        TAG_COMMIT_SHA=$(git rev-parse --verify "refs/tags/${RELEASE_TAG}^{commit}" 2>/dev/null | tr '[:upper:]' '[:lower:]' || true)
      fi
    fi
    if [[ ! "$TAG_COMMIT_SHA" =~ ^[a-f0-9]{40}$ ]]; then
      echo "::error::Failed to resolve release tag '${RELEASE_TAG}' to a repository commit SHA." >&2
      exit 1
    fi
    if [ -n "$TARGET_SHA" ] && [ "$TARGET_SHA" != "$TAG_COMMIT_SHA" ]; then
      echo "::error::Commit mismatch: target SHA '${TARGET_SHA}' does not match release tag '${RELEASE_TAG}' (${TAG_COMMIT_SHA})." >&2
      exit 1
    fi
    TARGET_SHA="$TAG_COMMIT_SHA"
    MATCHED_TAG="$RELEASE_TAG"
  fi

  if ! git cat-file -e "${TARGET_SHA}^{commit}" 2>/dev/null; then
    if git remote get-url origin >/dev/null 2>&1; then
      git "${GIT_AUTH_ARGS[@]}" fetch --no-tags origin "$TARGET_SHA" 2>/dev/null || true
    fi
  fi

  if ! git cat-file -e "${TARGET_SHA}^{commit}" 2>/dev/null; then
    echo "::error::Commit '${TARGET_SHA}' does not exist in repository history." >&2
    exit 1
  fi

  if git merge-base --is-ancestor "$TARGET_SHA" refs/remotes/origin/main; then
    VERIFICATION_SOURCE="origin-main"
  else
    if [ "$REQUIRE_MAIN_ANCESTRY" = "true" ]; then
      echo "::error::Target commit '${TARGET_SHA}' is not an ancestor of origin/main." >&2
      exit 1
    fi

    CANDIDATE_TAGS=()
    if [ -n "$RELEASE_TAG" ]; then
      CANDIDATE_TAGS+=("$RELEASE_TAG")
    else
      while IFS= read -r tag_name; do
        [ -z "$tag_name" ] && continue
        if [[ "$tag_name" =~ ^v[0-9][a-zA-Z0-9_.+-]*$ ]]; then
          CANDIDATE_TAGS+=("$tag_name")
        fi
      done < <(git tag --list 'v*' --points-at "$TARGET_SHA" 2>/dev/null || true)
    fi

    if [ "${#CANDIDATE_TAGS[@]}" -eq 0 ]; then
      echo "::error::Target commit '${TARGET_SHA}' is not an ancestor of origin/main and has no v* maintenance release tag." >&2
      exit 1
    fi

    RESOLVED_REPO="${GITHUB_REPOSITORY:-}"
    RESOLVED_OWNER="${REPO_OWNER:-}"
    if [ -z "$RESOLVED_OWNER" ] && [[ "$RESOLVED_REPO" == */* ]]; then
      RESOLVED_OWNER="${RESOLVED_REPO%%/*}"
    fi
    RESOLVED_SIGNER="${SIGNER_WORKFLOW:-}"
    if [ -z "$RESOLVED_SIGNER" ] && [ -n "$RESOLVED_REPO" ]; then
      RESOLVED_SIGNER="${RESOLVED_REPO}/.github/workflows/publish-artifact.yml"
    fi
    REPO_LOWER=$(printf '%s' "$RESOLVED_REPO" | tr '[:upper:]' '[:lower:]')

    SCOPED_DOCKER_CONFIG=""
    if [ -n "$EFFECTIVE_GIT_TOKEN" ] && [ -n "${GITHUB_ACTOR_LOGIN:-}" ] && command -v docker >/dev/null 2>&1; then
      SCOPED_DOCKER_CONFIG=$(mktemp -d "${RUNNER_TEMP:-${TMPDIR:-/tmp}}/docker-config-XXXXXX")
      chmod 700 "$SCOPED_DOCKER_CONFIG"
      export DOCKER_CONFIG="$SCOPED_DOCKER_CONFIG"
      trap 'rm -rf "${SCOPED_DOCKER_CONFIG:-}"' EXIT
      printf '%s\n' "$EFFECTIVE_GIT_TOKEN" | docker login ghcr.io -u "$GITHUB_ACTOR_LOGIN" --password-stdin >/dev/null 2>&1 || true
    fi

    VERIFIED_MAINTENANCE_TAG=""
    if [ -n "$RESOLVED_OWNER" ] && [ -n "$RESOLVED_SIGNER" ] && command -v gh >/dev/null 2>&1; then
      for candidate_tag in "${CANDIDATE_TAGS[@]}"; do
        ATTEST_URI="$IMAGE_URI"
        if [ -z "$ATTEST_URI" ] && [ -n "$IMAGE_DIGEST" ] && [ -n "$REPO_LOWER" ]; then
          ATTEST_URI="ghcr.io/${REPO_LOWER}@${IMAGE_DIGEST}"
        fi
        if [ -z "$ATTEST_URI" ] && [ -n "$REPO_LOWER" ]; then
          TAG_IMAGE_URI="ghcr.io/${REPO_LOWER}:${candidate_tag//+/_}"
          if command -v docker >/dev/null 2>&1; then
            RESOLVED_TAG_DIGEST=$(docker buildx imagetools inspect --format '{{.Manifest.Digest}}' "$TAG_IMAGE_URI" 2>/dev/null | tr -d '[:space:]' || true)
            if [[ "$RESOLVED_TAG_DIGEST" =~ ^sha256:[a-f0-9]{64}$ ]]; then
              ATTEST_URI="ghcr.io/${REPO_LOWER}@${RESOLVED_TAG_DIGEST}"
            fi
          fi
          if [ -z "$ATTEST_URI" ]; then
            ATTEST_URI="$TAG_IMAGE_URI"
          fi
        fi

        if [ -z "$ATTEST_URI" ]; then
          continue
        fi

        ATTESTATION_JSON=$(GH_TOKEN="$EFFECTIVE_GIT_TOKEN" gh attestation verify "oci://${ATTEST_URI}" \
          --owner "$RESOLVED_OWNER" \
          --signer-workflow "$RESOLVED_SIGNER" \
          --source-ref "refs/tags/${candidate_tag}" \
          --format json 2>/dev/null || true)
        if [ -z "${ATTESTATION_JSON//[[:space:]]/}" ]; then
          continue
        fi

        RAW_MANIFEST_JSON=""
        if command -v docker >/dev/null 2>&1; then
          RAW_MANIFEST_JSON=$(docker buildx imagetools inspect --raw "$ATTEST_URI" 2>/dev/null || true)
        fi

        if ! PROVENANCE_ROW=$(ATTESTATION_JSON="$ATTESTATION_JSON" RAW_MANIFEST_JSON="$RAW_MANIFEST_JSON" bash "${SCRIPT_DIR}/resolve-oci-provenance.sh" --image-label "$ATTEST_URI"); then
          echo "::error::Conflicting OCI/SLSA provenance metadata on '${ATTEST_URI}' for maintenance tag '${candidate_tag}'." >&2
          exit 1
        fi
        IFS='|' read -r ATTESTED_REVISION _ _ _ <<< "$PROVENANCE_ROW"
        if [ -n "$ATTESTED_REVISION" ] && [ "${ATTESTED_REVISION,,}" = "$TARGET_SHA" ]; then
          VERIFIED_MAINTENANCE_TAG="$candidate_tag"
          break
        fi
      done
    fi

    if [ -z "$VERIFIED_MAINTENANCE_TAG" ]; then
      echo "::error::Target commit '${TARGET_SHA}' is not an ancestor of origin/main and lacks valid OIDC provenance signed by '${RESOLVED_SIGNER:-publish-artifact.yml}'." >&2
      exit 1
    fi

    VERIFICATION_SOURCE="maintenance-tag"
    MATCHED_TAG="$VERIFIED_MAINTENANCE_TAG"
  fi
fi

fetch_trusted_ci_runs() {
  local query_extra="$1"
  local page=1
  local max_pages=50
  local accumulated='[]'
  local seen_ids=","

  while [ "$page" -le "$max_pages" ]; do
    local page_json=""
    if ! page_json=$(curl -fsSL --connect-timeout 5 --max-time 15 \
      -H "Accept: application/vnd.github+json" \
      -H "X-GitHub-Api-Version: 2022-11-28" \
      -H "Authorization: Bearer ${EFFECTIVE_GIT_TOKEN}" \
      "${API_BASE}/repos/${GITHUB_REPOSITORY}/actions/workflows/ci.yml/runs?head_sha=${TARGET_SHA}&exclude_pull_requests=true&per_page=100&page=${page}${query_extra}"); then
      echo "::error::Failed to query ci.yml workflow runs for commit '${TARGET_SHA}' in '${GITHUB_REPOSITORY}' (page ${page})." >&2
      return 1
    fi

    local raw_count
    raw_count=$(printf '%s' "$page_json" | jq -r '(.workflow_runs // []) | length')

    local page_trusted
    page_trusted=$(printf '%s' "$page_json" | jq -c \
      --arg sha "$TARGET_SHA" \
      --arg repo "$GITHUB_REPOSITORY" '
      [
        .workflow_runs[]?
        | select((.head_sha // "" | ascii_downcase) == ($sha | ascii_downcase))
        | select(.event == "push" or .event == "workflow_dispatch")
        | select(.head_repository != null and ((.head_repository.full_name // "" | ascii_downcase) == ($repo | ascii_downcase)))
      ]
    ')

    accumulated=$(jq -cn --argjson acc "$accumulated" --argjson cur "$page_trusted" '
      ($acc + $cur) | unique_by(.id)
    ')

    local page_ids new_id_found="false"
    page_ids=$(printf '%s' "$page_json" | jq -r '[.workflow_runs[]? | (.id | tostring)] | join(",")')
    if [ -n "$page_ids" ]; then
      local run_id
      IFS=',' read -r -a page_id_arr <<< "$page_ids"
      for run_id in "${page_id_arr[@]}"; do
        [ -z "$run_id" ] && continue
        case "$seen_ids" in
          *",${run_id},"*) ;;
          *)
            seen_ids="${seen_ids}${run_id},"
            new_id_found="true"
            ;;
        esac
      done
    fi

    if [ "${raw_count:-0}" -lt 100 ] || [ "$new_id_found" != "true" ]; then
      break
    fi
    page=$((page + 1))
  done

  printf '%s' "$accumulated"
}

VERIFIED_CI_RUN_ID=""
if [ "$SKIP_CI_CHECK" = "true" ]; then
  VERIFIED_CI_RUN_ID="skipped"
else
  if [ -z "$EFFECTIVE_GIT_TOKEN" ] || [ -z "${GITHUB_REPOSITORY:-}" ]; then
    echo "::error::Missing GH_TOKEN/GITHUB_TOKEN or GITHUB_REPOSITORY required to verify passing ci.yml workflow run for '${TARGET_SHA}'." >&2
    exit 1
  fi

  API_BASE="${GITHUB_API_URL:-https://api.github.com}"

  if [ "$POLL_CI" = "true" ]; then
    MAX_TIMEOUT="${CI_POLL_TIMEOUT_SECONDS:-2400}"
    POLL_INTERVAL="${CI_POLL_INTERVAL_SECONDS:-15}"
    if [ "${EVENT_NAME:-}" = "push" ]; then
      INITIAL_GRACE="${CI_INITIAL_GRACE_SECONDS:-30}"
    else
      INITIAL_GRACE="${CI_INITIAL_GRACE_SECONDS:-0}"
    fi

    START_TIME=$(date +%s)
    OBSERVED_ACTIVE_IDS=""

    while true; do
      NOW=$(date +%s)
      ELAPSED=$((NOW - START_TIME))

      MATCHED_RUNS=$(fetch_trusted_ci_runs "")
      TOTAL_COUNT=$(printf '%s' "$MATCHED_RUNS" | jq 'length')
      ACTIVE_IDS=$(printf '%s' "$MATCHED_RUNS" | jq -r '[.[] | select(.status != "completed") | (.id | tostring)] | join(",")')

      if [ -n "$ACTIVE_IDS" ]; then
        IFS=',' read -r -a CURRENT_ACTIVE <<< "$ACTIVE_IDS"
        for run_id in "${CURRENT_ACTIVE[@]}"; do
          [ -z "$run_id" ] && continue
          case ",${OBSERVED_ACTIVE_IDS}," in
            *",${run_id},"*) ;;
            *) OBSERVED_ACTIVE_IDS="${OBSERVED_ACTIVE_IDS:+${OBSERVED_ACTIVE_IDS},}${run_id}" ;;
          esac
        done

        if [ "$ELAPSED" -ge "$MAX_TIMEOUT" ]; then
          echo "::error::Timed out after ${MAX_TIMEOUT}s waiting for active ci.yml run(s) [${ACTIVE_IDS}] for commit '${TARGET_SHA}'." >&2
          exit 1
        fi

        echo "Waiting for active ci.yml run(s) [${ACTIVE_IDS}] on commit ${TARGET_SHA} (elapsed: ${ELAPSED}s)..." >&2
        sleep "$POLL_INTERVAL"
        continue
      fi

      if [ "$TOTAL_COUNT" -eq 0 ] && [ "$ELAPSED" -lt "$INITIAL_GRACE" ]; then
        echo "No trusted ci.yml workflow runs registered yet for pushed commit ${TARGET_SHA}; retrying in ${POLL_INTERVAL}s (elapsed: ${ELAPSED}s)..." >&2
        sleep "$POLL_INTERVAL"
        continue
      fi

      if [ -n "$OBSERVED_ACTIVE_IDS" ]; then
        FAILED_ACTIVE_ID=$(printf '%s' "$MATCHED_RUNS" | jq -r \
          --arg ids ",${OBSERVED_ACTIVE_IDS}," '
          [
            .[]
            | select(.status == "completed" and .conclusion != "success")
            | ("," + (.id | tostring) + ",") as $needle
            | select($ids | contains($needle))
            | (.id | tostring)
          ][0] // empty
        ')
        if [ -n "$FAILED_ACTIVE_ID" ]; then
          echo "::error::Active ci.yml workflow run(s) [${OBSERVED_ACTIVE_IDS}] for commit '${TARGET_SHA}' completed without success. Blocking artifact build and provenance signing." >&2
          exit 1
        fi
      fi

      SORTED_COMPLETED=$(printf '%s' "$MATCHED_RUNS" | jq -c '
        [.[] | select(.status == "completed")]
        | sort_by([(.updated_at // ""), (.id // 0)])
        | reverse
      ')
      COMPLETED_COUNT=$(printf '%s' "$SORTED_COMPLETED" | jq 'length')
      if [ "${COMPLETED_COUNT:-0}" -eq 0 ]; then
        echo "::error::No completed successful ci.yml workflow run found for commit '${TARGET_SHA}' in '${GITHUB_REPOSITORY}'." >&2
        exit 1
      fi

      LATEST_CONCLUSION=$(printf '%s' "$SORTED_COMPLETED" | jq -r '.[0].conclusion // "unknown"')
      LATEST_RUN_ID=$(printf '%s' "$SORTED_COMPLETED" | jq -r '.[0].id | tostring')
      if [ "$LATEST_CONCLUSION" != "success" ]; then
        echo "::error::Latest completed trusted ci.yml workflow run (ID: ${LATEST_RUN_ID}, conclusion: ${LATEST_CONCLUSION}) for commit '${TARGET_SHA}' in '${GITHUB_REPOSITORY}' completed without success." >&2
        exit 1
      fi

      VERIFIED_CI_RUN_ID="$LATEST_RUN_ID"
      echo "Verified passing ci.yml run (ID: ${VERIFIED_CI_RUN_ID}) for commit ${TARGET_SHA}." >&2
      if [ -n "${GITHUB_STEP_SUMMARY:-}" ]; then
        {
          echo "### 🟢 Pre-Publish CI Verification Gate"
          echo "- **Target Commit SHA:** \`${TARGET_SHA}\`"
          echo "- **Verified CI Run ID:** \`${VERIFIED_CI_RUN_ID}\`"
          echo "- **CI Status:** \`VERIFIED\`"
        } >> "$GITHUB_STEP_SUMMARY"
      fi
      break
    done
  else
    MATCHED_RUNS=$(fetch_trusted_ci_runs "&status=completed")
    SORTED_COMPLETED=$(printf '%s' "$MATCHED_RUNS" | jq -c '
      [.[] | select(.status == "completed")]
      | sort_by([(.updated_at // ""), (.id // 0)])
      | reverse
    ')
    COMPLETED_COUNT=$(printf '%s' "$SORTED_COMPLETED" | jq 'length')
    if [ "${COMPLETED_COUNT:-0}" -eq 0 ]; then
      echo "::error::No completed successful ci.yml workflow run found for commit '${TARGET_SHA}' in '${GITHUB_REPOSITORY}'." >&2
      exit 1
    fi

    LATEST_CONCLUSION=$(printf '%s' "$SORTED_COMPLETED" | jq -r '.[0].conclusion // "unknown"')
    LATEST_RUN_ID=$(printf '%s' "$SORTED_COMPLETED" | jq -r '.[0].id | tostring')
    if [ "$LATEST_CONCLUSION" != "success" ]; then
      echo "::error::Latest completed trusted ci.yml workflow run (ID: ${LATEST_RUN_ID}, conclusion: ${LATEST_CONCLUSION}) for commit '${TARGET_SHA}' in '${GITHUB_REPOSITORY}' completed without success (no completed successful ci.yml workflow run at latest status)." >&2
      exit 1
    fi

    VERIFIED_CI_RUN_ID="$LATEST_RUN_ID"
  fi
fi

printf '%s|%s|%s|%s\n' "$TARGET_SHA" "$VERIFICATION_SOURCE" "$MATCHED_TAG" "$VERIFIED_CI_RUN_ID"
