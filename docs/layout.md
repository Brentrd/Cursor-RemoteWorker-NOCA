# What runs where

This kit treats the Ubuntu Server mini PC as the **operator host**. The desktop the agent clicks lives in a **Multipass VM** on that same box. Cursor talks to the mini PC through an outbound worker; nothing inbound is opened.

```
You (Cursor / Grok Build, or Cursor locally on Windows)
        │  outbound HTTPS worker, and/or SSH on the LAN
        ▼
 mini PC  (Ubuntu Server, headless)   bdastrup-mini.lan
   ├── cursor-agent worker   My Machines name: noca-mini
   ├── noca CLI + OpenShell gateway + Docker sandboxes
   └── Multipass VM          Ubuntu 24.04 + Xfce desktop
         └── NOCA controllers on :8000 :8001 :8002
             (computer, browser, terminal)

Orange Pi 4 Pro  http://192.168.254.4/noca/   (static copy of web/)
        │  must not hold NVIDIA_API_KEY
        ▼  browser → http://bdastrup-mini.lan:8788  (cannot see 10.97.0.162)
 mini PC noca-console  (console-api/noca_console.py)
```

Copy `web/` into the Orange Pi publish folder. The API stays on the mini PC. See [home-console.md](home-console.md).

NOCA never drives the Server TTY. `noca vm create` builds an isolated Ubuntu 24.04 desktop with X11, which is what NVIDIA documents for Linux.

## Why not register the mini PC itself as the target?

The Server install has no X11 session. Linux controllers need a real X11 display, X authority, and the session bus. Wayland-only or SSH-only sessions are not enough. The Multipass VM is the supported path.

## Cursor vs NOCA computer use

| Layer | What it controls | How you start it |
| --- | --- | --- |
| Cursor worker `--computer-use` | A TigerVNC + Xfce desktop the worker creates on the mini PC | `scripts/01-cursor-worker.sh` |
| NOCA native agent | The Multipass VM desktop, through HTTPS controllers | `scripts/06-noca-target.sh` then a `noca task` |

They are independent. Cursor computer-use lets me operate the mini PC (install packages, run `noca`, debug). NOCA computer-use is the research agent inside an OpenShell sandbox.
