# homelab-monitor

**Homelab monitoring with nothing but n8n, a 150-line Python agent and Signal.** No Prometheus, no Grafana, no extra database. You get a message on your phone when something breaks, one more while it stays broken, and a ✅ when it's fixed.

```
🏠 homelab

🔴 ALERT
⚠️ pi5: disk / at 88%
🔒 pi5: NAS /srv/nas is locked. Run: sudo unlock-nas.sh
📦 pi5: container jellyfin is exited
```
```
🏠 homelab

✅ RESOLVED
🔒 pi5: NAS /srv/nas is locked. Run: sudo unlock-nas.sh (after 7m)
📦 pi5: container jellyfin is exited (after 7m)
```

## How it works

```mermaid
flowchart LR
    subgraph Hosts
      A1[pi5<br/>homelab-heartbeat.py] 
      A2[vps<br/>homelab-heartbeat.py]
    end
    A1 -- every 2 min<br/>POST + token --> W
    A2 -- every 2 min<br/>over the tailnet --> W
    subgraph n8n
      W[Heartbeat webhook] --> EH[Evaluate heartbeat]
      S[Every 5 minutes] --> T[Targets] --> H[HTTP check] --> EC[Evaluate checks]
      EH --> F[Format for Signal]
      EC --> F
      F --> SG[Send to Signal]
      ST[(workflow static data<br/>alert state)] -.- EH & EC
    end
    SG --> P[📱 Signal]
```

**Two sources of truth:**
1. **Push.** A tiny agent on each host reports disk usage, an encrypted NAS that's still locked after a reboot, stopped or unhealthy containers, failed systemd units, memory, CPU temperature and pending reboots.
2. **Pull.** n8n probes each service's health endpoint every 5 minutes. A service only alerts after **two failures in a row**, so a single blip doesn't wake you up. 401/403/302 count as *up*: the service is alive, it just wants a login.

A host that stops reporting for 10 minutes raises `💀 no heartbeat`. That covers the cases where the agent can't tell you anything: host down, network down, agent broken.

**Alert state lives in n8n's workflow static data.** Each problem has a stable key (`pi5:disk:/`, `http:nextcloud`, `vps:heartbeat`…). New keys fire, unchanged keys stay silent, keys open for longer than 6 h send a reminder, and keys that disappear send a ✅ with how long the problem lasted. Each run sends at most one Signal message.

## What it alerts on

| Check | Default threshold |
|---|---|
| Disk usage | ⚠️ 85 %, 🔥 95 % |
| Encrypted NAS not mounted | always |
| Container `exited` / `dead` / `restarting` / `unhealthy` | always (ignore list for intentionally stopped ones) |
| Failed systemd units | always |
| Memory | 92 % |
| CPU temperature | 75 °C |
| `/var/run/reboot-required` | always |
| Service health endpoint | no answer or HTTP 5xx, twice in a row |
| Host silent | 10 min |

## Setup

**Requirements:** n8n, plus [signal-cli-rest-api](https://github.com/bbernhard/signal-cli-rest-api) on a network n8n can reach, with a registered number.

**1. Import the workflow.** In n8n: *Create workflow → ⋯ → Import from file →* [`n8n/homelab-monitor.json`](n8n/homelab-monitor.json). Then edit three nodes:

| Node | Set |
|---|---|
| **Format for Signal** | `SIGNAL_URL`, `FROM` (your signal-api number), `TO` (phone numbers, account UUIDs or `group.…` ids) |
| **Targets** | your service URLs and health paths |
| **Evaluate heartbeat** | `TOKEN`: a long random string (`openssl rand -hex 24`) |

Run **Manual test** to check you get a Signal message, then **Publish/Activate**.

**2. Install the agent** on each host (Python 3, stdlib only):
```bash
git clone https://github.com/Alh1nai/homelab-monitor && cd homelab-monitor/agent
sudo bash install.sh                 # creates /etc/homelab-heartbeat.env
sudo nano /etc/homelab-heartbeat.env # HOST_LABEL, N8N_WEBHOOK_URL, HEARTBEAT_TOKEN, ...
sudo bash install.sh                 # enables the 2-minute timer and sends the first heartbeat
```
Preview what a host will send without sending it:
```bash
python3 /usr/local/bin/homelab-heartbeat.py --dry-run
```

> **Webhook reachability:** if your reverse proxy blocks `/webhook/*` from the internet (it should), point the agent at n8n *directly*: `http://127.0.0.1:5678/...` on the n8n host, and its tailnet/VPN IP from other hosts.

## Security notes

- The webhook drops any report without the shared `X-Heartbeat-Token`, so strangers can't inject fake alerts or silence real ones.
- The agent only reads: `docker ps`, `systemctl --failed`, `/proc`, `/sys`. It needs no inbound ports.
- `signal-api` doesn't need to be published at all. Put it on an internal Docker network shared only with n8n.

## Development

The Code-node JavaScript lives in real files under [`n8n/code/`](n8n/code) so it can be tested and diffed. [`n8n/build.py`](n8n/build.py) embeds it into the importable workflow JSON.

```bash
node tests/test_logic.mjs      # fire → dedupe → remind → resolve, blips, stale hosts, bad tokens
python3 n8n/build.py           # rebuild n8n/homelab-monitor.json after editing code/*.js
```

```
├── agent/
│   ├── homelab-heartbeat.py            # the host agent
│   ├── homelab-heartbeat.{service,timer}
│   ├── homelab-heartbeat.env.example
│   └── install.sh
├── n8n/
│   ├── code/*.js                       # Code-node sources
│   ├── build.py                        # code/*.js → workflow JSON
│   └── homelab-monitor.json            # import this into n8n
└── tests/test_logic.mjs
```

## License

MIT
