#!/usr/bin/env bash
# Install the heartbeat agent on this host. Run as root from the agent/ folder.
set -euo pipefail
[[ $EUID -eq 0 ]] || { echo "Run as root" >&2; exit 1; }
cd "$(dirname "$0")"
install -m 755 homelab-heartbeat.py /usr/local/bin/homelab-heartbeat.py
install -m 644 homelab-heartbeat.service homelab-heartbeat.timer /etc/systemd/system/
if [[ ! -f /etc/homelab-heartbeat.env ]]; then
  install -m 600 homelab-heartbeat.env.example /etc/homelab-heartbeat.env
  echo "Edit /etc/homelab-heartbeat.env (HOST_LABEL, N8N_WEBHOOK_URL, HEARTBEAT_TOKEN), then re-run."
  exit 0
fi
python3 /usr/local/bin/homelab-heartbeat.py --dry-run >/dev/null
systemctl daemon-reload
systemctl enable --now homelab-heartbeat.timer
systemctl start homelab-heartbeat.service && echo "First heartbeat sent." || echo "Heartbeat failed: journalctl -u homelab-heartbeat"
