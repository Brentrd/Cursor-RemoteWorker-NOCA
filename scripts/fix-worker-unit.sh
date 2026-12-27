#!/usr/bin/env bash
# Rewrite the systemd worker unit as a shell-only My Machines worker
# (no --share-desktop / --computer-use). Safe to run on an already-installed box.
set -euo pipefail
# shellcheck disable=SC1091
source "$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)/lib/common.sh"

require_user
ensure_local_bin_path

WORKER_DIR="$(repo_or_home)"
UNIT_DIR="$HOME/.config/systemd/user"
UNIT_PATH="$UNIT_DIR/cursor-agent-worker.service"
mkdir -p "$UNIT_DIR"

systemctl --user stop cursor-agent-worker.service 2>/dev/null || true

cat > "$UNIT_PATH" <<EOF
[Unit]
Description=Cursor My Machines worker (${CURSOR_WORKER_NAME})
After=network-online.target
Wants=network-online.target
StartLimitIntervalSec=0

[Service]
Type=simple
WorkingDirectory=${WORKER_DIR}
Environment=HOME=${HOME}
Environment=PATH=${HOME}/.local/bin:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin
Environment=DOCKER_HOST=unix:///var/run/docker.sock
ExecStart=${HOME}/.local/bin/cursor-agent worker --name ${CURSOR_WORKER_NAME} --idle-release-timeout 0 --worker-dir ${WORKER_DIR} start
Restart=always
RestartSec=10

[Install]
WantedBy=default.target
EOF

systemctl --user daemon-reload
systemctl --user reset-failed cursor-agent-worker.service 2>/dev/null || true
systemctl --user enable --now cursor-agent-worker.service
sleep 5
systemctl --user --no-pager --full status cursor-agent-worker.service || true

if ! systemctl --user is-active --quiet cursor-agent-worker.service; then
  journalctl --user -u cursor-agent-worker -n 40 --no-pager || true
  die "Worker still not active."
fi

log "Debug report (Worker ID should not be unknown)"
cursor-agent worker --name "$CURSOR_WORKER_NAME" --worker-dir "$WORKER_DIR" debug

ok "Shell-only worker ${CURSOR_WORKER_NAME} is running."
echo "Reply in chat: worker ${CURSOR_WORKER_NAME} is online"
