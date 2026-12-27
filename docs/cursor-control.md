# Control the mini PC from Cursor

A **My Machines** worker on the mini PC opens one outbound HTTPS connection to Grok Build. The agent loop stays in the cloud; terminals, file edits, and (with `--computer-use`) clicks run on your hardware. No inbound ports or VPN are required.

Official docs: [My machines](https://docs.grok.com/build/agents-window/cloud-agent/self-hosted/my-machines).

## First connection

On the mini PC, after cloning https://github.com/Brentrd/Cursor-RemoteWorker-NOCA.git:

```bash
./scripts/01-cursor-worker.sh
```

Headless login prints a URL. Open it on your laptop with the **same Cursor account** you are using in this chat.

`--share-desktop` and `--computer-use` start a TigerVNC + XFCE desktop. On Ubuntu Server that often fails with `Timed out waiting for XFCE window manager`. The default unit is **shell-only** so the worker can register. Desktop sharing can wait until NOCA's Multipass VM is up.

If the unit is crash-looping on an older install:

```bash
./scripts/fix-worker-unit.sh
```

If `cursor-agent status` prints `Not logged in`, the worker will exit 1 in a restart loop. Run:

```bash
./scripts/login-cursor-worker.sh
```

That prints a URL for a headless box. Open it on your laptop, then the script restarts the unit.

When the unit is up:

```bash
systemctl --user status cursor-agent-worker
cursor-agent worker debug
```

Then reply in chat: `worker noca-mini is online`.

In Grok Build, pick **My Machines → noca-mini** for a new agent, or stay in this chat and I will request access to that worker.

## After reboot

Lingering is enabled (`loginctl enable-linger`), so the user systemd manager starts at boot and brings the worker back. Confirm:

```bash
loginctl show-user "$USER" --property=Linger
systemctl --user status cursor-agent-worker
```

## Useful commands

```bash
journalctl --user -u cursor-agent-worker -f
systemctl --user restart cursor-agent-worker
systemctl --user stop cursor-agent-worker
```

## Outbound hosts the worker needs

`api2.cursor.sh`, `api2direct.cursor.sh`, `api3.cursor.sh`, `downloads.cursor.com`, plus the S3 artifact buckets listed in the My Machines networking section. Home networks almost always allow these already.
