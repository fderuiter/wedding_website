#!/usr/bin/env bash
set -euo pipefail

APT_ROOT_DIR="${APT_ROOT_DIR:-/}"
ROOT_PREFIX="${APT_ROOT_DIR%/}"
CURL_BIN="${CURL_BIN:-curl}"
DPKG_ARCH="${DPKG_ARCH:-$(dpkg --print-architecture 2>/dev/null || uname -m)}"
OS_RELEASE_FILE="${OS_RELEASE_FILE:-${ROOT_PREFIX}/etc/os-release}"

SUDO_PREFIX=()
if [ "$APT_ROOT_DIR" = "/" ] && [ "$(id -u)" -ne 0 ] && command -v sudo >/dev/null 2>&1; then
  SUDO_PREFIX=(sudo)
fi

run_priv() {
  if [ "${#SUDO_PREFIX[@]}" -gt 0 ]; then
    "${SUDO_PREFIX[@]}" "$@"
  else
    "$@"
  fi
}

write_priv_file() {
  local dest="$1"
  run_priv mkdir -p "$(dirname "$dest")"
  if [ "${#SUDO_PREFIX[@]}" -gt 0 ]; then
    "${SUDO_PREFIX[@]}" tee "$dest" >/dev/null
  else
    cat >"$dest"
  fi
}

run_bounded() {
  local seconds="$1"
  shift
  if command -v timeout >/dev/null 2>&1; then
    run_priv timeout "${seconds}s" "$@"
  else
    run_priv "$@"
  fi
}

# 1. Quiesce background APT/dpkg/PackageKit timers and wait (bounded) for active locks on live hosts.
if [ "$APT_ROOT_DIR" = "/" ]; then
  if command -v systemctl >/dev/null 2>&1; then
    run_bounded 15 systemctl stop \
      apt-daily.timer \
      apt-daily-upgrade.timer \
      unattended-upgrades.service \
      packagekit.service 2>/dev/null || true
    run_bounded 15 systemctl kill --kill-who=all \
      apt-daily.service \
      apt-daily-upgrade.service \
      unattended-upgrades.service \
      packagekit.service 2>/dev/null || true
  fi

  if command -v fuser >/dev/null 2>&1; then
    for _ in $(seq 1 60); do
      if ! run_priv fuser \
        /var/lib/apt/lists/lock \
        /var/lib/dpkg/lock \
        /var/lib/dpkg/lock-frontend \
        /var/cache/apt/archives/lock >/dev/null 2>&1; then
        break
      fi
      sleep 1
    done
  fi

  if command -v dpkg >/dev/null 2>&1; then
    run_bounded 30 env DEBIAN_FRONTEND=noninteractive dpkg --configure -a 2>/dev/null || true
  fi

  # Persist Noninteractive in debconf database so `sudo -- sh -c "apt-get ..."` inside
  # `playwright install-deps` stays non-interactive even when sudo resets DEBIAN_FRONTEND.
  if command -v debconf-set-selections >/dev/null 2>&1; then
    printf '%s\n' \
      'debconf debconf/frontend select Noninteractive' \
      'debconf debconf/priority select critical' \
      | run_priv debconf-set-selections 2>/dev/null || true
  fi
fi

# 2. Remove slow/networked APT & dpkg post-invoke hooks and unneeded metadata caches.
run_priv rm -f \
  "${ROOT_PREFIX}/var/lib/man-db/auto-update" \
  "${ROOT_PREFIX}/etc/apt/apt.conf.d/50command-not-found" \
  "${ROOT_PREFIX}/etc/apt/apt.conf.d/50appstream" \
  "${ROOT_PREFIX}/etc/apt/apt.conf.d/20apt-esm-hook.conf" \
  "${ROOT_PREFIX}/etc/apt/apt.conf.d/20packagekit" \
  "${ROOT_PREFIX}/etc/apt/apt.conf.d/99needrestart"

