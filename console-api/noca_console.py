#!/usr/bin/env python3
"""LAN console API for NOCA. Runs on the operator mini PC, not the Orange Pi.

The Pi (or any LAN browser) cannot reach Multipass 10.97.0.0/24 or loopback noVNC.
This process wraps `noca`, proxies a VM screenshot, and can start a LAN noVNC tunnel.
It never returns NVIDIA_API_KEY or SSH passwords. The VNC password is returned only
to LAN callers for the live-desktop page.
"""
from __future__ import annotations

import ipaddress
import json
import os
import re
import signal
import socket
import ssl
import subprocess
import sys
import time
import urllib.error
import urllib.request
from datetime import datetime
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, urlparse

HOME = Path.home()
SANDBOX = os.environ.get("NOCA_SANDBOX_NAME", "home-native")
BIND = os.environ.get("NOCA_CONSOLE_BIND", "0.0.0.0")
PORT = int(os.environ.get("NOCA_CONSOLE_PORT", "8788"))
TOKEN = os.environ.get("NOCA_CONSOLE_TOKEN", "").strip()
NOVNC_PORT = int(os.environ.get("NOCA_NOVNC_PORT", "33609"))
NOVNC_BIND = os.environ.get("NOCA_NOVNC_BIND", "0.0.0.0")
NOVNC_PUBLIC = os.environ.get("NOCA_NOVNC_PUBLIC_HOST", "bdastrup-mini.lan")
PID_FILE = HOME / ".config" / "noca-home" / "novnc-tunnel.pid"
TASK_ID_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$")
LAN_NETS = (
    ipaddress.ip_network("192.168.0.0/16"),
    ipaddress.ip_network("10.0.0.0/8"),
    ipaddress.ip_network("172.16.0.0/12"),
    ipaddress.ip_network("127.0.0.0/8"),
)


def load_nvidia_env(env: dict[str, str]) -> None:
    path = HOME / ".config" / "noca-home" / "nvidia.env"
    if not path.is_file():
        return
    for raw in path.read_text(encoding="utf-8").splitlines():
        line = raw.strip()
        if not line or line.startswith("#"):
            continue
        if line.startswith("export "):
            line = line[len("export ") :]
        if "=" not in line:
            continue
        key, val = line.split("=", 1)
        key = key.strip()
        val = val.strip().strip("'\"")
        if key:
            env[key] = val


def noca_env() -> dict[str, str]:
    env = os.environ.copy()
    local_bin = str(HOME / ".local" / "bin")
    env["PATH"] = local_bin + os.pathsep + env.get("PATH", "")
    env["DOCKER_HOST"] = env.get("DOCKER_HOST", "unix:///var/run/docker.sock")
    env["HOME"] = str(HOME)
    load_nvidia_env(env)
    return env


def run_noca(args: list[str], timeout: int = 90) -> tuple[int, str, str]:
    cmd = ["noca", *args]
    proc = subprocess.run(
        cmd,
        capture_output=True,
        text=True,
        env=noca_env(),
        timeout=timeout,
        check=False,
    )
    return proc.returncode, proc.stdout, proc.stderr


def parse_json(text: str):
    text = (text or "").strip()
    if not text:
        return None
    try:
        return json.loads(text)
    except json.JSONDecodeError:
        pass
    start, end = text.find("{"), text.rfind("}")
    if start >= 0 and end > start:
        try:
            return json.loads(text[start : end + 1])
        except json.JSONDecodeError:
            pass
    start, end = text.find("["), text.rfind("]")
    if start >= 0 and end > start:
        try:
            return json.loads(text[start : end + 1])
        except json.JSONDecodeError:
            pass
    return None


def noca_json(args: list[str], timeout: int = 90):
    code, out, err = run_noca(args, timeout=timeout)
    data = parse_json(out) or parse_json(err)
    return code, data, out, err


def client_ip(handler: BaseHTTPRequestHandler) -> str:
    # Only honor X-Forwarded-For from loopback (local reverse proxy).
    # A WAN client must not spoof a LAN address.
    real = handler.client_address[0]
    try:
        if ipaddress.ip_address(real).is_loopback:
            forwarded = handler.headers.get("X-Forwarded-For", "")
            if forwarded:
                return forwarded.split(",", 1)[0].strip()
    except ValueError:
        pass
    return real


