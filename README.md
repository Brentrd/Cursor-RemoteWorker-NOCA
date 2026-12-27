# Cursor-RemoteWorker-NOCA

Home kit for [NVIDIA Open Computer Agent (NOCA)](https://github.com/NVIDIA/NOCA) on a **headless Ubuntu Server** mini PC, plus a [Cursor My Machines](https://docs.grok.com/build/agents-window/cloud-agent/self-hosted/my-machines) worker so this chat can run the rest of the install.

Repository: https://github.com/Brentrd/Cursor-RemoteWorker-NOCA

Pinned release: **NOCA v0.0.2** (Linux sandbox linking and Multipass cloud-init fixes). Official docs: [quickstart](https://docs.nvidia.com/noca/docs/quickstart), [requirements](https://docs.nvidia.com/noca/docs/quickstart/requirements).

## What you get

The mini PC is the **operator**: Docker, the `noca` CLI, the OpenShell gateway, and the inference router. The agent does **not** click that Server TTY. `noca vm create` builds an isolated Ubuntu 24.04 Xfce desktop in Multipass; that VM is the target.

Cursor control is a separate outbound worker named **`noca-mini`**. After it is online, I can SSH-equivalent into the box from this chat (packages, `noca` commands, logs) without you opening inbound ports.

See [docs/layout.md](docs/layout.md) for the diagram.

## Hardware to aim for

| | Comfortable | Minimum |
| --- | --- | --- |
| OS | Ubuntu Server 24.04 | 22.04 |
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

Watch the VM desktop with `noca vm dashboard` or the `View desktop` URL from `vm create`.

## Cleanup (optional)

```bash
noca sandbox destroy home-native
noca vm destroy "$(cat ~/.config/noca-home/target-name)"
```

The gateway and router stay up until you stop them.

## Secrets

Never commit API keys. `scripts/05-noca-router.sh` writes `~/.config/noca-home/nvidia.env` mode `600`. The Cursor key, if you used one, is `~/.config/noca-home/cursor-worker.env`.
