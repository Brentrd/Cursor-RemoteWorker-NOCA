#!/usr/bin/env bash
# Install Cursor's self-hosted worker on this headless Ubuntu mini PC.
# After this process stays connected, Cloud Agents in Cursor can run commands here.
set -euo pipefail
# shellcheck disable=SC1091
source "$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)/lib/common.sh"

require_user
require_ubuntu
ensure_local_bin_path

WORKER_DIR="$(repo_or_home)"
UNIT_DIR="$HOME/.config/systemd/user"
UNIT_PATH="$UNIT_DIR/cursor-agent-worker.service"

log "Installing packages the Cursor worker needs"
apt_install \
  bash ca-certificates curl git jq less openssh-client unzip dbus-user-session \
  dbus-x11 ffmpeg tigervnc-standalone-server x11-utils x11-xserver-utils xdotool xfce4

log "Enabling systemd user lingering so the worker survives SSH logout and reboot"
sudo loginctl enable-linger "$USER"
loginctl show-user "$USER" --property=Linger

if [[ ! -x "$HOME/.local/bin/cursor-agent" ]]; then
  log "Installing cursor-agent into ~/.local/bin"
  curl https://cursor.com/install -fsS | bash
fi
ensure_local_bin_path
command -v cursor-agent >/dev/null || die "cursor-agent is not on PATH after install."
cursor-agent --version

if [[ ! -d "$WORKER_DIR/.git" ]]; then
  log "Initializing git workspace at $WORKER_DIR (Cursor matches workers to a repo)"
  mkdir -p "$WORKER_DIR"
  git -C "$WORKER_DIR" init
  git -C "$WORKER_DIR" config user.email "${USER}@$(hostname)"
  git -C "$WORKER_DIR" config user.name "$USER"
fi

log "Signing in to Cursor"
if [[ -n "${CURSOR_API_KEY:-}" ]]; then
  ok "CURSOR_API_KEY is set; worker will use it."
elif cursor_is_logged_in; then
  ok "cursor-agent is already signed in: $(cursor_status_text | head -n 1)"
else
  echo
  echo "Headless login: this prints a URL. Open it on your laptop, finish sign-in,"
  echo "then return here. Use the same Cursor account you are chatting with now."
  echo
  NO_OPEN_BROWSER=1 cursor-agent login
  cursor_is_logged_in || die "Still not logged in. Re-run: NO_OPEN_BROWSER=1 cursor-agent login"
  ok "Signed in: $(cursor_status_text | head -n 1)"
fi

log "Writing systemd user unit for worker $CURSOR_WORKER_NAME"
mkdir -p "$UNIT_DIR"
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
# Shell-only worker. --share-desktop/--computer-use need a working XFCE WM and
# were timing out on Ubuntu Server ("Timed out waiting for XFCE window manager").
ExecStart=${HOME}/.local/bin/cursor-agent worker --name ${CURSOR_WORKER_NAME} --idle-release-timeout 0 --worker-dir ${WORKER_DIR} start
Restart=always
RestartSec=10

[Install]
WantedBy=default.target
EOF

if [[ -n "${CURSOR_API_KEY:-}" ]]; then
  ENV_FILE="$HOME/.config/noca-home/cursor-worker.env"
  mkdir -p "$(dirname "$ENV_FILE")"
  umask 077
  printf 'CURSOR_API_KEY=%s\n' "$CURSOR_API_KEY" > "$ENV_FILE"
  chmod 600 "$ENV_FILE"
  # systemd EnvironmentFile does not expand quotes; write the raw value only.
  sed -i "/^\\[Service\\]/a EnvironmentFile=${ENV_FILE}" "$UNIT_PATH"
fi

systemctl --user daemon-reload
systemctl --user enable --now cursor-agent-worker.service

sleep 4
systemctl --user --no-pager --full status cursor-agent-worker.service || true

if ! systemctl --user is-active --quiet cursor-agent-worker.service; then
  warn "Worker is not active. Last log lines:"
  journalctl --user -u cursor-agent-worker -n 40 --no-pager || true
  die "Worker failed to stay running. Fix login (scripts/login-cursor-worker.sh) and restart."
fi

log "Worker debug report"
cursor-agent worker \
  --name "$CURSOR_WORKER_NAME" \
  --worker-dir "$WORKER_DIR" \
  debug

echo
ok "Worker ${CURSOR_WORKER_NAME} is running."
echo
echo "In Cursor / Grok Build:"
echo "  1. Refresh the machine picker. You should see '${CURSOR_WORKER_NAME}' under My Machines."
echo "  2. Reply in this chat: worker ${CURSOR_WORKER_NAME} is online"
echo "  3. I will then run the rest of the NOCA install on this machine."
echo
echo "Logs: journalctl --user -u cursor-agent-worker -f"
echo "Stop: systemctl --user stop cursor-agent-worker"
echo "Workspace: $WORKER_DIR"
