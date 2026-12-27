#!/usr/bin/env bash
# Hardware and OS checks for a headless Ubuntu Server operator host.
set -euo pipefail
# shellcheck disable=SC1091
source "$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)/lib/common.sh"

require_user
require_ubuntu
ensure_local_bin_path

ARCH="$(host_arch)"
MEM="$(mem_gb)"
DISK="$(disk_free_gb)"
FAILS=0

pass() { ok "$1"; }
fail() { warn "$1"; FAILS=$((FAILS + 1)); }

echo "NOCA mini PC preflight"
echo "  host:     $(hostname)"
echo "  user:     $USER"
echo "  ubuntu:   ${VERSION_ID:-unknown} ${VERSION_CODENAME:-}"
echo "  arch:     $ARCH"
echo "  ram:      ${MEM} GB"
echo "  disk /:   ${DISK} GB free"
echo

if cpu_virt_flag; then
  pass "CPU virtualization flag present (vmx/svm)"
else
  fail "CPU virtualization flag missing. Enable VT-x / AMD-V in BIOS/UEFI."
fi

if has_kvm; then
  pass "/dev/kvm is readable and writable"
else
  fail "/dev/kvm is not usable. Install qemu-kvm and add $USER to the kvm group, then reboot."
fi

if [[ "$MEM" -ge 32 ]]; then
  pass "RAM ${MEM} GB (comfortable for Docker sandbox + Multipass desktop VM)"
elif [[ "$MEM" -ge 16 ]]; then
  pass "RAM ${MEM} GB (minimum for one Multipass desktop VM; keep other load light)"
elif [[ "$MEM" -ge 15 ]]; then
  pass "RAM ${MEM} GB (treat as a 16 GB machine; kernel MemTotal is often ~15.9)"
else
  fail "RAM ${MEM} GB is below 16 GB. A Multipass Ubuntu desktop plus Docker will likely OOM."
fi

if [[ "$DISK" -ge 50 ]]; then
  pass "Disk ${DISK} GB free"
else
  fail "Disk ${DISK} GB free; keep at least 50 GB for images, the VM, and controllers."
fi

if systemctl --user status >/dev/null 2>&1; then
  pass "systemd user manager is reachable"
else
  fail "systemctl --user failed. Install dbus-user-session and linger (script 01 does this)."
fi

if command -v docker >/dev/null 2>&1 && docker info >/dev/null 2>&1; then
  pass "Docker engine reachable as $USER"
elif command -v docker >/dev/null 2>&1; then
  warn "Docker CLI is installed but this user cannot talk to the engine yet (group or daemon)."
else
  warn "Docker is not installed yet (script 02)."
fi

if command -v noca >/dev/null 2>&1; then
  pass "noca CLI: $(noca version | head -n 1)"
else
  warn "noca CLI is not installed yet (script 03)."
fi

if command -v cursor-agent >/dev/null 2>&1; then
  pass "cursor-agent: $(cursor-agent --version 2>/dev/null | head -n 1 || echo installed)"
else
  warn "cursor-agent is not installed yet (script 01)."
fi

echo
if [[ "$FAILS" -gt 0 ]]; then
  die "$FAILS hard check(s) failed. Fix those before installing NOCA."
fi
ok "Preflight passed. Next: scripts/01-cursor-worker.sh"