def ip_allowed(ip: str) -> bool:
    try:
        addr = ipaddress.ip_address(ip)
    except ValueError:
        return False
    return any(addr in net for net in LAN_NETS)


def cors_origin(handler: BaseHTTPRequestHandler) -> str:
    origin = handler.headers.get("Origin", "")
    if not origin:
        return "*"
    parsed = urlparse(origin)
    host = parsed.hostname or ""
    try:
        addr = ipaddress.ip_address(host)
        if any(addr in net for net in LAN_NETS):
            return origin
    except ValueError:
        if host.endswith(".lan") or host.endswith(".local") or host in (
            "bdastrup-mini",
            "bdastrup-mini.lan",
        ):
            return origin
    return origin if origin.startswith("http://192.168.254.") else ""


def send_cors(handler: BaseHTTPRequestHandler, origin: str) -> None:
    if origin:
        handler.send_header("Access-Control-Allow-Origin", origin)
        handler.send_header("Vary", "Origin")
    handler.send_header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
    handler.send_header(
        "Access-Control-Allow-Headers",
        "Content-Type, Authorization, X-Noca-Token",
    )
    handler.send_header("Access-Control-Max-Age", "600")


def origin_allowed(handler: BaseHTTPRequestHandler) -> bool:
    origin = handler.headers.get("Origin", "")
    if not origin:
        return True
    return bool(cors_origin(handler))


def authorized(handler: BaseHTTPRequestHandler) -> bool:
    ip = client_ip(handler)
    if not ip_allowed(ip):
        return False
    if not origin_allowed(handler):
        return False
    if not TOKEN:
        return True
    header = handler.headers.get("Authorization", "")
    given = handler.headers.get("X-Noca-Token", "")
    if header.lower().startswith("bearer "):
        given = header[7:].strip()
    return given == TOKEN


def read_json_body(handler: BaseHTTPRequestHandler) -> dict:
    length = int(handler.headers.get("Content-Length") or "0")
    if length <= 0 or length > 64_000:
        return {}
    raw = handler.rfile.read(length)
    try:
        data = json.loads(raw.decode("utf-8"))
    except (json.JSONDecodeError, UnicodeDecodeError):
        return {}
    return data if isinstance(data, dict) else {}


def target_name() -> str:
    path = HOME / ".config" / "noca-home" / "target-name"
    if path.is_file():
        return path.read_text(encoding="utf-8").strip()
    return ""


def creds_map() -> dict[str, str]:
    name = target_name()
    if not name:
        return {}
    code, data, out, err = noca_json(["vm", "credentials", name, "--output", "json"])
    result: dict[str, str] = {}
    if isinstance(data, dict):
        for key, val in data.items():
            if isinstance(val, str):
                result[str(key).upper()] = val
            elif isinstance(val, dict):
                for k2, v2 in val.items():
                    if isinstance(v2, str):
                        result[str(k2).upper()] = v2
    text = out or err
    for line in text.splitlines():
        if ":" in line:
            k, v = line.split(":", 1)
        elif "=" in line:
            k, v = line.split("=", 1)
        else:
            parts = line.split(None, 1)
            if len(parts) != 2:
                continue
            k, v = parts
        k = re.sub(r"[^A-Za-z0-9_]", "_", k.strip()).upper()
        v = v.strip()
        if k and v and k not in result:
            result[k] = v
    return result


def vnc_password_only() -> str:
    creds = creds_map()
    for key in ("VNC_PASSWORD", "NOVNC_PASSWORD", "DESKTOP_PASSWORD"):
        val = (creds.get(key) or "").strip()
        if val:
            return val
    return ""


def novnc_url() -> str:
    return f"http://{NOVNC_PUBLIC}:{NOVNC_PORT}/vnc.html?autoconnect=true&resize=scale"


def desktop_payload(listening: bool, extra: dict | None = None) -> dict:
    payload = {
        "ok": listening,
        "listening": listening,
        "url": novnc_url(),
        "vnc_password": vnc_password_only(),
        "hint": "VNC password, not the Linux login.",
        "host": NOVNC_PUBLIC,
        "port": NOVNC_PORT,
    }
    if extra:
        payload.update(extra)
    return payload


