#!/usr/bin/env bash
# Docker Engine, Cosign, Multipass, KVM, and operator utilities for NOCA.
set -euo pipefail
# shellcheck disable=SC1091
source "$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)/lib/common.sh"

require_user
require_ubuntu
ensure_local_bin_path
ARCH="$(host_arch)"

log "Operator packages"
# Ubuntu 26.04: qemu-kvm is a virtual package with Candidate: (none).
# --no-install-recommends cannot pick a provider; install the KVM emulator
# package for this arch instead (qemu-kvm still works on 22.04/24.04 as a
# provider, but qemu-system-* is the real package on all of these).
case "$ARCH" in
  amd64) QEMU_SYSTEM_PKG=qemu-system-x86 ;;
  arm64) QEMU_SYSTEM_PKG=qemu-system-arm ;;
  *) die "No QEMU system package mapping for arch $ARCH" ;;
esac
apt_install \
  ca-certificates curl tar gzip lsof git jq python3 uidmap dbus-user-session \
  "$QEMU_SYSTEM_PKG" qemu-utils cpu-checker util-linux-extra acl \
  systemd tpm2-tss

if ! groups | grep -qw kvm; then
  log "Adding $USER to kvm"
  sudo usermod -aG kvm "$USER"
fi

log "Installing Docker Engine from Docker's apt repository"
sudo apt-get remove -y docker.io docker-compose docker-compose-v2 docker-doc docker-buildx podman-docker containerd runc 2>/dev/null || true
sudo install -m 0755 -d /etc/apt/keyrings
if [[ ! -f /etc/apt/keyrings/docker.asc ]]; then
  sudo curl -fsSL https://download.docker.com/linux/ubuntu/gpg -o /etc/apt/keyrings/docker.asc
  sudo chmod a+r /etc/apt/keyrings/docker.asc
fi
sudo tee /etc/apt/sources.list.d/docker.sources >/dev/null <<EOF
Types: deb
URIs: https://download.docker.com/linux/ubuntu
Suites: $(. /etc/os-release && echo "${UBUNTU_CODENAME:-$VERSION_CODENAME}")
Components: stable
Architectures: $(dpkg --print-architecture)
Signed-By: /etc/apt/keyrings/docker.asc
EOF
sudo apt-get update -y
sudo DEBIAN_FRONTEND=noninteractive apt-get install -y \
  docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin
sudo systemctl enable --now docker
sudo usermod -aG docker "$USER"
persist_docker_socket_acl
grant_docker_socket_acl || true

log "Installing Cosign ${COSIGN_VERSION} to /usr/local/bin (NOCA looks here, not PATH)"
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT
(
  cd "$TMP"
  curl -fsSLO "https://github.com/sigstore/cosign/releases/download/${COSIGN_VERSION}/cosign-linux-${ARCH}"
  curl -fsSLO "https://github.com/sigstore/cosign/releases/download/${COSIGN_VERSION}/cosign_checksums.txt"
  sha256sum --check --ignore-missing cosign_checksums.txt
  sudo install -m 0755 "cosign-linux-${ARCH}" /usr/local/bin/cosign
)
cosign version | grep -E 'GitVersion|git_version' || cosign version

log "Installing Multipass"
if ! command -v snap >/dev/null 2>&1; then
  apt_install snapd
fi
sudo snap install multipass
# Multipass needs kvm; give the snap time to seed.
sleep 2
multipass version || true

ensure_docker_host
echo
ok "Prerequisites installed."
if wait_for_docker; then
  docker info | sed -n '1,12p'
  if ! in_docker_group; then
    warn "This shell is not yet in the docker group; socket ACL is in place so Docker should still work."
    echo "  Prefer: sg docker -c '…' (do not reboot; that would bounce cursor-agent-worker)"
  fi
else
  warn "Docker CLI cannot talk to the engine yet."
  echo "  Prefer: sg docker -c 'docker info'"
  echo "  Avoid reboot while cursor-agent-worker is online."
  echo "  Then re-run: scripts/00-preflight.sh"
fi
echo
echo "Next: scripts/03-noca-cli.sh"
