#!/usr/bin/env bash
# Run NVIDIA's first experiment: screenshot and describe the VM desktop.
set -euo pipefail
# shellcheck disable=SC1091
source "$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)/lib/common.sh"

require_user
ensure_local_bin_path
ensure_docker_host

if [[ -f "$HOME/.config/noca-home/nvidia.env" ]]; then
  # shellcheck disable=SC1091
  source "$HOME/.config/noca-home/nvidia.env"
fi

TASK_ID="${TASK_ID:-home-screenshot-1}"
SANDBOX="${NOCA_SANDBOX_NAME}"

noca sandbox info "$SANDBOX" >/dev/null || die "Sandbox $SANDBOX is missing. Run scripts/06-noca-target.sh"

log "Starting task $TASK_ID on $SANDBOX"
noca task start "$SANDBOX" --task-id "$TASK_ID" \
  --query 'Take a screenshot of the current desktop and describe what is visible. Do not interact with applications or change files on the target.'

echo
echo "Poll with:"
echo "  noca task status $SANDBOX --task-id $TASK_ID"
echo "When it finishes:"
echo "  noca task result $SANDBOX --task-id $TASK_ID"
echo "  noca task events $SANDBOX --task-id $TASK_ID --limit 100"
echo
echo "If it asks for approval:"
echo "  noca task feedback list $SANDBOX --task-id $TASK_ID"
echo "  noca task respond $SANDBOX --task-id $TASK_ID --request-id <id> --decision approve"
echo "  noca task start $SANDBOX --task-id $TASK_ID"