def port_connectable(host: str, port: int, timeout: float = 0.6) -> bool:
    try:
        with socket.create_connection((host, port), timeout=timeout):
            return True
    except OSError:
        return False


def tunnel_listen_hosts(port: int) -> list[str]:
    proc = subprocess.run(
        ["ss", "-ltn", f"sport = :{port}"],
        capture_output=True,
        text=True,
        check=False,
    )
    hosts: list[str] = []
    for line in (proc.stdout or "").splitlines():
        if str(port) not in line:
            continue
        for part in line.split():
            if part.endswith(":" + str(port)):
                hosts.append(part[: -len(":" + str(port))].strip("[]"))
    return hosts


def lan_tunnel_up() -> bool:
    hosts = tunnel_listen_hosts(NOVNC_PORT)
    if any(h in ("0.0.0.0", "*", "::", "") for h in hosts):
        return port_connectable("127.0.0.1", NOVNC_PORT)
    if any(not h.startswith("127.") and h not in ("::1",) for h in hosts):
        return True
    return False


def stop_owned_tunnel() -> None:
    pid = None
    if PID_FILE.is_file():
        try:
            pid = int(PID_FILE.read_text(encoding="utf-8").strip())
        except ValueError:
            pid = None
    if pid:
        try:
            os.kill(pid, signal.SIGTERM)
        except ProcessLookupError:
            pass
        except PermissionError:
            pass
    name = target_name()
    if name:
        subprocess.run(
            ["pkill", "-f", f"noca vm tunnel {name}"],
            check=False,
            capture_output=True,
        )
    try:
        PID_FILE.unlink()
    except FileNotFoundError:
        pass
    deadline = time.time() + 4
    while time.time() < deadline and tunnel_listen_hosts(NOVNC_PORT):
        time.sleep(0.2)


def start_lan_tunnel() -> None:
    name = target_name()
    if not name:
        raise RuntimeError("no target VM name in ~/.config/noca-home/target-name")
    if lan_tunnel_up():
        return
    if tunnel_listen_hosts(NOVNC_PORT):
        stop_owned_tunnel()
    PID_FILE.parent.mkdir(parents=True, exist_ok=True)
    log_path = PID_FILE.with_suffix(".log")
    log_f = open(log_path, "ab", buffering=0)
    proc = subprocess.Popen(
        [
            "noca",
            "vm",
            "tunnel",
            name,
            "--local-host",
            NOVNC_BIND,
            "--local-port",
            str(NOVNC_PORT),
        ],
        env=noca_env(),
        stdin=subprocess.DEVNULL,
        stdout=log_f,
        stderr=log_f,
        start_new_session=True,
    )
    PID_FILE.write_text(str(proc.pid), encoding="utf-8")
    deadline = time.time() + 12
    while time.time() < deadline:
        if proc.poll() is not None:
            raise RuntimeError("noVNC tunnel exited while starting")
        if port_connectable("127.0.0.1", NOVNC_PORT):
            return
        time.sleep(0.25)
    raise RuntimeError("noVNC tunnel did not listen on port %s" % NOVNC_PORT)


def vm_host() -> str:
    name = target_name()
    code, data, out, _ = noca_json(["vm", "list", "--output", "json"])
    if isinstance(data, dict):
        items = data.get("vms") or data.get("items") or data.get("targets") or [data]
    elif isinstance(data, list):
        items = data
    else:
        items = []
    for item in items:
        if isinstance(item, str) and name and item == name:
            continue
        if not isinstance(item, dict):
            continue
        item_name = str(item.get("name") or item.get("id") or item.get("vm") or "")
        if name and item_name and item_name != name:
            continue
        host = item.get("host") or item.get("ip") or item.get("address")
        if host:
            return str(host)
    return "10.97.0.162"


