#!/usr/bin/env bash
# Shared helpers for the home Ubuntu Server NOCA kit.
# shellcheck disable=SC2034

set -euo pipefail

KIT_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"

# shellcheck disable=SC1091
source "$KIT_ROOT/config/versions.env"
# shellcheck disable=SC1091
source "$KIT_ROOT/config/models.env"

umask 077

log() { printf '==> %s\n' "$*"; }
warn() { printf '!!  %s\n' "$*" >&2; }
die() { printf 'error: %s\n' "$*" >&2; exit 1; }
ok() { printf 'ok  %s\n' "$*"; }

require_user() {
  if [[ "$(id -u)" -eq 0 ]]; then
    die "Run these scripts as your normal user, not root. They will sudo when needed."
  fi
}

require_ubuntu() {
  [[ -f /etc/os-release ]] || die "This kit is for Ubuntu."
  # shellcheck disable=SC1091
  source /etc/os-release
  [[ "${ID:-}" == "ubuntu" ]] || die "Detected ${ID:-unknown}; this kit targets Ubuntu Server."
  case "${VERSION_ID:-}" in
    22.04|24.04|25.04|25.10|26.04) ;;
    *) warn "Ubuntu ${VERSION_ID:-unknown} is untested. NVIDIA documents 22.04/24.04." ;;
  esac
}

ensure_local_bin_path() {
  mkdir -p "$HOME/.local/bin"
  case ":$PATH:" in
    *":$HOME/.local/bin:"*) ;;
    *) export PATH="$HOME/.local/bin:$PATH" ;;
  esac
  if [[ -f "$HOME/.profile" ]] && grep -q 'HOME/.local/bin' "$HOME/.profile"; then
    return 0
  fi
  {
    echo ''
    echo '# Added by the NOCA home kit'
    echo 'export PATH="$HOME/.local/bin:$PATH"'
  } >> "$HOME/.profile"
}

host_arch() {
  case "$(uname -m)" in
    x86_64|amd64) echo amd64 ;;
    aarch64|arm64) echo arm64 ;;
    *) die "Unsupported CPU architecture: $(uname -m). NOCA needs amd64 or arm64." ;;
  esac
}

mem_gb() {
  # Round to the nearest SI GB so a 16 GB DIMM is not reported as 15 GiB.
  awk '/MemTotal/ { printf "%.0f", $2 / 1000 / 1000 }' /proc/meminfo
}

disk_free_gb() {
  df -BG --output=avail / | awk 'NR==2 { gsub(/G/,""); print $1 }'
}

has_kvm() {
  [[ -r /dev/kvm ]] && [[ -w /dev/kvm ]]
}

cpu_virt_flag() {
  grep -E -q 'vmx|svm' /proc/cpuinfo
}

ensure_docker_host() {
  export DOCKER_HOST="${DOCKER_HOST:-unix:///var/run/docker.sock}"
}

docker_sock_path() {
  local host="${DOCKER_HOST:-unix:///var/run/docker.sock}"
  case "$host" in
    unix://*) echo "${host#unix://}" ;;
    *) echo /var/run/docker.sock ;;
  esac
}

# systemd --user keeps supplementary groups from when the lingering manager
# started. After usermod -aG docker, that manager (and cursor-agent-worker)
# still cannot open docker.sock until a full re-login. An ACL on the socket
# lets $USER through without restarting the worker.
grant_docker_socket_acl() {
  local sock
  sock="$(docker_sock_path)"
  [[ -S "$sock" ]] || return 1
  command -v setfacl >/dev/null || return 1
  sudo setfacl -m "u:${USER}:rw" "$sock"
}

persist_docker_socket_acl() {
  sudo mkdir -p /etc/systemd/system/docker.service.d
  sudo tee /etc/systemd/system/docker.service.d/noca-socket-acl.conf >/dev/null <<EOF
[Service]
ExecStartPost=/usr/bin/setfacl -m u:${USER}:rw /var/run/docker.sock
EOF
  sudo systemctl daemon-reload
}

in_docker_group() {
  id -nG | grep -qw docker
}

wait_for_docker() {
  ensure_docker_host
  local i
  for i in $(seq 1 30); do
    if docker info >/dev/null 2>&1; then
      return 0
    fi
    if [[ "$i" -eq 1 ]]; then
      grant_docker_socket_acl || true
    fi
    sleep 1
  done
  return 1
}

apt_install() {
  sudo DEBIAN_FRONTEND=noninteractive apt-get update -y
  sudo DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends "$@"
}

repo_or_home() {
  if git -C "$KIT_ROOT" rev-parse --is-inside-work-tree >/dev/null 2>&1; then
    echo "$KIT_ROOT"
  else
    echo "${NOCA_HOME:-$HOME/noca-home}"
  fi
}

cursor_status_text() {
  cursor-agent status 2>/dev/null || true
}

cursor_is_logged_in() {
  [[ -n "${CURSOR_API_KEY:-}" ]] && return 0
  local text
  text="$(cursor_status_text)"
  [[ -n "$text" ]] || return 1
  echo "$text" | grep -qiE 'not logged in|unauthenticated|authentication required' && return 1
  return 0
}
