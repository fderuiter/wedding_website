#!/usr/bin/env bash
# Verifies live parity between the version declared in package.json,
# the GHCR image reference in docker-compose.ghcr.yml, the latest GitHub Release
# (including its attached docker-compose.ghcr.yml asset), and anonymous
# multi-platform (linux/amd64 + linux/arm64) GHCR manifests for :v<version>
# and the default compose tag (:latest).
#
# Environment variable overrides (primarily for local HTTP mock testing):
#   PARITY_REPO_ROOT         Directory containing package.json and docker-compose.ghcr.yml
#   TARGET_REPO              GitHub repository in owner/repo form (defaults to GHCR image repo)
#   GITHUB_API_URL           GitHub REST API base URL (default: https://api.github.com)
#   GITHUB_RELEASES_API_URL  Full releases endpoint URL override
#   GHCR_TOKEN_BASE_URL      GHCR token service base URL (default: https://ghcr.io)
#   GHCR_REGISTRY_BASE_URL   GHCR registry v2 base URL (default: https://ghcr.io)
#   GH_TOKEN / GITHUB_TOKEN  Optional bearer token for GitHub Releases API requests only

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="${PARITY_REPO_ROOT:-$(cd "${SCRIPT_DIR}/.." && pwd)}"
PACKAGE_JSON_PATH="${REPO_ROOT}/package.json"
COMPOSE_GHCR_PATH="${REPO_ROOT}/docker-compose.ghcr.yml"

GITHUB_API_URL="${GITHUB_API_URL:-https://api.github.com}"
GHCR_TOKEN_BASE_URL="${GHCR_TOKEN_BASE_URL:-https://ghcr.io}"
GHCR_REGISTRY_BASE_URL="${GHCR_REGISTRY_BASE_URL:-https://ghcr.io}"

CONNECT_TIMEOUT_SECONDS=5
MAX_TIME_SECONDS=15

for required_cmd in curl jq; do
  if ! command -v "$required_cmd" >/dev/null 2>&1; then
    echo "Error: required command '${required_cmd}' is not installed or not on PATH." >&2
    exit 1
  fi
done

if [ ! -f "$PACKAGE_JSON_PATH" ]; then
  echo "Error: package.json not found at '${PACKAGE_JSON_PATH}'." >&2
  exit 1
fi

if [ ! -f "$COMPOSE_GHCR_PATH" ]; then
  echo "Error: docker-compose.ghcr.yml not found at '${COMPOSE_GHCR_PATH}'." >&2
  exit 1
fi

PKG_VERSION="$(jq -r '.version // empty' "$PACKAGE_JSON_PATH" 2>/dev/null || true)"
if [ -z "$PKG_VERSION" ]; then
  echo "Error: package.json at '${PACKAGE_JSON_PATH}' is missing a non-empty \"version\" field." >&2
  exit 1
fi

if [[ ! "$PKG_VERSION" =~ ^[0-9]+\.[0-9]+\.[0-9]+([+-][0-9A-Za-z.-]+)?$ ]]; then
  echo "Error: package.json version '${PKG_VERSION}' is not a valid SemVer string." >&2
  exit 1
fi

EXPECTED_TAG="v${PKG_VERSION}"

# Extract GHCR image references from docker-compose.ghcr.yml (e.g. migration and app services).
IMAGE_REPO=""
IMAGE_RAW_REF=""
DEFAULT_TAG=""
IMAGE_COUNT=0

