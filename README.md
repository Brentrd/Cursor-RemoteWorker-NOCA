# Cursor-RemoteWorker-NOCA

Home kit for [NVIDIA Open Computer Agent (NOCA)](https://github.com/NVIDIA/NOCA) on a **headless Ubuntu Server** mini PC, plus a [Cursor My Machines](https://docs.grok.com/build/agents-window/cloud-agent/self-hosted/my-machines) worker so this chat can run the rest of the install.

Repository: https://github.com/Brentrd/Cursor-RemoteWorker-NOCA

Pinned release: **NOCA v0.0.2** (Linux sandbox linking and Multipass cloud-init fixes). Official docs: [quickstart](https://docs.nvidia.com/noca/docs/quickstart), [requirements](https://docs.nvidia.com/noca/docs/quickstart/requirements).

## What you get

The mini PC is the **operator**: Docker, the `noca` CLI, the OpenShell gateway, and the inference router. The agent does **not** click that Server TTY. `noca vm create` builds an isolated Ubuntu 24.04 Xfce desktop in Multipass; that VM is the target.

Cursor control is a separate outbound worker named **`noca-mini`**. After it is online, I can SSH-equivalent into the box from this chat (packages, `noca` commands, logs) without you opening inbound ports.

See [docs/layout.md](docs/layout.md) for the diagram. A LAN dashboard lives in `web/` (copy to the Orange Pi as `/noca/`) and talks to `console-api/` on this mini PC. Details: [docs/home-console.md](docs/home-console.md).

## This mini PC

Live inventory of **bdastrup-mini** (Cursor My Machines name **`noca-mini`**), collected 2026-12-27. Headless: no monitor. BIOS DMI vendor/product strings are unset (`Default string`), which is common on small N100 boxes.

| | On this box |
| --- | --- |
| Role | NOCA **operator** (CLI, Docker, OpenShell gateway, inference router) plus the Multipass **target VM**. Does not run the LLM locally. |
| OS | Ubuntu Server 26.04.1 LTS (`resolute`), kernel `7.0.0-48-generic`, amd64 |
| CPU | Intel N100 (Alder Lake-N), 4 cores / 4 threads, 700–3400 MHz, VT-x, `/dev/kvm` (`kvm-ok`: acceleration can be used) |
| RAM | 16 GB DDR4-2667, one SODIMM (second bank empty). Kernel `MemTotal` 15.6 GiB; about 9 GB free with NOCA up. 4 GB swap. |
| Disk | 512 GB NVMe (`KPART512GBC2DVT`, 476.9 GiB). Root ext4: 468 G, **27 G used / 418 G free**. |
| GPU | Intel UHD Graphics (Alder Lake-N iGPU). Unused by this kit; Nemotron is an NVIDIA API call. |
| Display | None. The desktop NOCA clicks is a virtual Xfce session inside Multipass. |
| Network | Wired `enp2s0` up. Wi-Fi `wlp3s0` down. Cursor worker is outbound HTTPS only. |
| Firmware | Version 5.26 (2024-04-20) |

Software on the operator (pinned by this repo):

| | Version |
| --- | --- |
| NOCA CLI | 0.0.2 |
| OpenShell gateway | 0.1.4 |
| Docker Engine | 29.10.2 |
| Cosign | v3.1.3 |
| Multipass | 1.17.2 |
| Target VM | Ubuntu 24.04 Xfce, controllers 0.0.2 on `:8000` / `:8001` / `:8002` |
| Inference | Hosted `nvidia/nemotron-3.5-super-vl-120b-a12b` via `https://integrate.api.nvidia.com` |

16 GB RAM is the kit **minimum**. The N100 can run the operator + one Multipass desktop + one sandbox; do not expect a second heavy VM. Disk is plenty. A discrete GPU would not help unless you later host a local NIM.

## Hardware to aim for (other machines)

| | Comfortable | Minimum |
| --- | --- | --- |
| OS | Ubuntu Server 24.04 | 22.04 (this kit also runs 26.04) |
| CPU | amd64 or arm64 with VT-x / AMD-V | same |
| RAM | 32 GB | 16 GB |
| Disk | 80 GB free | 50 GB free |
| GPU | not required (models are API calls) | — |

Turn on virtualization in BIOS/UEFI so `/dev/kvm` exists. A GPU is unused by this kit.

## Do this first (on the mini PC)

SSH into the mini PC and clone this repo:

```bash
sudo apt-get update
sudo apt-get install -y git ca-certificates curl
git clone https://github.com/Brentrd/Cursor-RemoteWorker-NOCA.git ~/noca-home
cd ~/noca-home
chmod +x scripts/*.sh
./scripts/00-preflight.sh
./scripts/01-cursor-worker.sh
```

`01` prints a login URL if the box has no browser. Open it on your laptop with the **same Cursor account** as this chat. When systemd reports the worker is running, reply here:

**`worker noca-mini is online`**

I will take the remaining scripts from there.

If the worker crash-loops with `Timed out waiting for XFCE window manager` (from `--share-desktop` on Ubuntu Server):

```bash
cd ~/noca-home
git pull
./scripts/fix-worker-unit.sh
```

If the worker crash-loops with `Authentication required` or `status` prints `Not logged in`:

```bash
cd ~/noca-home
git pull
./scripts/login-cursor-worker.sh
```

Headless alternative to the browser login, if you already have a personal Cursor API key (Dashboard → API Keys):

```bash
export CURSOR_API_KEY='…'
./scripts/01-cursor-worker.sh
```

## Then, on the mini PC (or I run these after the worker is up)

```bash
./scripts/02-noca-prereqs.sh   # Docker, Cosign v3.1.3, Multipass, KVM
# reboot once so docker + kvm groups apply, then:
./scripts/03-noca-cli.sh       # noca v0.0.2
./scripts/04-noca-gateway.sh   # systemd credentials + OpenShell gateway
./scripts/05-noca-router.sh    # NVIDIA API key + model routes
./scripts/06-noca-target.sh    # Multipass Ubuntu desktop + sandbox
./scripts/07-first-task.sh     # screenshot-and-describe smoke test
```

`05` asks for an NVIDIA API key from [build.nvidia.com](https://build.nvidia.com/settings/api-keys). Default models in `config/models.env` are `nvidia/nemotron-3.5-super-vl-120b-a12b` for both planning and vision (the API Catalog ID). Override `PLANNING_MODEL` / `GENERAL_MODEL` if your catalog IDs differ. Re-running `05` updates existing routes to match.

Health dump:

```bash
./scripts/doctor.sh
```

## Everyday NOCA commands

```bash
export PATH="$HOME/.local/bin:$PATH"
export DOCKER_HOST=unix:///var/run/docker.sock
noca gateway status
noca router status
noca vm list
noca vm dashboard          # keep running; open the printed URL
noca task status home-native --task-id home-screenshot-1
noca task result home-native --task-id home-screenshot-1
```

Watch the VM desktop with `noca vm dashboard` or the `View desktop` URL from `vm create`. From Windows, SSH-forward the tunnel port (currently **33609** for this VM) and paste `http://127.0.0.1:33609/vnc.html?autoconnect=true&resize=scale` — do not click a chat hyperlink. VNC password is `noca vm credentials`, not the Linux login. Details: [docs/home-console.md](docs/home-console.md).

## Home console (Orange Pi `/noca`)

On the mini PC:

```bash
cd ~/noca-home
git pull
./scripts/08-console-api.sh
```

That binds `http://bdastrup-mini.lan:8788` (LAN only). Copy `web/` onto the Orange Pi so nginx serves `http://192.168.254.4/noca/`. `web/config.js` already points at the mini PC hostname. Do not copy `nvidia.env` or this whole repo onto the Pi.

## Cleanup (optional)

```bash
noca sandbox destroy home-native
noca vm destroy "$(cat ~/.config/noca-home/target-name)"
```

The gateway and router stay up until you stop them.

## Secrets

Never commit API keys. `scripts/05-noca-router.sh` writes `~/.config/noca-home/nvidia.env` mode `600`. The Cursor key, if you used one, is `~/.config/noca-home/cursor-worker.env`.
