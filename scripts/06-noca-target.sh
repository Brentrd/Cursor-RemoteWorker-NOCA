#!/usr/bin/env bash
# Provision the isolated Multipass Ubuntu 24.04 desktop and a native sandbox.
set -euo pipefail
# shellcheck disable=SC1091
source "$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)/lib/common.sh"

require_user
ensure_local_bin_path
ensure_docker_host

command -v noca >/dev/null || die "Install the CLI first: scripts/03-noca-cli.sh"
command -v multipass >/dev/null || die "Install Multipass first: scripts/02-noca-prereqs.sh"
wait_for_docker || die "Docker is not reachable as $USER."
has_kvm || die "/dev/kvm is not usable. Enable virtualization and reboot."

if [[ -f "$HOME/.config/noca-home/nvidia.env" ]]; then
  # shellcheck disable=SC1091
  source "$HOME/.config/noca-home/nvidia.env"
fi

log "Checking Multipass"
multipass list || true

log "Creating managed Ubuntu 24.04 desktop (service tag ${NOCA_TAG})"
echo "This clones noca-vm-base on first use and installs controllers. Leave it running."
noca vm create --service-tag "$NOCA_TAG"
noca vm list

TARGET_VM="${TARGET_VM:-}"
if [[ -z "$TARGET_VM" ]]; then
  TARGET_VM="$(noca vm list --output json 2>/dev/null | python3 -c '
import json, sys
raw = sys.stdin.read().strip()
if not raw:
    raise SystemExit(0)
data = json.loads(raw)
items = data if isinstance(data, list) else data.get("vms") or data.get("items") or data.get("targets") or []
if isinstance(data, dict) and not items:
    items = [data]
names = []
for item in items:
    if isinstance(item, str):
        names.append(item)
        continue
    if not isinstance(item, dict):
        continue
    name = item.get("name") or item.get("id") or item.get("vm") or item.get("target")
    if name:
        names.append(str(name))
if names:
    print(names[-1])
' || true)"
fi

if [[ -z "${TARGET_VM:-}" ]]; then
  read -r -p "Target name from noca vm list: " TARGET_VM
fi
[[ -n "${TARGET_VM:-}" ]] || die "No target name."

printf '%s\n' "$TARGET_VM" > "$HOME/.config/noca-home/target-name"
chmod 600 "$HOME/.config/noca-home/target-name"

log "Checking SSH and controller services on $TARGET_VM"
noca vm test "$TARGET_VM"
noca vm services status "$TARGET_VM"

log "Creating sandbox ${NOCA_SANDBOX_NAME} from ${NOCA_TAG}"
if noca sandbox info "$NOCA_SANDBOX_NAME" >/dev/null 2>&1; then
  warn "Sandbox ${NOCA_SANDBOX_NAME} already exists."
else
  noca sandbox create --name "$NOCA_SANDBOX_NAME" --base-tag "$NOCA_TAG" --pull-policy always
fi

noca sandbox link "$NOCA_SANDBOX_NAME" "$TARGET_VM" || warn "Link may already exist."
noca sandbox info "$NOCA_SANDBOX_NAME"
noca router probe "$NOCA_SANDBOX_NAME" || warn "Router probe failed; start the router with script 05."

ok "Target $TARGET_VM linked to sandbox $NOCA_SANDBOX_NAME"
echo "Watch the VM desktop (keep this running in another terminal):"
echo "  noca vm dashboard"
echo "or open the View desktop URL printed by vm create."
echo
echo "Next: scripts/07-first-task.sh"