while IFS= read -r raw_line; do
  if [[ "$raw_line" =~ ^[[:space:]]*image:[[:space:]]*(.+)$ ]]; then
    raw_ref="${BASH_REMATCH[1]}"
    raw_ref="$(printf '%s' "$raw_ref" | sed -E 's/[[:space:]]+#.*$//; s/[[:space:]]+$//')"
    raw_ref="${raw_ref#\"}"
    raw_ref="${raw_ref%\"}"
    raw_ref="${raw_ref#\'}"
    raw_ref="${raw_ref%\'}"

    if [[ "$raw_ref" != ghcr.io/* ]]; then
      echo "Error: docker-compose.ghcr.yml contains non-GHCR image reference '${raw_ref}'." >&2
      exit 1
    fi

    without_registry="${raw_ref#ghcr.io/}"
    parsed_repo=""
    parsed_default_tag=""

    if [[ "$without_registry" =~ ^([A-Za-z0-9._-]+/[A-Za-z0-9._-]+)\$\{[A-Za-z_][A-Za-z0-9_]*:\?[^}]+\}$ ]]; then
      parsed_repo="${BASH_REMATCH[1]}"
      parsed_default_tag="latest"
    elif [[ "$without_registry" =~ ^([A-Za-z0-9._-]+/[A-Za-z0-9._-]+)@(sha256:[a-f0-9]{64})$ ]]; then
      parsed_repo="${BASH_REMATCH[1]}"
      parsed_default_tag="${BASH_REMATCH[2]}"
    elif [[ "$without_registry" =~ ^([A-Za-z0-9._-]+/[A-Za-z0-9._-]+):(.+)$ ]]; then
      parsed_repo="${BASH_REMATCH[1]}"
      parsed_tag_expr="${BASH_REMATCH[2]}"
      if [[ "$parsed_tag_expr" =~ ^\$\{[A-Za-z_][A-Za-z0-9_]*:-([^}]+)\}$ ]]; then
        parsed_default_tag="${BASH_REMATCH[1]}"
      else
        parsed_default_tag="$parsed_tag_expr"
      fi
    else
      echo "Error: docker-compose.ghcr.yml image reference '${raw_ref}' is missing a valid tag, digest, or fail-closed variable reference." >&2
      exit 1
    fi

    if [ -z "$parsed_repo" ] || [ -z "$parsed_default_tag" ]; then
      echo "Error: failed to parse GHCR repository or reference from '${raw_ref}'." >&2
      exit 1
    fi

    if [ -z "$IMAGE_REPO" ]; then
      IMAGE_REPO="$parsed_repo"
      IMAGE_RAW_REF="$raw_ref"
      DEFAULT_TAG="$parsed_default_tag"
    elif [ "$IMAGE_REPO" != "$parsed_repo" ] || [ "$IMAGE_RAW_REF" != "$raw_ref" ]; then
      echo "Error: docker-compose.ghcr.yml services disagree on GHCR image reference ('${IMAGE_RAW_REF}' vs '${raw_ref}')." >&2
      exit 1
    fi

    IMAGE_COUNT=$((IMAGE_COUNT + 1))
  fi
done < "$COMPOSE_GHCR_PATH"

if [ "$IMAGE_COUNT" -eq 0 ] || [ -z "$IMAGE_REPO" ]; then
  echo "Error: no GHCR image references found in '${COMPOSE_GHCR_PATH}'." >&2
  exit 1
fi

IMAGE_REPO_LOWER="$(printf '%s' "$IMAGE_REPO" | tr '[:upper:]' '[:lower:]')"
TARGET_REPO="${TARGET_REPO:-$IMAGE_REPO}"
RELEASES_URL="${GITHUB_RELEASES_API_URL:-${GITHUB_API_URL%/}/repos/${TARGET_REPO}/releases?per_page=5}"

TMP_DIR="$(mktemp -d "${RUNNER_TEMP:-/tmp}/ghcr-release-parity.XXXXXX")"
trap 'rm -rf "${TMP_DIR}"' EXIT

# 1. Verify GitHub Releases API shows v<version> as the latest release with docker-compose.ghcr.yml attached.
RELEASES_BODY="${TMP_DIR}/releases.json"
RELEASES_ERR="${TMP_DIR}/releases.err"

release_curl_args=(
  -sS
  --connect-timeout "$CONNECT_TIMEOUT_SECONDS"
  --max-time "$MAX_TIME_SECONDS"
  -o "$RELEASES_BODY"
  -w '%{http_code}'
  -H 'Accept: application/vnd.github+json'
  -H 'X-GitHub-Api-Version: 2022-11-28'
)

API_TOKEN="${GH_TOKEN:-${GITHUB_TOKEN:-}}"
if [ -n "$API_TOKEN" ]; then
  release_curl_args+=(-H "Authorization: Bearer ${API_TOKEN}")
fi

set +e
RELEASES_HTTP_STATUS="$(curl "${release_curl_args[@]}" "$RELEASES_URL" 2>"$RELEASES_ERR")"
RELEASES_CURL_EXIT=$?
set -e

if [ "$RELEASES_CURL_EXIT" -ne 0 ]; then
  curl_err_detail="$(tr '\n' ' ' < "$RELEASES_ERR" | sed 's/[[:space:]]\+/ /g; s/^ //; s/ $//')"
  echo "Error: GitHub Releases API request to '${RELEASES_URL}' failed or timed out (curl exit ${RELEASES_CURL_EXIT}: ${curl_err_detail}). Check network connectivity or retry." >&2
  exit 1
fi

if [ "$RELEASES_HTTP_STATUS" != "200" ]; then
  echo "Error: GitHub Releases API request to '${RELEASES_URL}' returned HTTP ${RELEASES_HTTP_STATUS} (expected 200)." >&2
  exit 1
fi

if ! jq -e 'type == "array"' "$RELEASES_BODY" >/dev/null 2>&1; then
  echo "Error: GitHub Releases API response from '${RELEASES_URL}' is not a valid JSON array." >&2
  exit 1
fi

LATEST_RELEASE_TAG="$(jq -r '[.[] | select((.draft // false | not) and (.prerelease // false | not))] | .[0].tag_name // empty' "$RELEASES_BODY")"
if [ -z "$LATEST_RELEASE_TAG" ]; then
  echo "Error: No published stable GitHub Release found for '${TARGET_REPO}' (expected latest release '${EXPECTED_TAG}'). Push annotated tag '${EXPECTED_TAG}' on origin/main to trigger release workflows." >&2
  exit 1
fi

if [ "$LATEST_RELEASE_TAG" != "$EXPECTED_TAG" ]; then
  echo "Error: Latest GitHub Release for '${TARGET_REPO}' is '${LATEST_RELEASE_TAG}', expected '${EXPECTED_TAG}' (from package.json). Create and push annotated tag '${EXPECTED_TAG}' on origin/main and wait for publish-artifact.yml and release.yml to complete." >&2
  exit 1
fi

if ! jq -e --arg expected_tag "$EXPECTED_TAG" '
  ([.[] | select((.draft // false | not) and (.prerelease // false | not))] | .[0]) as $latest
  | ($latest.tag_name == $expected_tag)
  and (($latest.assets // []) | any(.name == "docker-compose.ghcr.yml"))
' "$RELEASES_BODY" >/dev/null 2>&1; then
  echo "Error: GitHub Release '${EXPECTED_TAG}' for '${TARGET_REPO}' is missing the required 'docker-compose.ghcr.yml' release asset. Verify .github/workflows/release.yml completed successfully." >&2
  exit 1
fi

echo "Verified GitHub Release ${EXPECTED_TAG} for ${TARGET_REPO} (latest stable release with docker-compose.ghcr.yml asset)."

# 2. Obtain an anonymous GHCR pull token.
TOKEN_URL="${GHCR_TOKEN_BASE_URL%/}/token?scope=repository:${IMAGE_REPO_LOWER}:pull"
TOKEN_BODY="${TMP_DIR}/token.json"
TOKEN_ERR="${TMP_DIR}/token.err"

set +e
TOKEN_HTTP_STATUS="$(curl -sS \
  --connect-timeout "$CONNECT_TIMEOUT_SECONDS" \
  --max-time "$MAX_TIME_SECONDS" \
  -o "$TOKEN_BODY" \
  -w '%{http_code}' \
  "$TOKEN_URL" 2>"$TOKEN_ERR")"
TOKEN_CURL_EXIT=$?
set -e

if [ "$TOKEN_CURL_EXIT" -ne 0 ]; then
  curl_err_detail="$(tr '\n' ' ' < "$TOKEN_ERR" | sed 's/[[:space:]]\+/ /g; s/^ //; s/ $//')"
  echo "Error: Anonymous GHCR token request to '${TOKEN_URL}' failed or timed out (curl exit ${TOKEN_CURL_EXIT}: ${curl_err_detail}). Check network connectivity or retry." >&2
  exit 1
fi

if [ "$TOKEN_HTTP_STATUS" != "200" ]; then
  echo "Error: Anonymous GHCR token request to '${TOKEN_URL}' returned HTTP ${TOKEN_HTTP_STATUS} (expected 200)." >&2
  exit 1
fi

ANON_TOKEN="$(jq -r '.token // empty' "$TOKEN_BODY" 2>/dev/null || true)"
if [ -z "$ANON_TOKEN" ]; then
  echo "Error: Failed to obtain anonymous GHCR pull token for '${IMAGE_REPO_LOWER}' from '${TOKEN_URL}'." >&2
  exit 1
fi

# 3. Verify anonymous multi-platform GHCR manifests for :v<version> and default compose tag (:latest).
verify_anonymous_manifest() {
  local ref_tag="$1"
  local ref_display=""
  local safe_ref_name="${ref_tag//:/-}"
  if [[ "$ref_tag" == sha256:* ]]; then
    ref_display="ghcr.io/${IMAGE_REPO_LOWER}@${ref_tag}"
  else
    ref_display="ghcr.io/${IMAGE_REPO_LOWER}:${ref_tag}"
  fi
  local manifest_url="${GHCR_REGISTRY_BASE_URL%/}/v2/${IMAGE_REPO_LOWER}/manifests/${ref_tag}"
  local manifest_body="${TMP_DIR}/manifest-${safe_ref_name}.json"
  local manifest_err="${TMP_DIR}/manifest-${safe_ref_name}.err"
  local http_status=""
  local curl_exit=0

  set +e
  http_status="$(curl -sS \
    --connect-timeout "$CONNECT_TIMEOUT_SECONDS" \
    --max-time "$MAX_TIME_SECONDS" \
    -o "$manifest_body" \
    -w '%{http_code}' \
    -H "Authorization: Bearer ${ANON_TOKEN}" \
    -H 'Accept: application/vnd.oci.image.index.v1+json, application/vnd.docker.distribution.manifest.list.v2+json' \
    "$manifest_url" 2>"$manifest_err")"
  curl_exit=$?
  set -e

  if [ "$curl_exit" -ne 0 ]; then
    local curl_err_detail
    curl_err_detail="$(tr '\n' ' ' < "$manifest_err" | sed 's/[[:space:]]\+/ /g; s/^ //; s/ $//')"
    echo "Error: Anonymous GHCR manifest request for '${ref_display}' failed or timed out (curl exit ${curl_exit}: ${curl_err_detail}). Check network connectivity or retry." >&2
    exit 1
  fi

  if [ "$http_status" != "200" ]; then
    echo "Error: Anonymous GHCR manifest check for '${ref_display}' returned HTTP ${http_status} (expected 200). Ensure tag '${EXPECTED_TAG}' has been published and GHCR package visibility is set to Public." >&2
    exit 1
  fi

  if ! jq -e '
    (.manifests | type == "array") and
    ([.manifests[] | select(.platform.os == "linux" and .platform.architecture == "amd64")] | length > 0) and
    ([.manifests[] | select(.platform.os == "linux" and .platform.architecture == "arm64")] | length > 0)
  ' "$manifest_body" >/dev/null 2>&1; then
    echo "Error: Anonymous GHCR manifest for '${ref_display}' is not a valid linux/amd64 + linux/arm64 multi-platform OCI index." >&2
    exit 1
  fi

  echo "Verified anonymous pullability for ${ref_display} (HTTP 200, multi-platform OCI index)."
}

verify_anonymous_manifest "$EXPECTED_TAG"
if [ "$DEFAULT_TAG" != "$EXPECTED_TAG" ]; then
  verify_anonymous_manifest "$DEFAULT_TAG"
fi

echo "GHCR and GitHub Release parity verified for ${TARGET_REPO} (${EXPECTED_TAG} and ${DEFAULT_TAG})."
