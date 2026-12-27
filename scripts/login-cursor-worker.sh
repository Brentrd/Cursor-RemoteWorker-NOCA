#!/usr/bin/env bash
# Complete headless Cursor login and restart the My Machines worker.
set -euo pipefail
# shellcheck disable=SC1091
source "$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)/lib/common.sh"

require_user
ensure_local_bin_path
command -v cursor-agent >/dev/null || die "cursor-agent is not installed. Run scripts/01-cursor-worker.sh first."

systemctl --user stop cursor-agent-worker.service 2>/dev/null || true

if [[ -n "${CURSOR_API_KEY:-}" ]]; then
  ok "CURSOR_API_KEY is set."
elif cursor_is_logged_in; then
  ok "Already signed in: $(cursor_status_text | head -n 1)"
else
  echo
  echo "This prints a URL. Open it on your laptop with the same Cursor account"
  echo "as this chat, finish sign-in, then return here."
  echo
  NO_OPEN_BROWSER=1 cursor-agent login
fi

cursor_is_logged_in || die "Still not logged in. Re-run this script, or set CURSOR_API_KEY."
ok "Signed in: $(cursor_status_text | head -n 1)"

if systemctl --user cat cursor-agent-worker.service >/dev/null 2>&1; then
  systemctl --user daemon-reload
  systemctl --user restart cursor-agent-worker.service
  sleep 4
  systemctl --user --no-pager --full status cursor-agent-worker.service || true
  if ! systemctl --user is-active --quiet cursor-agent-worker.service; then
    journalctl --user -u cursor-agent-worker -n 40 --no-pager || true
    die "Worker still failing. Paste the journal lines above in chat."
  fi
  ok "Worker is active."
  echo "Reply in chat: worker ${CURSOR_WORKER_NAME} is online"
else
  warn "Worker unit is not installed yet. Run scripts/01-cursor-worker.sh after login."
fi