def fetch_screenshot() -> tuple[bytes, str]:
    creds = creds_map()
    token = (
        creds.get("SERVICE_AUTH_TOKEN")
        or creds.get("CONTROLLER_TOKEN")
        or creds.get("TOKEN")
        or creds.get("AUTH_TOKEN")
        or ""
    )
    host = vm_host()
    url = f"https://{host}:8000/screenshot/"
    ctx = ssl._create_unverified_context()
    req = urllib.request.Request(url)
    if token:
        req.add_header("Authorization", f"Bearer {token}")
    try:
        with urllib.request.urlopen(req, context=ctx, timeout=20) as resp:
            body = resp.read()
            ctype = resp.headers.get("Content-Type", "application/octet-stream")
    except urllib.error.URLError as exc:
        raise RuntimeError(f"screenshot request failed: {exc}") from exc
    if body[:8] == b"\x89PNG\r\n\x1a\n" or body[:2] == b"\xff\xd8":
        return body, "image/png" if body[:8] == b"\x89PNG\r\n\x1a\n" else "image/jpeg"
    try:
        payload = json.loads(body.decode("utf-8"))
    except (json.JSONDecodeError, UnicodeDecodeError) as exc:
        raise RuntimeError("screenshot was not an image") from exc
    return decode_screenshot_json(payload), "image/png"


def decode_screenshot_json(payload) -> bytes:
    import base64

    cands: list[str] = []

    def walk(obj) -> None:
        if isinstance(obj, dict):
            for val in obj.values():
                walk(val)
        elif isinstance(obj, list):
            for val in obj[:8]:
                walk(val)
        elif isinstance(obj, str) and len(obj) > 200:
            cands.append(obj)

    walk(payload)
    for raw in cands:
        s = raw.split(",", 1)[-1] if raw.startswith("data:image") else raw
        try:
            blob = base64.b64decode(s, validate=False)
        except Exception:
            continue
        if blob[:8] == b"\x89PNG\r\n\x1a\n" or blob[:2] == b"\xff\xd8":
            return blob
    raise RuntimeError("no PNG/JPEG in screenshot JSON")


ANSWER_KEYS = (
    "answer",
    "conclusion",
    "final_answer",
    "result",
    "output",
    "summary",
    "text",
    "message",
    "content",
    "report",
)
DONE_STATES = {
    "completed",
    "succeeded",
    "success",
    "failed",
    "error",
    "stopped",
    "cancelled",
    "canceled",
}
SETTLED_REQ = {
    "resolved",
    "approved",
    "denied",
    "completed",
    "done",
    "closed",
    "superseded",
    "consumed",
    "answered",
    "applied",
}
LIVE_REQ = {"", "pending", "waiting", "requested", "open"}
RECOVERY_OPTIONS = [
    {
        "label": "Nothing happened — continue",
        "message": (
            "The last action did not take effect. Continue the plan. "
            "Observe the current page first and do not repeat that action."
        ),
    },
    {
        "label": "Unsure — inspect then continue",
        "message": (
            "Unknown whether the last action took effect. Inspect the current page, "
            "then continue. Do not repeat the last action."
        ),
    },
]
OPEN_PHASES = {"starting", "running", "needs_you", "paused", "interrupted"}
PHASE_LABELS = {
    "starting": "Starting",
    "running": "Running",
    "needs_you": "Waiting for you",
    "paused": "Paused",
    "interrupted": "Interrupted",
    "completed": "Completed",
    "failed": "Failed",
    "stopped": "Stopped",
}


def extract_answer(data) -> str:
    if data is None:
        return ""
    if isinstance(data, str):
        return data.strip()
    if isinstance(data, list):
        parts = [extract_answer(item) for item in data[:12]]
        return "\n".join(part for part in parts if part)
    if not isinstance(data, dict):
        return ""
    for nest_key in ("final", "result", "output", "data", "payload"):
        nested = data.get(nest_key)
        if isinstance(nested, dict):
            for key in ANSWER_KEYS:
                val = nested.get(key)
                if isinstance(val, str) and val.strip():
                    return val.strip()
        elif isinstance(nested, str) and nested.strip() and nest_key in ("result", "output", "answer"):
            return nested.strip()
    for key in ANSWER_KEYS:
        val = data.get(key)
        if isinstance(val, str) and val.strip():
            return val.strip()
    return ""


