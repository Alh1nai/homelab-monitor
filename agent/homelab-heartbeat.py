#!/usr/bin/env python3
"""Send a small health report from this host to the n8n monitor.

Stdlib only. Runs every 2 minutes from a systemd timer. Reads its settings
from /etc/homelab-heartbeat.env (see homelab-heartbeat.env.example).

Reports: disk usage, NAS mounted/locked, stopped or unhealthy containers,
failed systemd units, memory, CPU temperature, load, uptime, reboot-required.
"""

from __future__ import annotations

import json
import os
import shutil
import socket
import subprocess
import sys
import urllib.error
import urllib.request

ENV_FILE = os.environ.get("HEARTBEAT_ENV", "/etc/homelab-heartbeat.env")


def load_env(path: str) -> dict[str, str]:
    cfg: dict[str, str] = {}
    try:
        with open(path, encoding="utf-8") as fh:
            for line in fh:
                line = line.strip()
                if line and not line.startswith("#") and "=" in line:
                    k, v = line.split("=", 1)
                    cfg[k.strip()] = v.strip().strip('"').strip("'")
    except FileNotFoundError:
        pass
    cfg.update({k: v for k, v in os.environ.items() if k.startswith(("HEARTBEAT_", "N8N_", "HOST_", "DISK_", "NAS_", "IGNORE_"))})
    return cfg


def run(cmd: list[str], timeout: int = 15) -> str:
    try:
        return subprocess.run(cmd, capture_output=True, text=True, timeout=timeout, check=False).stdout
    except (FileNotFoundError, subprocess.TimeoutExpired):
        return ""


def disks(mounts: list[str]) -> list[dict]:
    out = []
    for m in mounts:
        if not os.path.ismount(m) and m != "/":
            continue  # an unmounted NAS is reported separately, not as 0% full
        u = shutil.disk_usage(m)
        out.append({"mount": m, "pct": round(u.used / u.total * 100), "free_gb": round(u.free / 1e9, 1)})
    return out


def containers(ignore: set[str]) -> list[dict]:
    down = []
    for line in run(["docker", "ps", "-a", "--format", "{{json .}}"]).splitlines():
        try:
            c = json.loads(line)
        except json.JSONDecodeError:
            continue
        name = c.get("Names", "").split(",")[0]
        state = c.get("State", "")
        status = c.get("Status", "")
        if name in ignore:
            continue
        if state in ("exited", "dead", "restarting"):
            down.append({"name": name, "state": state})
        elif "(unhealthy)" in status:
            down.append({"name": name, "state": "unhealthy"})
    return down


def failed_units() -> list[str]:
    out = run(["systemctl", "--failed", "--no-legend", "--plain"])
    return [line.split()[0] for line in out.splitlines() if line.strip()]


def mem_pct() -> int | None:
    try:
        info = {}
        with open("/proc/meminfo") as fh:
            for line in fh:
                k, v = line.split(":", 1)
                info[k] = int(v.split()[0])
        return round((1 - info["MemAvailable"] / info["MemTotal"]) * 100)
    except (OSError, KeyError, ValueError):
        return None


def temp_c() -> float | None:
    try:
        with open("/sys/class/thermal/thermal_zone0/temp") as fh:
            return round(int(fh.read().strip()) / 1000, 1)
    except (OSError, ValueError):
        return None


def uptime_h() -> float | None:
    try:
        with open("/proc/uptime") as fh:
            return round(float(fh.read().split()[0]) / 3600, 1)
    except (OSError, ValueError):
        return None


def load1() -> float | None:
    try:
        return os.getloadavg()[0]
    except OSError:
        return None


def build_report(cfg: dict[str, str]) -> dict:
    mounts = cfg.get("DISK_MOUNTS", "/").split()
    nas_path = cfg.get("NAS_PATH", "")
    ignore = set(cfg.get("IGNORE_CONTAINERS", "").split())
    report = {
        "host": cfg.get("HOST_LABEL") or socket.gethostname(),
        "disks": disks(mounts),
        "containers_down": containers(ignore),
        "failed_units": failed_units(),
        "mem_pct": mem_pct(),
        "temp_c": temp_c(),
        "load1": load1(),
        "uptime_h": uptime_h(),
        "reboot_required": os.path.exists("/var/run/reboot-required"),
    }
    if nas_path:
        report["nas"] = {"path": nas_path, "expected": True, "mounted": os.path.ismount(nas_path)}
    return report


def main() -> int:
    cfg = load_env(ENV_FILE)
    url, token = cfg.get("N8N_WEBHOOK_URL"), cfg.get("HEARTBEAT_TOKEN")
    report = build_report(cfg)

    if "--dry-run" in sys.argv or not url:
        print(json.dumps(report, indent=2))
        return 0 if "--dry-run" in sys.argv else 2

    req = urllib.request.Request(
        url,
        data=json.dumps(report).encode(),
        headers={"Content-Type": "application/json", "X-Heartbeat-Token": token or ""},
        method="POST",
    )
    try:
        with urllib.request.urlopen(req, timeout=10) as resp:
            return 0 if resp.status < 300 else 1
    except (urllib.error.URLError, TimeoutError) as e:
        print(f"heartbeat failed: {e}", file=sys.stderr)
        return 1


if __name__ == "__main__":
    sys.exit(main())
