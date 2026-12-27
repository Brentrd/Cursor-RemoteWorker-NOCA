#!/usr/bin/env bash
# Configure NVIDIA inference routes. Does not print the API key.
set -euo pipefail
# shellcheck disable=SC1091
source "$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)/lib/common.sh"

require_user
ensure_local_bin_path
ensure_docker_host

command -v noca >/dev/null || die "Install the CLI first: scripts/03-noca-cli.sh"

if [[ -z "${NVIDIA_API_KEY:-}" ]]; then
  echo "Create a key at https://build.nvidia.com/settings/api-keys"
  echo "It is hidden as you type."
  read -r -s -p "NVIDIA API key: " NVIDIA_API_KEY
  echo
fi
[[ -n "${NVIDIA_API_KEY:-}" ]] || die "NVIDIA_API_KEY is empty."
export NVIDIA_API_KEY

# Persist for the user session and for the systemd-less router start.
ENV_FILE="$HOME/.config/noca-home/nvidia.env"
mkdir -p "$(dirname "$ENV_FILE")"
umask 077
{
  printf 'export NVIDIA_API_KEY=%q\n' "$NVIDIA_API_KEY"
  printf 'export PLANNING_MODEL=%q\n' "$PLANNING_MODEL"
  printf 'export GENERAL_MODEL=%q\n' "$GENERAL_MODEL"
} > "$ENV_FILE"
chmod 600 "$ENV_FILE"

if grep -q 'noca-home/nvidia.env' "$HOME/.profile" 2>/dev/null; then
  :
else
  {
    echo ''
    echo '# NOCA NVIDIA key (mode 600). Added by scripts/05-noca-router.sh'
    echo '[ -f "$HOME/.config/noca-home/nvidia.env" ] && . "$HOME/.config/noca-home/nvidia.env"'
  } >> "$HOME/.profile"
fi

log "Provider ${NOCA_PROVIDER_NAME} → ${NVIDIA_API_BASE_URL}"
if noca router provider list --output json 2>/dev/null | grep -q "$NOCA_PROVIDER_NAME"; then
  warn "Provider ${NOCA_PROVIDER_NAME} already exists; leaving it."
else
  noca router provider create \
    --name "$NOCA_PROVIDER_NAME" \
    --type nvidia \
    --base-url "$NVIDIA_API_BASE_URL" \
    --from-existing
fi

add_or_update_route() {
  local alias="$1" model="$2"
  if noca router route list --output json 2>/dev/null | grep -q "$alias"; then
    log "Updating route $alias → $model"
    noca router route update "$alias" --model "$model" --timeout 600 \
      --provider "$NOCA_PROVIDER_NAME"
  else
    noca router route add --alias "$alias" --provider "$NOCA_PROVIDER_NAME" \
      --model "$model" --timeout 600
  fi
}

add_or_update_route noca/planning "$PLANNING_MODEL"
add_or_update_route noca/general "$GENERAL_MODEL"

log "Starting the router (it reads NVIDIA_API_KEY from this process)"
noca router start || warn "router start returned non-zero; checking status"
noca router status
noca router route list

ok "Router running."
echo "Next: scripts/06-noca-target.sh  (downloads an Ubuntu desktop VM; can take a while)"