def phase_of(status, state=None) -> str:
    runtime = str(status or "").lower()
    cli = str(state or "").lower()
    if runtime == "planning" or cli == "starting":
        return "starting"
    if runtime == "awaiting_input" or cli == "awaiting_feedback":
        return "needs_you"
    if runtime == "paused" or cli == "paused":
        return "paused"
    if runtime == "interrupted" or cli == "interrupted":
        return "interrupted"
    if runtime == "succeeded" or cli == "completed":
        return "completed"
    if runtime == "failed" or cli == "failed":
        return "failed"
    if runtime == "stopped" or cli == "stopped":
        return "stopped"
    if runtime in ("running", "pausing") or cli == "running":
        return "running"
    if cli in DONE_STATES or runtime in DONE_STATES:
        if cli in ("cancelled", "canceled") or runtime in ("cancelled", "canceled"):
            return "stopped"
        if cli in ("failed", "error") or runtime in ("failed", "error"):
            return "failed"
        return "completed"
    return cli or runtime or "unknown"


def pending_options(req: dict, payload: dict) -> list[dict]:
    for key in ("options", "choices", "actions"):
        raw = payload.get(key)
        if not isinstance(raw, list) or not raw:
            continue
        out = []
        for item in raw:
            if isinstance(item, str) and item.strip():
                out.append({"label": item.strip(), "message": item.strip()})
            elif isinstance(item, dict):
                label = item.get("label") or item.get("title") or item.get("name")
                message = item.get("message") or item.get("value") or item.get("answer") or label
                decision = item.get("decision")
                if label:
                    out.append(
                        {
                            "label": str(label),
                            "message": str(message or ""),
                            "decision": decision,
                        }
                    )
        if out:
            return out
    approvals = payload.get("approvals") or payload.get("tools") or []
    if approvals:
        return [
            {"label": "Approve", "decision": "approve"},
            {"label": "Deny", "decision": "deny"},
        ]
    kind = str(req.get("kind") or payload.get("kind") or "").lower()
    rid = str(req.get("id") or payload.get("request_id") or "")
    question = str(payload.get("question") or "")
    if (
        kind == "input"
        or rid.startswith("recovery-")
        or question.lower().startswith("recovery required")
    ):
        return [dict(item) for item in RECOVERY_OPTIONS]
    return []


def pending_title(req: dict, payload: dict, options: list[dict]) -> str:
    if options and options[0].get("decision") in ("approve", "deny"):
        first = (payload.get("approvals") or payload.get("tools") or [{}])[0]
        if isinstance(first, dict):
            tool = first.get("tool") or first.get("name") or first.get("function")
            if tool:
                return "Approve " + str(tool) + "?"
        return "Approve or deny this action"
    question = str(payload.get("question") or "")
    rid = str(req.get("id") or "")
    if rid.startswith("recovery-") or question.lower().startswith("recovery required"):
        reason = payload.get("reason")
        if not reason:
            match = re.search(r"Recovery required \(([^)]+)\)", question, re.I)
            reason = match.group(1) if match else "unresolved action"
        return "Recovery: " + str(reason).replace("_", " ")
    if payload.get("question"):
        return "Waiting for a choice"
    return "Waiting for you"


def actions_for(phase: str, pending: list | None = None) -> list[str]:
    pending = pending or []
    if phase in ("starting", "running"):
        return ["pause", "stop"]
    if phase == "needs_you":
        acts = ["stop"]
        if pending:
            acts = ["approve", "deny"] + acts
        return acts
    if phase in ("paused", "interrupted"):
        return ["resume", "stop"]
    return []


def is_done(compact: dict) -> bool:
    phase = compact.get("phase") or phase_of(compact.get("status"), compact.get("state"))
    return phase in ("completed", "failed", "stopped")


