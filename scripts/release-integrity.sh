#!/usr/bin/env bash
set -euo pipefail

export LC_ALL=C

validate_relpath() {
  local rel="$1"
  if [ -z "$rel" ]; then
    echo "::error::Checksum manifest entry path cannot be empty." >&2
    return 1
  fi
  if [[ "$rel" == /* ]] || [[ "$rel" == "." ]] || [[ "$rel" == ".." ]] ||
     [[ "$rel" == *"../"* ]] || [[ "$rel" == *"/.." ]] || [[ "$rel" == *"//"* ]] ||
     [[ "$rel" == *$'\r'* ]] || [[ "$rel" == *$'\n'* ]]; then
    echo "::error::Unsafe or non-normalized relative path '${rel}' in checksum manifest." >&2
    return 1
  fi
  return 0
}

resolve_abs_dir() {
  local dir="$1"
  if [ -z "$dir" ] || [ -L "$dir" ] || [ ! -d "$dir" ]; then
    echo "::error::Target directory '${dir}' is missing or is a symbolic link." >&2
    return 1
  fi
  (cd "$dir" && pwd -P)
}

resolve_abs_file_target() {
  local file_path="$1"
  local parent_dir base_name abs_parent
  parent_dir=$(dirname -- "$file_path")
  base_name=$(basename -- "$file_path")
  if [ -z "$base_name" ] || [ "$base_name" = "." ] || [ "$base_name" = ".." ]; then
    echo "::error::Invalid manifest file path '${file_path}'." >&2
    return 1
  fi
  mkdir -p -- "$parent_dir"
  abs_parent=$(resolve_abs_dir "$parent_dir") || return 1
  printf '%s/%s\n' "$abs_parent" "$base_name"
}

assert_no_symlinks_in_tree() {
  local abs_dir="$1"
  local found_link=""
  found_link=$(find "$abs_dir" -type l -print -quit 2>/dev/null || true)
  if [ -n "$found_link" ]; then
    echo "::error::Symbolic link '${found_link}' is forbidden inside integrity-verified directory '${abs_dir}'." >&2
    return 1
  fi
  return 0
}

cmd_verify_spdx() {
  if [ "$#" -lt 1 ]; then
    echo "::error::Usage: $0 verify-spdx <spdx-file> [<spdx-file>...]" >&2
    exit 1
  fi

  local spdx_file
  for spdx_file in "$@"; do
    if [ -L "$spdx_file" ] || [ ! -f "$spdx_file" ] || [ ! -s "$spdx_file" ]; then
      echo "::error::Missing, empty, or symlinked SPDX JSON SBOM '${spdx_file}'." >&2
      exit 1
    fi
    if ! jq -e '
      type == "object" and
      (.spdxVersion | type == "string" and length > 0) and
      (.packages | type == "array" and length > 0)
    ' "$spdx_file" >/dev/null 2>&1; then
      echo "::error::Invalid SPDX JSON SBOM '${spdx_file}': must declare a non-empty .spdxVersion string and a non-empty .packages array." >&2
      exit 1
    fi
  done
}

cmd_generate_sums() {
  local dir=""
  local output=""
  local files=()

  while [ "$#" -gt 0 ]; do
    case "$1" in
      --dir)
        dir="${2:-}"
        shift 2
        ;;
      --output)
        output="${2:-}"
        shift 2
        ;;
      --)
        shift
        while [ "$#" -gt 0 ]; do
          files+=("$1")
          shift
        done
        ;;
      -*)
        echo "::error::Unknown option '$1' for generate-sums." >&2
        exit 1
        ;;
      *)
        files+=("$1")
        shift
        ;;
    esac
  done

  if [ -z "$dir" ] || [ -z "$output" ] || [ "${#files[@]}" -eq 0 ]; then
    echo "::error::Usage: $0 generate-sums --dir <dir> --output <manifest> <relfile> [<relfile>...]" >&2
    exit 1
  fi

  local abs_dir abs_output tmp_manifest rel target
  abs_dir=$(resolve_abs_dir "$dir")
  abs_output=$(resolve_abs_file_target "$output")
  if [ -L "$abs_output" ]; then
    echo "::error::Refusing to write checksum manifest through symlink '${abs_output}'." >&2
    exit 1
  fi

  local sorted_files=()
  while IFS= read -r rel; do
    [ -z "$rel" ] && continue
    sorted_files+=("$rel")
  done < <(printf '%s\n' "${files[@]}" | LC_ALL=C sort -u)

  if [ "${#sorted_files[@]}" -ne "${#files[@]}" ]; then
    echo "::error::Duplicate or empty relative file paths passed to generate-sums." >&2
    exit 1
  fi

  for rel in "${sorted_files[@]}"; do
    validate_relpath "$rel"
    target="${abs_dir}/${rel}"
    if [ -L "$target" ] || [ ! -f "$target" ]; then
      echo "::error::Missing or symlinked target file '${target}' for SHA-256 manifest generation." >&2
      exit 1
    fi
  done

  tmp_manifest=$(mktemp "${abs_output}.tmp.XXXXXX")
  trap 'rm -f -- "${tmp_manifest:-}"' EXIT

  (
    cd "$abs_dir"
    sha256sum -- "${sorted_files[@]}"
  ) > "$tmp_manifest"

  if [ ! -s "$tmp_manifest" ]; then
    echo "::error::Generated empty SHA-256 manifest for '${abs_dir}'." >&2
    exit 1
  fi

  chmod 0644 "$tmp_manifest"
  mv -f -- "$tmp_manifest" "$abs_output"
  trap - EXIT
}

cmd_verify_sums() {
  local dir=""
  local manifest=""
  local expected_files=()

  while [ "$#" -gt 0 ]; do
    case "$1" in
      --dir)
        dir="${2:-}"
        shift 2
        ;;
      --manifest)
        manifest="${2:-}"
        shift 2
        ;;
      --)
        shift
        while [ "$#" -gt 0 ]; do
          expected_files+=("$1")
          shift
        done
        ;;
      -*)
        echo "::error::Unknown option '$1' for verify-sums." >&2
        exit 1
        ;;
      *)
        expected_files+=("$1")
        shift
        ;;
    esac
  done

  if [ -z "$dir" ] || [ -z "$manifest" ]; then
    echo "::error::Usage: $0 verify-sums --dir <dir> --manifest <manifest> [<expected-relfile>...]" >&2
    exit 1
  fi

  local abs_dir abs_manifest parent_dir base_name
  abs_dir=$(resolve_abs_dir "$dir")
  if [ -L "$manifest" ] || [ ! -f "$manifest" ] || [ ! -s "$manifest" ]; then
    echo "::error::Missing, empty, or symlinked SHA-256 manifest '${manifest}'." >&2
    exit 1
  fi
  parent_dir=$(dirname -- "$manifest")
  base_name=$(basename -- "$manifest")
  abs_manifest="$(resolve_abs_dir "$parent_dir")/${base_name}"

  local line rel target line_count=0
  local manifest_paths=()
  while IFS= read -r line || [ -n "$line" ]; do
    line_count=$((line_count + 1))
    if [[ "$line" == *$'\r'* ]] || [[ ! "$line" =~ ^[a-f0-9]{64}\ \ (.+)$ ]]; then
      echo "::error::Malformed SHA-256 manifest line ${line_count} in '${manifest}'." >&2
      exit 1
    fi
    rel="${BASH_REMATCH[1]}"
    validate_relpath "$rel"
    target="${abs_dir}/${rel}"
    if [ -L "$target" ]; then
      echo "::error::Symbolic link target '${target}' is forbidden in SHA-256 verification." >&2
      exit 1
    fi
    manifest_paths+=("$rel")
  done < "$abs_manifest"

  if [ "$line_count" -eq 0 ]; then
    echo "::error::SHA-256 manifest '${manifest}' contains zero entries." >&2
    exit 1
  fi

  local unique_count
  unique_count=$(printf '%s\n' "${manifest_paths[@]}" | LC_ALL=C sort -u | wc -l | tr -d '[:space:]')
  if [ "$unique_count" -ne "${#manifest_paths[@]}" ]; then
    echo "::error::Duplicate file paths detected in SHA-256 manifest '${manifest}'." >&2
    exit 1
  fi

  if [ "${#expected_files[@]}" -gt 0 ]; then
    local expected_sorted actual_sorted
    expected_sorted=$(printf '%s\n' "${expected_files[@]}" | LC_ALL=C sort -u)
    actual_sorted=$(printf '%s\n' "${manifest_paths[@]}" | LC_ALL=C sort -u)
    if [ "$expected_sorted" != "$actual_sorted" ]; then
      echo "::error::SHA-256 manifest '${manifest}' entries do not match expected file set." >&2
      exit 1
    fi
  fi

  if ! (cd "$abs_dir" && sha256sum --check --strict "$abs_manifest" >/dev/null); then
    echo "::error::SHA-256 checksum verification failed for '${manifest}' in '${abs_dir}'." >&2
    exit 1
  fi
}

cmd_generate_tree_sums() {
  local dir="${1:-}"
  local output="${2:-}"
  if [ -z "$dir" ]; then
    echo "::error::Usage: $0 generate-tree-sums <dir> [<manifest>]" >&2
    exit 1
  fi

  local abs_dir abs_output manifest_rel=""
  abs_dir=$(resolve_abs_dir "$dir")
  assert_no_symlinks_in_tree "$abs_dir"

  if [ -z "$output" ]; then
    output="${abs_dir}/SHA256SUMS"
  fi
  abs_output=$(resolve_abs_file_target "$output")
  if [ -L "$abs_output" ]; then
    echo "::error::Refusing to write tree SHA-256 manifest through symlink '${abs_output}'." >&2
    exit 1
  fi
  if [[ "$abs_output" == "${abs_dir}/"* ]]; then
    manifest_rel="${abs_output#"${abs_dir}/"}"
  fi

  local tree_files=()
  local entry rel
  while IFS= read -r -d '' entry; do
    rel="${entry#./}"
    if [ -n "$manifest_rel" ] && [ "$rel" = "$manifest_rel" ]; then
      continue
    fi
    validate_relpath "$rel"
    tree_files+=("$rel")
  done < <(cd "$abs_dir" && find . -type f -print0 | LC_ALL=C sort -z)

  if [ "${#tree_files[@]}" -eq 0 ]; then
    echo "::error::Directory '${abs_dir}' contains zero regular files to checksum." >&2
    exit 1
  fi

  local tmp_manifest
  tmp_manifest=$(mktemp "${abs_output}.tmp.XXXXXX")
  trap 'rm -f -- "${tmp_manifest:-}"' EXIT

  (
    cd "$abs_dir"
    printf '%s\0' "${tree_files[@]}" | xargs -0 sha256sum --
  ) > "$tmp_manifest"

  if [ ! -s "$tmp_manifest" ]; then
    echo "::error::Generated empty tree SHA-256 manifest for '${abs_dir}'." >&2
    exit 1
  fi

  chmod 0644 "$tmp_manifest"
  mv -f -- "$tmp_manifest" "$abs_output"
  trap - EXIT
}

cmd_verify_tree_sums() {
  local dir="${1:-}"
  local manifest="${2:-}"
  if [ -z "$dir" ]; then
    echo "::error::Usage: $0 verify-tree-sums <dir> [<manifest>]" >&2
    exit 1
  fi

  local abs_dir abs_manifest parent_dir base_name manifest_rel=""
  abs_dir=$(resolve_abs_dir "$dir")
  assert_no_symlinks_in_tree "$abs_dir"

  if [ -z "$manifest" ]; then
    manifest="${abs_dir}/SHA256SUMS"
  fi
  if [ -L "$manifest" ] || [ ! -f "$manifest" ] || [ ! -s "$manifest" ]; then
    echo "::error::Missing, empty, or symlinked tree SHA-256 manifest '${manifest}'." >&2
    exit 1
  fi
  parent_dir=$(dirname -- "$manifest")
  base_name=$(basename -- "$manifest")
  abs_manifest="$(resolve_abs_dir "$parent_dir")/${base_name}"
  if [[ "$abs_manifest" == "${abs_dir}/"* ]]; then
    manifest_rel="${abs_manifest#"${abs_dir}/"}"
  fi

  cmd_verify_sums --dir "$abs_dir" --manifest "$abs_manifest"

  local actual_files=()
  local entry rel
  while IFS= read -r -d '' entry; do
    rel="${entry#./}"
    if [ -n "$manifest_rel" ] && [ "$rel" = "$manifest_rel" ]; then
      continue
    fi
    validate_relpath "$rel"
    actual_files+=("$rel")
  done < <(cd "$abs_dir" && find . -type f -print0 | LC_ALL=C sort -z)

  local actual_sorted manifest_sorted
  actual_sorted=$(printf '%s\n' "${actual_files[@]}" | LC_ALL=C sort -u)
  manifest_sorted=$(sed 's/^[a-f0-9]\{64\}  //' "$abs_manifest" | LC_ALL=C sort -u)

  if [ "$actual_sorted" != "$manifest_sorted" ]; then
    echo "::error::Directory '${abs_dir}' contains unindexed or mismatched files relative to '${abs_manifest}'." >&2
    exit 1
  fi
}

VERSIONING_EPOCH_SHA="${VERSIONING_EPOCH_SHA:-59039805f0fcd19bbe0c65a6fa1a40f62fe92f02}"

compare_uint_strings() {
  local LC_ALL=C
  local lhs="$1"
  local rhs="$2"
  if [ "${#lhs}" -lt "${#rhs}" ]; then
    printf '%s' "-1"
  elif [ "${#lhs}" -gt "${#rhs}" ]; then
    printf '%s' "1"
  elif [ "$lhs" = "$rhs" ]; then
    printf '%s' "0"
  elif [[ "$lhs" < "$rhs" ]]; then
    printf '%s' "-1"
  else
    printf '%s' "1"
  fi
}

parse_semver_internal() {
  local require_v="$1"
  local raw="${2:-}"

  if [ -z "$raw" ] || [[ "$raw" =~ [[:space:]] ]]; then
    return 1
  fi
  if [ "$require_v" = "true" ] && [[ "$raw" != v* ]]; then
    return 1
  fi

  local ver="$raw"
  if [[ "$ver" == v* ]]; then
    ver="${ver#v}"
  fi
  if [ -z "$ver" ]; then
    return 1
  fi

  # SemVer 2.0.0 Item 10: strip +build metadata BEFORE detecting -prerelease or comparing precedence.
  local no_build="$ver"
  local build_meta=""
  if [[ "$ver" == *+* ]]; then
    no_build="${ver%%+*}"
    build_meta="${ver#*+}"
    if [[ ! "$build_meta" =~ ^[0-9A-Za-z-]+(\.[0-9A-Za-z-]+)*$ ]]; then
      return 1
    fi
  fi

  local core="$no_build"
  local prerelease=""
  local is_prerelease="false"
  if [[ "$no_build" == *-* ]]; then
    core="${no_build%%-*}"
    prerelease="${no_build#*-}"
    if [[ ! "$prerelease" =~ ^[0-9A-Za-z-]+(\.[0-9A-Za-z-]+)*$ ]]; then
      return 1
    fi
    local pre_ids=()
    local pre_id
    IFS='.' read -r -a pre_ids <<< "$prerelease"
    for pre_id in "${pre_ids[@]}"; do
      if [[ "$pre_id" =~ ^[0-9]+$ ]] && [[ ! "$pre_id" =~ ^(0|[1-9][0-9]*)$ ]]; then
        return 1
      fi
    done
    is_prerelease="true"
  fi

  if [[ ! "$core" =~ ^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$ ]]; then
    return 1
  fi

  SEMVER_MAJOR="${BASH_REMATCH[1]}"
  SEMVER_MINOR="${BASH_REMATCH[2]}"
  SEMVER_PATCH="${BASH_REMATCH[3]}"
  SEMVER_CORE="$core"
  SEMVER_NO_BUILD="$no_build"
  SEMVER_PRERELEASE="$prerelease"
  SEMVER_BUILD="$build_meta"
  SEMVER_IS_PRERELEASE="$is_prerelease"
  SEMVER_TAG="v${ver}"
  SEMVER_OCI_TAG="v${ver//+/_}"
  return 0
}

compare_semver_internal() {
  local LC_ALL=C
  local lhs="$1"
  local rhs="$2"

  if ! parse_semver_internal "false" "$lhs"; then
    return 1
  fi
  local l_maj="$SEMVER_MAJOR"
  local l_min="$SEMVER_MINOR"
  local l_pat="$SEMVER_PATCH"
  local l_pre="$SEMVER_PRERELEASE"

  if ! parse_semver_internal "false" "$rhs"; then
    return 1
  fi
  local r_maj="$SEMVER_MAJOR"
  local r_min="$SEMVER_MINOR"
  local r_pat="$SEMVER_PATCH"
  local r_pre="$SEMVER_PRERELEASE"

  local cmp
  cmp=$(compare_uint_strings "$l_maj" "$r_maj")
  if [ "$cmp" != "0" ]; then
    SEMVER_CMP="$cmp"
    return 0
  fi
  cmp=$(compare_uint_strings "$l_min" "$r_min")
  if [ "$cmp" != "0" ]; then
    SEMVER_CMP="$cmp"
    return 0
  fi
  cmp=$(compare_uint_strings "$l_pat" "$r_pat")
  if [ "$cmp" != "0" ]; then
    SEMVER_CMP="$cmp"
    return 0
  fi

  if [ -z "$l_pre" ] && [ -z "$r_pre" ]; then
    SEMVER_CMP="0"
    return 0
  elif [ -n "$l_pre" ] && [ -z "$r_pre" ]; then
    SEMVER_CMP="-1"
    return 0
  elif [ -z "$l_pre" ] && [ -n "$r_pre" ]; then
    SEMVER_CMP="1"
    return 0
  fi

  local l_ids=() r_ids=()
  IFS='.' read -r -a l_ids <<< "$l_pre"
  IFS='.' read -r -a r_ids <<< "$r_pre"
  local i=0
  local max_common="${#l_ids[@]}"
  if [ "${#r_ids[@]}" -lt "$max_common" ]; then
    max_common="${#r_ids[@]}"
  fi

  while [ "$i" -lt "$max_common" ]; do
    local l_id="${l_ids[$i]}"
    local r_id="${r_ids[$i]}"
    if [ "$l_id" != "$r_id" ]; then
      local l_num="false" r_num="false"
      [[ "$l_id" =~ ^[0-9]+$ ]] && l_num="true"
      [[ "$r_id" =~ ^[0-9]+$ ]] && r_num="true"
      if [ "$l_num" = "true" ] && [ "$r_num" = "true" ]; then
        SEMVER_CMP=$(compare_uint_strings "$l_id" "$r_id")
      elif [ "$l_num" = "true" ]; then
        SEMVER_CMP="-1"
      elif [ "$r_num" = "true" ]; then
        SEMVER_CMP="1"
      elif [[ "$l_id" < "$r_id" ]]; then
        SEMVER_CMP="-1"
      else
        SEMVER_CMP="1"
      fi
      return 0
    fi
    i=$((i + 1))
  done

  if [ "${#l_ids[@]}" -lt "${#r_ids[@]}" ]; then
    SEMVER_CMP="-1"
  elif [ "${#l_ids[@]}" -gt "${#r_ids[@]}" ]; then
    SEMVER_CMP="1"
  else
    SEMVER_CMP="0"
  fi
  return 0
}

cmd_parse_semver() {
  local require_v="false"
  local out_format="pipe"
  local raw=""

  while [ "$#" -gt 0 ]; do
    case "$1" in
      --require-v)
        require_v="true"
        shift
        ;;
      --format)
        out_format="${2:-}"
        shift 2
        ;;
      --)
        shift
        break
        ;;
      -*)
        echo "::error::Unknown option '$1' for parse-semver." >&2
        exit 1
        ;;
      *)
        raw="$1"
        shift
        break
        ;;
    esac
  done

  if [ -z "$raw" ] && [ "$#" -gt 0 ]; then
    raw="$1"
    shift
  fi

  if [ "$#" -gt 0 ] || ! parse_semver_internal "$require_v" "$raw"; then
    echo "::error::Invalid SemVer 2.0.0 version or tag '${raw}'." >&2
    exit 1
  fi

  case "$out_format" in
    pipe)
      printf '%s|%s|%s|%s|%s|%s|%s\n' \
        "$SEMVER_TAG" \
        "$SEMVER_OCI_TAG" \
        "$SEMVER_CORE" \
        "$SEMVER_NO_BUILD" \
        "$SEMVER_IS_PRERELEASE" \
        "$SEMVER_PRERELEASE" \
        "$SEMVER_BUILD"
      ;;
    json)
      jq -nc \
        --arg tag "$SEMVER_TAG" \
        --arg oci_tag "$SEMVER_OCI_TAG" \
        --arg core "$SEMVER_CORE" \
        --arg version_no_build "$SEMVER_NO_BUILD" \
        --arg major "$SEMVER_MAJOR" \
        --arg minor "$SEMVER_MINOR" \
        --arg patch "$SEMVER_PATCH" \
        --arg prerelease "$SEMVER_PRERELEASE" \
        --arg build "$SEMVER_BUILD" \
        --argjson is_prerelease "$SEMVER_IS_PRERELEASE" \
        '{
          tag: $tag,
          oci_tag: $oci_tag,
          core: $core,
          version_no_build: $version_no_build,
          major: ($major | tonumber),
          minor: ($minor | tonumber),
          patch: ($patch | tonumber),
          prerelease: $prerelease,
          build: $build,
          is_prerelease: $is_prerelease
        }'
      ;;
    *)
      echo "::error::Unsupported --format '${out_format}' for parse-semver (expected pipe or json)." >&2
      exit 1
      ;;
  esac
}

cmd_compare_semver() {
  local lhs="${1:-}"
  local rhs="${2:-}"
  if [ -z "$lhs" ] || [ -z "$rhs" ] || [ "$#" -ne 2 ]; then
    echo "::error::Usage: $0 compare-semver <lhs-semver> <rhs-semver>" >&2
    exit 1
  fi
  if ! compare_semver_internal "$lhs" "$rhs"; then
    echo "::error::Invalid SemVer 2.0.0 version passed to compare-semver ('${lhs}' vs '${rhs}')." >&2
    exit 1
  fi
  printf '%s\n' "$SEMVER_CMP"
}

cmd_is_highest_stable() {
  local epoch_sha="$VERSIONING_EPOCH_SHA"
  local target_sha=""
  local candidate_tag=""

  while [ "$#" -gt 0 ]; do
    case "$1" in
      --epoch-sha)
        epoch_sha="${2:-}"
        shift 2
        ;;
      --target-sha)
        target_sha="${2:-}"
        shift 2
        ;;
      --)
        shift
        break
        ;;
      -*)
        echo "::error::Unknown option '$1' for is-highest-stable." >&2
        exit 1
        ;;
      *)
        candidate_tag="$1"
        shift
        break
        ;;
    esac
  done

  if [ -z "$candidate_tag" ] && [ "$#" -gt 0 ]; then
    candidate_tag="$1"
    shift
  fi

  if [ -z "$candidate_tag" ] || [ "$#" -gt 0 ] || ! parse_semver_internal "true" "$candidate_tag"; then
    echo "::error::Invalid SemVer 2.0.0 release tag '${candidate_tag}' for is-highest-stable." >&2
    exit 1
  fi

  if [ "$SEMVER_IS_PRERELEASE" = "true" ]; then
    printf 'false\n'
    return 0
  fi

  local epoch_exists="false"
  if [ -n "$epoch_sha" ] && git cat-file -e "${epoch_sha}^{commit}" 2>/dev/null; then
    epoch_exists="true"
  fi

  if [ "$epoch_exists" = "true" ] && [ -n "$target_sha" ] && git cat-file -e "${target_sha}^{commit}" 2>/dev/null; then
    if ! git merge-base --is-ancestor "$epoch_sha" "${target_sha}^{commit}" 2>/dev/null; then
      printf 'false\n'
      return 0
    fi
  fi

  local existing_tag existing_sha
  while IFS= read -r existing_tag; do
    [ -z "$existing_tag" ] && continue
    if ! parse_semver_internal "true" "$existing_tag"; then
      continue
    fi
    if [ "$SEMVER_IS_PRERELEASE" = "true" ]; then
      continue
    fi
    if [ "$epoch_exists" = "true" ]; then
      existing_sha=$(git rev-parse --verify "refs/tags/${existing_tag}^{commit}" 2>/dev/null || true)
      if [ -z "$existing_sha" ] || ! git merge-base --is-ancestor "$epoch_sha" "$existing_sha" 2>/dev/null; then
        continue
      fi
    fi
    if compare_semver_internal "$candidate_tag" "$existing_tag" && [ "$SEMVER_CMP" = "-1" ]; then
      printf 'false\n'
      return 0
    fi
  done < <(git tag -l 'v*' 2>/dev/null || true)

  printf 'true\n'
}

cmd_verify_package_version() {
  local pkg_file="${1:-}"
  local raw_tag="${2:-}"

  if [ -z "$pkg_file" ] || [ -z "$raw_tag" ] || [ "$#" -ne 2 ]; then
    echo "::error::Usage: $0 verify-package-version <package-json-file> <tag-or-version>" >&2
    exit 1
  fi
  if [ -L "$pkg_file" ] || [ ! -f "$pkg_file" ]; then
    echo "::error::Missing or symlinked package.json file '${pkg_file}'." >&2
    exit 1
  fi

  if ! parse_semver_internal "false" "$raw_tag"; then
    echo "::error::Invalid SemVer 2.0.0 release version '${raw_tag}' for package.json parity verification." >&2
    exit 1
  fi
  local tag_core="$SEMVER_CORE"
  local tag_no_build="$SEMVER_NO_BUILD"
  local tag_is_prerelease="$SEMVER_IS_PRERELEASE"

  local pkg_version=""
  pkg_version=$(jq -r '.version // empty' "$pkg_file" 2>/dev/null || true)
  if [ -z "$pkg_version" ] || ! parse_semver_internal "false" "$pkg_version"; then
    echo "::error::Invalid or missing SemVer 2.0.0 'version' field ('${pkg_version}') in '${pkg_file}'." >&2
    exit 1
  fi
  local pkg_no_build="$SEMVER_NO_BUILD"

  if [ "$tag_is_prerelease" = "true" ]; then
    if [ "$pkg_no_build" != "$tag_no_build" ] && [ "$pkg_no_build" != "$tag_core" ]; then
      echo "::error::Package version mismatch: tag '${raw_tag}' (core '${tag_core}', version '${tag_no_build}') does not match package.json version '${pkg_version}'." >&2
      exit 1
    fi
  else
    if [ "$pkg_no_build" != "$tag_core" ]; then
      echo "::error::Package version mismatch: tag '${raw_tag}' (core '${tag_core}') does not match package.json version '${pkg_version}'." >&2
      exit 1
    fi
  fi
}

cmd_extract_changelog_notes() {
  local changelog_file="${1:-}"
  local raw_version="${2:-}"
  local output_file="${3:-}"

  if [ -z "$changelog_file" ] || [ -z "$raw_version" ] || [ -z "$output_file" ]; then
    echo "::error::Usage: $0 extract-changelog-notes <changelog-file> <tag-or-version> <output-file>" >&2
    exit 1
  fi
  if [ -L "$changelog_file" ] || [ ! -f "$changelog_file" ]; then
    echo "::error::Missing or symlinked changelog file '${changelog_file}'." >&2
    exit 1
  fi

  if ! parse_semver_internal "false" "$raw_version"; then
    echo "::error::Invalid SemVer release version '${raw_version}' for changelog extraction." >&2
    exit 1
  fi
  local normalized_version="$SEMVER_NO_BUILD"

  local abs_output extracted=""
  abs_output=$(resolve_abs_file_target "$output_file")
  if [ -L "$abs_output" ]; then
    echo "::error::Refusing to write release notes through symlink '${abs_output}'." >&2
    exit 1
  fi

  extract_section_by_heading() {
    local target_heading="$1"
    awk -v target="$target_heading" '
      BEGIN { capture = 0 }
      /^## \[/ {
        if (capture == 1) {
          exit
        }
        line = $0
        sub(/^## \[/, "", line)
        sub(/\].*$/, "", line)
        if (line == target) {
          capture = 1
          next
        }
      }
      capture == 1 {
        print
      }
    ' "$changelog_file" | sed -e '/^---[[:space:]]*$/d'
  }

  extracted=$(extract_section_by_heading "$normalized_version")
  if [ -z "$(printf '%s' "$extracted" | tr -d '[:space:]')" ]; then
    echo "::error::No release notes found for '## [${normalized_version}]' in '${changelog_file}'. Refusing to fall back to [Unreleased]." >&2
    exit 1
  fi

  if ! printf '%s\n' "$extracted" | grep -q 'Adopter Action Required'; then
    echo "::error::Extracted release notes from '${changelog_file}' are missing the required 'Adopter Action Required' callout." >&2
    exit 1
  fi

  printf '%s\n' "$extracted" > "$abs_output"
  chmod 0644 "$abs_output"
}

cmd_verify_release_version() {
  local commit_sha=""
  local release_tag=""

  while [ "$#" -gt 0 ]; do
    case "$1" in
      --commit)
        commit_sha="${2:-}"
        shift 2
        ;;
      --)
        shift
        break
        ;;
      -*)
        echo "::error::Unknown option '$1' for verify-release-version." >&2
        exit 1
        ;;
      *)
        release_tag="$1"
        shift
        break
        ;;
    esac
  done

  if [ -z "$release_tag" ] && [ "$#" -gt 0 ]; then
    release_tag="$1"
    shift
  fi

  if [ -z "$release_tag" ] || [ "$#" -gt 0 ]; then
    echo "::error::Usage: $0 verify-release-version [--commit <sha>] <v-tag>" >&2
    exit 1
  fi

  if ! parse_semver_internal "true" "$release_tag"; then
    echo "::error::Invalid SemVer 2.0.0 release tag '${release_tag}'." >&2
    exit 1
  fi

  local tmp_dir=""
  tmp_dir=$(mktemp -d "${RUNNER_TEMP:-${TMPDIR:-/tmp}}/release-version-check.XXXXXX")
  # shellcheck disable=SC2064
  trap "rm -rf '$tmp_dir'" EXIT RETURN

  local pkg_target="package.json"
  local changelog_target="CHANGELOG.md"
  if [ -n "$commit_sha" ] && git cat-file -e "${commit_sha}^{commit}" 2>/dev/null; then
    if ! git show "${commit_sha}:package.json" > "${tmp_dir}/package.json" 2>/dev/null; then
      echo "::error::Missing package.json at commit '${commit_sha}' for release tag '${release_tag}'." >&2
      exit 1
    fi
    if ! git show "${commit_sha}:CHANGELOG.md" > "${tmp_dir}/CHANGELOG.md" 2>/dev/null; then
      echo "::error::Missing CHANGELOG.md at commit '${commit_sha}' for release tag '${release_tag}'." >&2
      exit 1
    fi
    pkg_target="${tmp_dir}/package.json"
    changelog_target="${tmp_dir}/CHANGELOG.md"
  fi

  cmd_verify_package_version "$pkg_target" "$release_tag"
  cmd_extract_changelog_notes "$changelog_target" "$release_tag" "${tmp_dir}/release-notes.md"
}

SUBCOMMAND="${1:-}"
if [ "$#" -gt 0 ]; then
  shift
fi

case "$SUBCOMMAND" in
  verify-spdx)
    cmd_verify_spdx "$@"
    ;;
  generate-sums)
    cmd_generate_sums "$@"
    ;;
  verify-sums)
    cmd_verify_sums "$@"
    ;;
  generate-tree-sums)
    cmd_generate_tree_sums "$@"
    ;;
  verify-tree-sums)
    cmd_verify_tree_sums "$@"
    ;;
  parse-semver)
    cmd_parse_semver "$@"
    ;;
  compare-semver)
    cmd_compare_semver "$@"
    ;;
  is-highest-stable)
    cmd_is_highest_stable "$@"
    ;;
  verify-package-version)
    cmd_verify_package_version "$@"
    ;;
  verify-release-version)
    cmd_verify_release_version "$@"
    ;;
  extract-changelog-notes)
    cmd_extract_changelog_notes "$@"
    ;;
  *)
    echo "::error::Usage: $0 {verify-spdx|generate-sums|verify-sums|generate-tree-sums|verify-tree-sums|parse-semver|compare-semver|is-highest-stable|verify-package-version|verify-release-version|extract-changelog-notes} [args...]" >&2
    exit 1
    ;;
esac
