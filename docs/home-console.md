# Home console (Orange Pi → mini PC)

This repo is the **NOCA operator kit** on `bdastrup-mini`. Copy **`web/` only** into the Orange Pi publish folder. The Pi serves static files; the mini PC runs the API.

Cursor on the Windows PC can clone this repo (read-only context) plus the Orange Pi site repo (the thing you publish). Drop `web/index.html`, `web/styles.css`, `web/app.js`, and `web/config.js` into that folder as `/noca/`.

## What ships in git

| Path | Where it runs |
| --- | --- |
| `web/` | Orange Pi, nginx at `http://192.168.254.4/noca/` |
| `deploy/nginx-noca.conf` | Orange Pi nginx snippet |
| `console-api/noca_console.py` | Mini PC, LAN port **8788** |
| `systemd/noca-console.service` | Mini PC user unit |
| `scripts/08-console-api.sh` | Enable and start that unit |

Ubuntu 24.04 or 26.04 on the Pi is fine; these are static files.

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
Windows 11 PC          Orange Pi 4 Pro         bdastrup-mini.lan
(Cursor locally,        nginx /noca/            
 Orange Pi site repo)    192.168.254.4           enp2s0
        │                      │                        │
        └──────────────────────┴── LAN 192.168.254.0/24─┘
                                        │
                                        ├── noca-console :8788  ← browser talks here
                                        ├── noca CLI, router :8090 (loopback)
                                        ├── OpenShell gateway
                                        └── Multipass VM 10.97.0.162
                                              computer :8000  browser :8001  terminal :8002
                                              noVNC via SSH tunnel 127.0.0.1:33609
```

The Orange Pi **cannot** reach `10.97.0.162` or `127.0.0.1:33609`. Those exist only on the mini PC. The page in `web/` calls **`http://bdastrup-mini.lan:8788`**, which runs `noca` and optionally fetches a screenshot from the VM.

Do not port-forward NOCA, VNC, or the NVIDIA key to the internet.

## Start the API on the mini PC

```bash
cd ~/noca-home
git pull
chmod +x scripts/*.sh
./scripts/08-console-api.sh
curl -sS http://127.0.0.1:8788/api/health
```

Optional shared token: add `Environment=NOCA_CONSOLE_TOKEN=…` to `~/.config/systemd/user/noca-console.service`, `systemctl --user daemon-reload && systemctl --user restart noca-console`, and put the same string in `web/config.js` (`token`). LAN IP allowlist is always on.

## Copy to the Orange Pi

1. Copy `web/*` to `/var/www/html/noca/` (or your existing publish folder so the URL is `/noca/`).
2. Include `deploy/nginx-noca.conf` (or the `location /noca/` block) and `nginx -s reload`.
3. Open `http://192.168.254.4/noca/` (one slash after the host; trailing slash after `noca`).
4. If the mini PC hostname changed, edit `config.js` `apiBase`.

`config.js` already has:

```js
apiBase: "http://bdastrup-mini.lan:8788"
```

## Names the dashboard uses

| | Value |
| --- | --- |
| API | `http://bdastrup-mini.lan:8788` |
| Sandbox | `home-native` |
| CLI on PATH | `$HOME/.local/bin/noca` |
| Docker | `DOCKER_HOST=unix:///var/run/docker.sock` |
| Models | `nvidia/nemotron-3.5-super-vl-120b-a12b` (stay on NVIDIA while learning) |

Each new experiment needs a **new** `--task-id`. Reusing an id with `--query` fails. The page mints `job-YYYYMMDD-HHMMSS` for you. Type English, press **Send** (or Ctrl+Enter). **Live tasks** polls `bdastrup-mini.lan` for open jobs.

| Status on the page | NOCA runtime / CLI | Actions |
| --- | --- | --- |
| Starting | `planning` / `starting` | Pause, Cancel |
| Running | `running` (also `pausing`) | Pause, Cancel |
| Waiting for you | `awaiting_input` / `awaiting_feedback` | Approve, Deny, Reply, Cancel |
| Paused | `paused` | Resume, Cancel |
| Interrupted | `interrupted` | Resume, Cancel |
| Completed | `succeeded` / `completed` | Show answer |
| Failed | `failed` | Show answer |
| Stopped | `stopped` | Show answer |

Check **Ask before each click** if you want Approve/Deny instead of `--approve-tools`. One active autonomous task per sandbox.

## API routes (LAN)

| Method | Path | What |
| --- | --- | --- |
| GET | `/api/health` | Operator reachable, sandbox name, VM id |
| GET | `/api/tasks` | `noca task list` |
| POST | `/api/tasks` | `{ task_id, query, approve_tools }` → `noca task start` |
| GET | `/api/tasks/:id/status` | Compact status + pending approvals |
| GET | `/api/tasks/:id/result` | Written answer (not a picture) |
| GET | `/api/tasks/:id/events` | Event log |
| GET | `/api/tasks/:id/feedback` | Approval queue |
| POST | `/api/tasks/:id/respond` | `{ request_id, decision }` then resume |
| POST | `/api/tasks/:id/stop` | Stop |
| POST | `/api/tasks/:id/resume` | Resume without a new query |
| GET | `/api/screenshot` | PNG from the computer controller |
| GET | `/api/desktop` | noVNC URL + VNC password + whether the tunnel is up |
| POST | `/api/desktop/live` | Start LAN tunnel (`0.0.0.0:33609`) if needed, then same payload |

The API never returns `NVIDIA_API_KEY` or SSH passwords. **Live view** returns the VNC password to the LAN page only (not git).

A good first dashboard query (browser text, not screenshots):

```text
In Chromium open https://finance.yahoo.com/quote/NVDA exactly.
Dismiss cookie banners only if they block the quote.
Read NVDA last price, currency, daily change, and as-of time from page text.
Do not use screenshots. Do not sign in or trade. Stop and report those four values.
```

Prefer a **direct URL** over “open the site then search.” Chromium in the VM may show `about:blank` and a `--no-sandbox` banner while the controller starts; that is normal. Leave **Pre-approve tools** checked unless you want the page to show an Approve button per click.

## Screenshots vs live desktop vs text result

| Want | How |
| --- | --- |
| Text answer | Result panel (`noca task result`) |
| Still of the VM | **Show still** (mini PC proxies `GET https://<vm-ip>:8000/screenshot/`) |
| Live view | **Live view** on the page: `POST /api/desktop/live` starts `noca vm tunnel --local-host 0.0.0.0 --local-port 33609` and opens `http://bdastrup-mini.lan:33609/vnc.html?autoconnect=true&resize=scale`. Password is **VNC_PASSWORD**, not the Linux login. Stay on the LAN; do not port-forward 33609. |

Do not put localhost View-desktop URLs in chat as markdown links; Cursor rewrites them to a random port.

## Split

1. **This git repo** — operator scripts, `console-api`, and a copy of `web/` to paste into the Pi folder.
2. **Orange Pi project folder** (local Cursor) — you copy `web/` here and publish to `192.168.254.4/noca`.
3. **API on the mini PC** — `scripts/08-console-api.sh`. Secrets stay on `bdastrup-mini`.

## Known hosted-API issues (not the Pi)

- **404** — wrong model id (use the catalog id in `config/models.env`).
- **403** — bad/rotated key; restart the router after editing `nvidia.env`.
- **503** `content safety screening is temporarily unavailable` — NVIDIA vision path; prefer page text / `--query` that says “do not use screenshots.”