def compact_status(data) -> dict:
    if not isinstance(data, dict):
        return {"raw": data}
    final = data.get("final") if isinstance(data.get("final"), dict) else {}
    requests = data.get("requests") or []
    pending = []
    for req in requests:
        if not isinstance(req, dict):
            continue
        status = str(req.get("status") or "").lower()
        if status in SETTLED_REQ or (status and status not in LIVE_REQ):
            continue
        payload = req.get("payload") if isinstance(req.get("payload"), dict) else {}
        options = pending_options(req, payload)
        pending.append(
            {
                "id": req.get("id") or req.get("request_id") or payload.get("request_id"),
                "status": req.get("status"),
                "kind": req.get("kind") or payload.get("kind") or payload.get("type"),
                "title": pending_title(req, payload, options),
                "options": options,
            }
        )
    conclusion = final.get("conclusion") if final else None
    answer = extract_answer(final) or (conclusion if isinstance(conclusion, str) else "")
    status = data.get("status")
    state = data.get("state")
    phase = phase_of(status, state)
    if pending and phase in ("running", "starting", "unknown"):
        phase = "needs_you"
    return {
        "task_id": data.get("task_id") or data.get("id"),
        "status": status,
        "state": state,
        "phase": phase,
        "label": PHASE_LABELS.get(phase, phase.replace("_", " ").title()),
        "used_requests": data.get("used_requests"),
        "query": data.get("query") or data.get("original_query"),
        "conclusion": conclusion,
        "answer": answer or None,
        "pending": pending,
        "actions": actions_for(phase, pending),
        "error": data.get("error") or data.get("message") if phase == "failed" else None,
        "plan": data.get("plan"),
    }


def list_items(data) -> list:
    if isinstance(data, list):
        return [item for item in data if isinstance(item, (dict, str))]
    if not isinstance(data, dict):
        return []
    for key in ("tasks", "items", "runs", "data"):
        val = data.get(key)
        if isinstance(val, list):
            return val
    if data.get("task_id") or data.get("id"):
        return [data]
    return []


def compact_list_item(item) -> dict | None:
    if isinstance(item, str):
        if not TASK_ID_RE.match(item):
            return None
        return {
            "task_id": item,
            "phase": "unknown",
            "label": "Unknown",
            "status": None,
            "state": None,
            "query": None,
            "pending": [],
            "actions": [],
        }
    if not isinstance(item, dict):
        return None
    task_id = str(item.get("task_id") or item.get("id") or item.get("name") or "").strip()
    if not TASK_ID_RE.match(task_id):
        return None
    compact = compact_status(item)
    compact["task_id"] = task_id
    return compact


def enrich_open_tasks(items: list[dict], limit: int = 8) -> list[dict]:
    open_ids = [row["task_id"] for row in items if row.get("phase") in OPEN_PHASES or row.get("phase") in ("unknown", "")]
    if not open_ids:
        # List payload often omits status; snapshot the newest few.
        open_ids = [row["task_id"] for row in items[:limit]]
    seen = 0
    by_id = {row["task_id"]: row for row in items}
    for task_id in open_ids:
        if seen >= limit:
            break
        snap = task_snapshot(task_id)
        seen += 1
        compact = snap.get("compact") if isinstance(snap.get("compact"), dict) else {}
        if not compact or (compact.get("raw") is not None and len(compact) == 1):
            continue
        compact["task_id"] = task_id
        compact["answer"] = snap.get("answer") or compact.get("answer")
        by_id[task_id] = compact
    # Preserve list order, open first.
    merged = list(by_id.values())
    merged.sort(key=lambda row: (0 if row.get("phase") in OPEN_PHASES else 1, str(row.get("task_id") or "")))
    return merged


def task_snapshot(task_id: str) -> dict:
    code, data, out, err = noca_json(["task", "status", SANDBOX, "--task-id", task_id])
    compact = compact_status(data) if isinstance(data, dict) else {"raw": data}
    answer = str(compact.get("answer") or compact.get("conclusion") or "")
    done = is_done(compact) if isinstance(compact, dict) else False
    if done:
        rcode, rdata, rout, rerr = noca_json(["task", "result", SANDBOX, "--task-id", task_id])
        extracted = extract_answer(rdata) or extract_answer(parse_json(rout))
        if extracted:
            answer = extracted
        if rcode != 0 and not answer:
            err = (err or "") + "\n" + (rerr or rout or "")
    payload = {
        "ok": code == 0,
        "task_id": task_id,
        "done": done,
        "answer": answer or None,
        "compact": compact,
    }
    if code != 0:
        payload["stderr"] = (err or out)[-2000:]
    return payload