if [ -d "${ROOT_PREFIX}/var/lib/apt/lists" ]; then
  run_priv find "${ROOT_PREFIX}/var/lib/apt/lists" -maxdepth 1 -type f \
    \( -name '*Commands-*' -o -name '*Components-*' -o -name '*icons-*' -o -name '*Translation-*' \) \
    -delete 2>/dev/null || true
fi

SOURCES_D="${ROOT_PREFIX}/etc/apt/sources.list.d"
UBUNTU_SOURCES="${SOURCES_D}/ubuntu.sources"
LEGACY_SOURCES="${ROOT_PREFIX}/etc/apt/sources.list"

if [ -d "$SOURCES_D" ] && { [ -s "$UBUNTU_SOURCES" ] || grep -Eq '^[[:space:]]*deb ' "$LEGACY_SOURCES" 2>/dev/null; }; then
  run_priv find "$SOURCES_D" -maxdepth 1 \( -type f -o -type l \) ! -name 'ubuntu.sources' -delete
fi

# 3. Configure health-probed `mirror+file:` multi-mirror failover for Ubuntu APT repositories.
OS_ID=""
OS_CODENAME=""
if [ -f "$OS_RELEASE_FILE" ]; then
  OS_ID=$(awk -F= '$1=="ID" { gsub(/"/, "", $2); print $2 }' "$OS_RELEASE_FILE")
  OS_CODENAME=$(awk -F= '$1=="VERSION_CODENAME" { gsub(/"/, "", $2); print $2 }' "$OS_RELEASE_FILE")
fi

normalize_uri() {
  local raw="$1"
  raw="${raw#"${raw%%[![:space:]]*}"}"
  raw="${raw%"${raw##*[![:space:]]}"}"
  if [ -z "$raw" ]; then
    return 0
  fi
  printf '%s/\n' "${raw%/}"
}

append_unique_uri() {
  local candidate
  candidate=$(normalize_uri "$1")
  if [ -z "$candidate" ]; then
    return 0
  fi
  local existing
  for existing in "${RESULT_URIS[@]:-}"; do
    if [ "$existing" = "$candidate" ]; then
      return 0
    fi
  done
  RESULT_URIS+=("$candidate")
}

write_prioritized_mirror_list() {
  local suite="$1"
  local dest="$2"
  shift 2
  local candidates=("$@")
  local healthy=()
  local degraded=()
  local uri

  for uri in "${candidates[@]}"; do
    if "$CURL_BIN" -fsSI -4 --connect-timeout 2 --max-time 3 "${uri}dists/${suite}/InRelease" >/dev/null 2>&1; then
      healthy+=("$uri")
    else
      degraded+=("$uri")
    fi
  done

  local ordered=("${healthy[@]}" "${degraded[@]}")
  local idx=1
  {
    for uri in "${ordered[@]}"; do
      printf '%s\tpriority:%d\n' "$uri" "$idx"
      idx=$((idx + 1))
    done
  } | write_priv_file "$dest"
}

if [ "$OS_ID" = "ubuntu" ] && [ -n "$OS_CODENAME" ] && { [ -s "$UBUNTU_SOURCES" ] || [ -s "$LEGACY_SOURCES" ]; }; then
  SIGNED_BY="/usr/share/keyrings/ubuntu-archive-keyring.gpg"
  if [ -s "$UBUNTU_SOURCES" ]; then
    DETECTED_KEYRING=$(awk '/^Signed-By:/ { print $2; exit }' "$UBUNTU_SOURCES" || true)
    if [ -n "$DETECTED_KEYRING" ]; then
      SIGNED_BY="$DETECTED_KEYRING"
    fi
  fi

  EXISTING_HTTP_URIS=()
  for src_file in "$UBUNTU_SOURCES" "$LEGACY_SOURCES"; do
    if [ -s "$src_file" ]; then
      while IFS= read -r found_uri; do
        [ -n "$found_uri" ] && EXISTING_HTTP_URIS+=("$found_uri")
      done < <(grep -Eo 'https?://[^[:space:]"]+' "$src_file" || true)
    fi
  done

  RESULT_URIS=()
  for uri in "${EXISTING_HTTP_URIS[@]:-}"; do
    case "$uri" in
      *security.ubuntu.com*) ;;
      *) append_unique_uri "$uri" ;;
    esac
  done

  case "$DPKG_ARCH" in
    arm64|aarch64)
      append_unique_uri "http://ports.ubuntu.com/ubuntu-ports/"
      append_unique_uri "https://mirrors.edge.kernel.org/ubuntu-ports/"
      ARCHIVE_CANDIDATES=("${RESULT_URIS[@]}")
      SECURITY_CANDIDATES=("${RESULT_URIS[@]}")
      ;;
    *)
      append_unique_uri "https://mirrors.edge.kernel.org/ubuntu/"
      append_unique_uri "http://archive.ubuntu.com/ubuntu/"
      ARCHIVE_CANDIDATES=("${RESULT_URIS[@]}")

      RESULT_URIS=()
      for uri in "${EXISTING_HTTP_URIS[@]:-}"; do
        case "$uri" in
          *security.ubuntu.com*) append_unique_uri "$uri" ;;
        esac
      done
      append_unique_uri "http://security.ubuntu.com/ubuntu/"
      append_unique_uri "https://mirrors.edge.kernel.org/ubuntu/"
      append_unique_uri "http://archive.ubuntu.com/ubuntu/"
      SECURITY_CANDIDATES=("${RESULT_URIS[@]}")
      ;;
  esac

  MIRRORS_DIR="${ROOT_PREFIX}/etc/apt/mirrors"
  write_prioritized_mirror_list "$OS_CODENAME" "${MIRRORS_DIR}/ubuntu.list" "${ARCHIVE_CANDIDATES[@]}"
  write_prioritized_mirror_list "${OS_CODENAME}-security" "${MIRRORS_DIR}/ubuntu-security.list" "${SECURITY_CANDIDATES[@]}"

  cat <<EOF | write_priv_file "$UBUNTU_SOURCES"
