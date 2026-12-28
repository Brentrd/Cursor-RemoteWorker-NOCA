# Home console (Orange Pi → mini PC)

This repo is the **NOCA operator kit** on `bdastrup-mini`. It is **not** the Orange Pi web-publish project. A LAN dashboard that sends tasks and shows results should live in that separate folder and talk to this box over the home network.

Cursor on the Windows PC can clone this repo (read-only context) plus the Orange Pi site repo (the thing you publish).

## What this repo already gives you

| In git | Use it for |
| --- | --- |
| `scripts/*.sh` | Install and doctor the operator |
| `config/models.env` | Default NVIDIA catalog model IDs |
| `docs/layout.md` | Operator vs Multipass target vs Cursor worker |
| This file | How a website should call NOCA |

## What is not in git (on the mini PC only)

| Path | What |
| --- | --- |
| `~/.config/noca-home/nvidia.env` | `NVIDIA_API_KEY` (mode 600). Never copy to the Pi or commit. |
| `~/.config/noca-home/target-name` | Multipass VM id, e.g. `vm-1798410795718544883` |
| `noca vm credentials <vm>` | SSH + **VNC** passwords. VNC is for noVNC, not Linux login. |
| `~/.noca/` | Gateway, router, task store |

If the NVIDIA key leaks, rotate it at [build.nvidia.com/settings/api-keys](https://build.nvidia.com/settings/api-keys), rewrite `nvidia.env`, then `noca router stop && noca router start`. A running router keeps the old key until restart. HTTP **403** on planning usually means a stale or revoked key.

## Home network (2026-12-27)

```
Windows 11 PC          Orange Pi 4 Pro         bdastrup-mini
(Cursor locally,        (publish static or      192.168.254.163
 Orange Pi site repo)    small site here)        enp2s0
        │                      │                        │
        └──────────────────────┴── LAN 192.168.254.0/24─┘
                                        │
                                        ├── noca CLI, router :8090 (loopback)
                                        ├── OpenShell gateway
                                        └── Multipass VM 10.97.0.162
                                              computer :8000  browser :8001  terminal :8002
                                              noVNC via SSH tunnel 127.0.0.1:33609
```

The Orange Pi **cannot** reach `10.97.0.162` or `127.0.0.1:33609`. Those exist only on the mini PC. The site must call **something on 192.168.254.163** (SSH or a small HTTP API you add), which then runs `noca` and optionally fetches a screenshot.

Do not port-forward NOCA, VNC, or the NVIDIA key to the internet.

## Names the dashboard should hard-code

| | Value |
| --- | --- |
| SSH | `brentrd@192.168.254.163` or `brentrd@bdastrup-mini.lan` |
| Sandbox | `home-native` |
| CLI on PATH | `$HOME/.local/bin/noca` |
| Docker | `DOCKER_HOST=unix:///var/run/docker.sock` |
| Models | `nvidia/nemotron-3.5-super-vl-120b-a12b` (stay on NVIDIA while learning) |

Each new experiment needs a **new** `--task-id`. Reusing an id with `--query` fails.

## CLI the website should wrap

On the mini PC, every shell:

```bash
export PATH="$HOME/.local/bin:$PATH"
export DOCKER_HOST=unix:///var/run/docker.sock
# shellcheck disable=SC1090
source ~/.config/noca-home/nvidia.env
```

Send work (English query, unique id). `--approve-tools` skips per-click pauses:

```bash
noca task start home-native --task-id <unique-id> --approve-tools \
  --query '…'
```

Without `--approve-tools`, poll and resume:

```bash
noca task status home-native --task-id <id>
noca task feedback list home-native --task-id <id>
noca task respond home-native --task-id <id> --request-id <rid> --decision approve
noca task start home-native --task-id <id>   # resume: no --query
```

Report (this is the answer, not a picture):

```bash
noca task result home-native --task-id <id>
noca task events home-native --task-id <id> --limit 50
noca task stop home-native --task-id <id>
```

A good first dashboard query (browser text, not screenshots):

```text
In Chromium open https://finance.yahoo.com/quote/NVDA exactly.
Dismiss cookie banners only if they block the quote.
Read NVDA last price, currency, daily change, and as-of time from page text.
Do not use screenshots. Do not sign in or trade. Stop and report those four values.
```

Prefer a **direct URL** over “open the site then search.” Chromium in the VM may show `about:blank` and a `--no-sandbox` banner while the controller starts; that is normal.

## Screenshots vs live desktop vs text result

| Want | How (always from the mini PC, then proxy to the Pi) |
| --- | --- |
| Text answer | `noca task result` |
| Still of the VM | Computer controller `GET https://<vm-ip>:8000/screenshot/` with the VM service token from `noca vm credentials`. Only reachable from the mini PC (VM IP is `10.97.0.162`). |
| Live view | `noca vm tunnel <vm> --local-port 33609` then SSH `-L 33609:127.0.0.1:33609` from the viewer. URL path `/vnc.html?autoconnect=true&resize=scale`. Password is **VNC_PASSWORD**, not `brentrd`. |

Do not put localhost View-desktop URLs in chat as markdown links; Cursor rewrites them to a random port.

## Suggested split when you build the site

1. **This git repo** stays operator scripts + docs. Do not publish it to the Pi.
2. **Orange Pi project folder** (local Cursor): UI (form, status, result, optional `<img>`).
3. **Thin API or SSH helper on the mini PC** (new, not written yet): bind to LAN only, auth, run the commands above, never return `nvidia.env`.

Keep secrets on `bdastrup-mini`. The Pi gets task ids, status JSON, result text, and optionally PNG bytes.

## Known hosted-API issues (not the Pi)

- **404** — wrong model id (use the catalog id in `config/models.env`).
- **403** — bad/rotated key; restart the router after editing `nvidia.env`.
- **503** `content safety screening is temporarily unavailable` — NVIDIA vision path; prefer page text / `--query` that says “do not use screenshots.”