class Handler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def log_message(self, fmt: str, *args) -> None:
        sys.stderr.write("%s - %s\n" % (self.address_string(), fmt % args))

    def _origin(self) -> str:
        return cors_origin(self)

    def send_json(self, code: int, payload) -> None:
        body = json.dumps(payload, default=str).encode("utf-8")
        origin = self._origin()
        self.send_response(code)
        send_cors(self, origin)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(body)

    def send_bytes(self, code: int, blob: bytes, content_type: str) -> None:
        origin = self._origin()
        self.send_response(code)
        send_cors(self, origin)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(blob)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(blob)

    def do_OPTIONS(self) -> None:
        origin = self._origin()
        self.send_response(204)
        send_cors(self, origin)
        self.send_header("Content-Length", "0")
        self.end_headers()

    def do_GET(self) -> None:
        if not authorized(self):
            self.send_json(403, {"error": "forbidden"})
            return
        parsed = urlparse(self.path)
        path = parsed.path.rstrip("/") or "/"
        qs = parse_qs(parsed.query)
        try:
            self.handle_get(path, qs)
        except subprocess.TimeoutExpired:
            self.send_json(504, {"error": "noca timed out"})
        except Exception as exc:
            self.send_json(500, {"error": str(exc)})

    def do_POST(self) -> None:
        if not authorized(self):
            self.send_json(403, {"error": "forbidden"})
            return
        parsed = urlparse(self.path)
        path = parsed.path.rstrip("/") or "/"
        try:
            self.handle_post(path, read_json_body(self))
        except subprocess.TimeoutExpired:
            self.send_json(504, {"error": "noca timed out"})
        except Exception as exc:
            self.send_json(500, {"error": str(exc)})

    def handle_get(self, path: str, qs: dict) -> None:
        if path in ("/", "/api/health"):
            code, _, _ = run_noca(["version"], timeout=10)
            self.send_json(
                200,
                {
                    "ok": True,
                    "sandbox": SANDBOX,
                    "noca": code == 0,
                    "target": target_name() or None,
                },
            )
            return
        if path == "/api/tasks":
            code, data, out, err = noca_json(["task", "list", SANDBOX, "--output", "json"])
            if data is None:
                code, data, out, err = noca_json(["task", "list", SANDBOX])
            items = [row for row in (compact_list_item(item) for item in list_items(data)) if row]
            if not items and isinstance(out, str):
                for line in out.splitlines():
                    row = compact_list_item(line.strip())
                    if row:
                        items.append(row)
            try:
                items = enrich_open_tasks(items)
            except subprocess.TimeoutExpired:
                pass
            open_tasks = [row for row in items if row.get("phase") in OPEN_PHASES]
            self.send_json(
                200 if code == 0 else 502,
                {
                    "ok": code == 0,
                    "open": open_tasks,
                    "tasks": items,
                    "stderr": err[-2000:] if code != 0 else None,
                },
            )
            return
        if path == "/api/screenshot":
            blob, ctype = fetch_screenshot()
            self.send_bytes(200, blob, ctype)
            return
        if path == "/api/desktop":
            self.send_json(200, desktop_payload(lan_tunnel_up()))
            return
        m = re.fullmatch(r"/api/tasks/([^/]+)/(status|result|events|feedback)", path)
        if m:
            task_id, kind = m.group(1), m.group(2)
            if not TASK_ID_RE.match(task_id):
                self.send_json(400, {"error": "bad task id"})
                return
            cmd = {
                "status": ["task", "status", SANDBOX, "--task-id", task_id],
                "result": ["task", "result", SANDBOX, "--task-id", task_id],
                "events": ["task", "events", SANDBOX, "--task-id", task_id, "--limit", "80"],
                "feedback": ["task", "feedback", "list", SANDBOX, "--task-id", task_id],
            }[kind]
            code, data, out, err = noca_json(cmd)
            if kind == "status" and isinstance(data, dict):
                compact = compact_status(data)
                payload = {
                    "ok": code == 0,
                    "compact": compact,
                    "task": data,
                    "answer": compact.get("answer"),
                    "done": is_done(compact),
                }
            elif kind == "result":
                payload = {
                    "ok": code == 0,
                    "data": data,
                    "answer": extract_answer(data) or extract_answer(parse_json(out)),
                    "stdout": out[-4000:] if data is None else None,
                }
            else:
                payload = {"ok": code == 0, "data": data, "stdout": out[-4000:] if data is None else None}
            if code != 0:
                payload["stderr"] = (err or out)[-2000:]
            self.send_json(200 if code == 0 else 502, payload)
            return
        m = re.fullmatch(r"/api/tasks/([^/]+)", path)
        if m:
            task_id = m.group(1)
            if not TASK_ID_RE.match(task_id):
                self.send_json(400, {"error": "bad task id"})
                return
            snap = task_snapshot(task_id)
            self.send_json(200 if snap.get("ok") else 502, snap)
            return
        self.send_json(404, {"error": "not found"})

    def handle_post(self, path: str, body: dict) -> None:
        if path in ("/api/desktop", "/api/desktop/live"):
            try:
                start_lan_tunnel()
            except Exception as exc:
                self.send_json(502, desktop_payload(False, {"error": str(exc)}))
                return
            info = desktop_payload(True)
            info["ok"] = True
            self.send_json(200, info)
            return
        if path == "/api/tasks":
            task_id = str(body.get("task_id") or "").strip()
            query = str(body.get("query") or "").strip()
            approve = bool(body.get("approve_tools", True))
            if not task_id:
                task_id = datetime.now().strftime("job-%Y%m%d-%H%M%S")
            if not TASK_ID_RE.match(task_id):
                self.send_json(400, {"error": "task_id must be letters, digits, dot, underscore, hyphen"})
                return
            if not query or len(query) > 8000:
                self.send_json(400, {"error": "query required (max 8000 chars)"})
                return
            args = ["task", "start", SANDBOX, "--task-id", task_id, "--query", query]
            if approve:
                args.append("--approve-tools")
            code, out, err = run_noca(args, timeout=120)
            self.send_json(
                200 if code == 0 else 502,
                {"ok": code == 0, "task_id": task_id, "stdout": out[-4000:], "stderr": err[-2000:]},
            )
            return
        m = re.fullmatch(r"/api/tasks/([^/]+)/(stop|resume|respond|pause)", path)
        if not m:
            self.send_json(404, {"error": "not found"})
            return
        task_id, action = m.group(1), m.group(2)
        if not TASK_ID_RE.match(task_id):
            self.send_json(400, {"error": "bad task id"})
            return
        if action == "stop":
            code, out, err = run_noca(["task", "stop", SANDBOX, "--task-id", task_id])
        elif action == "pause":
            code, out, err = run_noca(["task", "pause", SANDBOX, "--task-id", task_id])
        elif action == "resume":
            code, out, err = run_noca(["task", "start", SANDBOX, "--task-id", task_id])
        else:
            request_id = str(body.get("request_id") or "").strip()
            decision = str(body.get("decision") or "").strip()
            message = str(body.get("message") or "").strip()
            if not request_id:
                self.send_json(400, {"error": "request_id required"})
                return
            args = ["task", "respond", SANDBOX, "--task-id", task_id, "--request-id", request_id]
            if message:
                args.extend(["--message", message])
            elif decision in ("approve", "deny"):
                args.extend(["--decision", decision])
            else:
                self.send_json(400, {"error": "decision must be approve or deny, or send message"})
                return
            code, out, err = run_noca(args)
            if code == 0:
                r2, o2, e2 = run_noca(["task", "start", SANDBOX, "--task-id", task_id])
                out += "\n" + o2
                err += "\n" + e2
                blob = ((e2 or "") + " " + (o2 or "")).lower()
                if r2 != 0 and "terminal_task" not in blob and "runner_active" not in blob:
                    code = r2
        self.send_json(
            200 if code == 0 else 502,
            {"ok": code == 0, "stdout": out[-4000:], "stderr": err[-2000:]},
        )


def main() -> None:
    server = ThreadingHTTPServer((BIND, PORT), Handler)
    print(f"noca-console listening on http://{BIND}:{PORT} sandbox={SANDBOX}", flush=True)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()


if __name__ == "__main__":
    main()