Types: deb
URIs: mirror+file:${MIRRORS_DIR}/ubuntu.list
Suites: ${OS_CODENAME} ${OS_CODENAME}-updates
Components: main universe
Signed-By: ${SIGNED_BY}

Types: deb
URIs: mirror+file:${MIRRORS_DIR}/ubuntu-security.list
Suites: ${OS_CODENAME}-security
Components: main universe
Signed-By: ${SIGNED_BY}
EOF

  if [ -f "$LEGACY_SOURCES" ]; then
    printf '# Ubuntu sources configured via %s\n' "$UBUNTU_SOURCES" | write_priv_file "$LEGACY_SOURCES"
  fi
fi

# 4. Write resilient, non-interactive APT & dpkg configuration.
printf '%s\n' \
  'Acquire::Languages "none";' \
  'Acquire::GzipIndexes "true";' \
  'Acquire::CompressionTypes::Order:: "gz";' \
  'Acquire::ForceIPv4 "true";' \
  'Acquire::Retries "2";' \
  'Acquire::http::Timeout "10";' \
  'Acquire::https::Timeout "10";' \
  'Acquire::http::Pipeline-Depth "0";' \
  'Acquire::https::Pipeline-Depth "0";' \
  'Acquire::http::ConnectionAttemptDelayMsec "500";' \
  'APT::Install-Recommends "false";' \
  'APT::Install-Suggests "false";' \
  'DPkg::Lock::Timeout "60";' \
  'Dpkg::Use-Pty "0";' \
  'Dpkg::Options { "--force-confdef"; "--force-confold"; "--force-unsafe-io"; };' \
  | write_priv_file "${ROOT_PREFIX}/etc/apt/apt.conf.d/99playwright-ci"
