#!/usr/bin/env bash
# LAN console API on the operator mini PC (port 8788). The Orange Pi serves static /noca/.
set -euo pipefail
# shellcheck disable=SC1091
source "$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)/lib/common.sh"

require_user
require_ubuntu
ensure_local_bin_path
ensure_docker_host

command -v python3 >/dev/null || die "python3 is required for the console API."
command -v noca >/dev/null || die "noca is not on PATH. Run scripts/03-noca-cli.sh first."

UNIT_DIR="$HOME/.config/systemd/user"
UNIT_PATH="$UNIT_DIR/noca-console.service"
SRC_UNIT="$KIT_ROOT/systemd/noca-console.service"
API="$KIT_ROOT/console-api/noca_console.py"

[[ -f "$API" ]] || die "Missing $API — clone/pull this repo at ~/noca-home."
[[ -f "$SRC_UNIT" ]] || die "Missing $SRC_UNIT"

python3 -m py_compile "$API"

log "Enabling systemd user lingering so the API survives SSH logout"
sudo loginctl enable-linger "$USER"

mkdir -p "$UNIT_DIR"
install -m 644 "$SRC_UNIT" "$UNIT_PATH"

if command -v ufw >/dev/null && sudo ufw status 2>/dev/null | grep -q "Status: active"; then
  log "Allowing TCP 8788 and 33609 from 192.168.254.0/24"
  sudo ufw allow from 192.168.254.0/24 to any port 8788 proto tcp comment 'noca-console LAN' || true
  sudo ufw allow from 192.168.254.0/24 to any port 33609 proto tcp comment 'noca noVNC LAN' || true
fi

systemctl --user daemon-reload
systemctl --user enable --now noca-console.service
sleep 1
systemctl --user --no-pager --full status noca-console.service || true

echo
echo "API: http://bdastrup-mini.lan:8788/api/health"
echo "Copy web/ onto the Orange Pi as /var/www/html/noca/  (see web/README.md)"
echo "Optional token: set Environment=NOCA_CONSOLE_TOKEN=… on the unit, then match web/config.js"
