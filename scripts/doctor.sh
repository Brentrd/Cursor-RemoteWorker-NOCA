#!/usr/bin/env bash
# Print a compact health report of Cursor worker + NOCA operator state.
set -euo pipefail
# shellcheck disable=SC1091
source "$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)/lib/common.sh"

require_user
ensure_local_bin_path
ensure_docker_host

echo "=== host ==="
uname -a
echo "user=$USER linger=$(loginctl show-user "$USER" --property=Linger --value 2>/dev/null || echo unknown)"
echo "kvm=$(has_kvm && echo yes || echo no) ram=$(mem_gb)G disk=$(disk_free_gb)G"

echo
echo "=== cursor worker ==="
systemctl --user --no-pager --full status cursor-agent-worker.service 2>/dev/null | sed -n '1,20p' || warn "worker unit not installed"
if command -v cursor-agent >/dev/null; then
  cursor-agent --version || true
  cursor-agent worker debug 2>/dev/null | sed -n '1,40p' || true
fi

echo
echo "=== docker ==="
docker info 2>/dev/null | sed -n '/Server Version/p;/OSType/p;/Architecture/p' || warn "docker not reachable"

echo
echo "=== noca ==="
if command -v noca >/dev/null; then
  noca version || true
  noca credentials doctor || true
  noca gateway status || true
  noca router status || true
  noca router route list || true
  noca vm list || true
  noca sandbox info "${NOCA_SANDBOX_NAME}" || true
else
  warn "noca not installed"
fi
