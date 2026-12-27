#!/usr/bin/env bash
# Headless credential backend + OpenShell gateway.
set -euo pipefail
# shellcheck disable=SC1091
source "$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)/lib/common.sh"

require_user
ensure_local_bin_path
ensure_docker_host

command -v noca >/dev/null || die "Install the CLI first: scripts/03-noca-cli.sh"
wait_for_docker || die "Docker is not reachable as $USER. Run newgrp docker or reboot after script 02."

if [[ -z "${NOCA_COSIGN_BIN:-}" ]]; then
  if [[ -x /usr/local/bin/cosign ]]; then
    export NOCA_COSIGN_BIN=/usr/local/bin/cosign
  elif [[ -x /usr/bin/cosign ]]; then
    export NOCA_COSIGN_BIN=/usr/bin/cosign
  fi
fi
[[ -n "${NOCA_COSIGN_BIN:-}" ]] || die "cosign not found in /usr/bin or /usr/local/bin"

log "Configuring systemd credential backend (headless Ubuntu Server)"
# Existing stores cannot be silently switched. Only configure when unset.
if [[ -f "$HOME/.noca/credential-store.json" ]]; then
  warn "Credential store already exists at ~/.noca/credential-store.json; leaving it."
else
  noca credentials configure --backend systemd
fi
noca credentials doctor

log "Starting the OpenShell gateway"
noca gateway start
noca gateway status

ok "Gateway should report Status: connected"
echo "Next: scripts/05-noca-router.sh  (needs an NVIDIA API key)"
