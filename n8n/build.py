#!/usr/bin/env python3
"""Assemble homelab-monitor.json (an importable n8n workflow) from code/*.js.

Keeping the JavaScript in real .js files makes it testable and diff-able;
this script embeds it into the workflow JSON.

    python3 build.py                      # placeholders (for the repo)
    python3 build.py --token XYZ -o out.json
"""

import argparse
import json
import uuid
from pathlib import Path

HERE = Path(__file__).parent
code = {p.stem: p.read_text() for p in (HERE / "code").glob("*.js")}


def node(name, type_, version, pos, params, **extra):
    n = {"parameters": params, "id": str(uuid.uuid5(uuid.NAMESPACE_URL, "homelab-monitor/" + name)),
         "name": name, "type": type_, "typeVersion": version, "position": pos}
    n.update(extra)
    return n


def code_node(name, pos, src):
    return node(name, "n8n-nodes-base.code", 2, pos, {"jsCode": src})


def build(token: str) -> dict:
    hb = code["evaluate-heartbeat"].replace("const TOKEN = 'CHANGE_ME';", f"const TOKEN = '{token}';")
    nodes = [
        node("Note", "n8n-nodes-base.stickyNote", 1, [-80, -260], {
            "content": "## 🏠 Homelab monitor → Signal\n"
                       "1. **Format for Signal**: set FROM / TO numbers\n"
                       "2. **Targets**: set your URLs\n"
                       "3. **Evaluate heartbeat**: TOKEN must match the agent's HEARTBEAT_TOKEN\n"
                       "4. Run **Manual test** once, then **Activate**",
            "height": 220, "width": 420}),
        node("Heartbeat webhook", "n8n-nodes-base.webhook", 2, [0, 0], {
            "httpMethod": "POST", "path": "homelab-heartbeat", "responseMode": "onReceived", "options": {}},
            webhookId=str(uuid.uuid5(uuid.NAMESPACE_URL, "homelab-monitor/webhook"))),
        code_node("Evaluate heartbeat", [240, 0], hb),
        node("Every 5 minutes", "n8n-nodes-base.scheduleTrigger", 1.2, [0, 220], {
            "rule": {"interval": [{"field": "minutes", "minutesInterval": 5}]}}),
        code_node("Targets", [240, 220], code["targets"]),
        node("HTTP check", "n8n-nodes-base.httpRequest", 4.2, [460, 220], {
            "url": "={{ $json.url }}",
            "options": {
                "timeout": 10000,
                "allowUnauthorizedCerts": True,
                "response": {"response": {"fullResponse": True, "neverError": True, "responseFormat": "text"}},
            }}, onError="continueRegularOutput", alwaysOutputData=True),
        code_node("Evaluate checks", [680, 220], code["evaluate-checks"]),
        node("Manual test", "n8n-nodes-base.manualTrigger", 1, [0, 440], {}),
        code_node("Test message", [240, 440],
                  "return [{ json: { message: '✅ Test: n8n → Signal works. Monitoring is wired up.' } }];"),
        code_node("Format for Signal", [900, 220], code["format-signal"]),
        node("Send to Signal", "n8n-nodes-base.httpRequest", 4.2, [1120, 220], {
            "method": "POST",
            "url": "={{ $json.signal_url }}",
            "sendBody": True,
            "specifyBody": "json",
            "jsonBody": "={{ JSON.stringify({ number: $json.number, recipients: $json.recipients, message: $json.message }) }}",
            "options": {"timeout": 15000}}),
    ]

    def link(a, b):
        return {a: {"main": [[{"node": b, "type": "main", "index": 0}]]}}

    connections = {}
    for a, b in [("Heartbeat webhook", "Evaluate heartbeat"), ("Evaluate heartbeat", "Format for Signal"),
                 ("Every 5 minutes", "Targets"), ("Targets", "HTTP check"), ("HTTP check", "Evaluate checks"),
                 ("Evaluate checks", "Format for Signal"), ("Manual test", "Test message"),
                 ("Test message", "Format for Signal"), ("Format for Signal", "Send to Signal")]:
        connections.update(link(a, b))

    return {"name": "Homelab monitor → Signal", "nodes": nodes, "connections": connections,
            "settings": {"executionOrder": "v1", "saveDataSuccessExecution": "none"}, "pinData": {}}


if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    ap.add_argument("--token", default="CHANGE_ME")
    ap.add_argument("-o", "--output", default=str(HERE / "homelab-monitor.json"))
    a = ap.parse_args()
    Path(a.output).write_text(json.dumps(build(a.token), indent=2, ensure_ascii=False) + "\n")
    print(f"wrote {a.output}")
