#!/usr/bin/env bash
# Install the pinned NOCA CLI into ~/.local/bin.
set -euo pipefail
# shellcheck disable=SC1091
source "$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)/lib/common.sh"

require_user
require_ubuntu
ensure_local_bin_path

log "Installing noca ${NOCA_TAG}"
curl -fsSL "https://github.com/NVIDIA/NOCA/releases/download/${NOCA_TAG}/install.sh" \
  | NOCA_INSTALL_VERSION="$NOCA_TAG" sh

ensure_local_bin_path
command -v noca >/dev/null || die "noca is not on PATH. Open a new shell or: export PATH=\"\$HOME/.local/bin:\$PATH\""

noca version
noca agent-skill install --agent agents || warn "Skill install skipped (optional)."

ok "CLI ${NOCA_TAG} installed."
echo "Next: scripts/04-noca-gateway.sh"
