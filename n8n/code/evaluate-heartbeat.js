// ── Evaluate heartbeat ──────────────────────────────────────────────
// Input: POST /webhook/homelab-heartbeat from agent/homelab-heartbeat.py
// Output: at most one item { message } when something changed, else nothing.

// ===== settings =====
const TOKEN = 'CHANGE_ME';        // same value as HEARTBEAT_TOKEN in the agent's env file
const DISK_WARN = 85;              // %
const DISK_CRIT = 95;              // %
const MEM_WARN = 92;               // %
const TEMP_WARN = 75;              // °C (Pi 5 throttles around 85)
const REMIND_HOURS = 6;            // re-send a still-firing alert this often
// ====================

const state = $getWorkflowStaticData('global');
state.hosts = state.hosts || {};
state.alerts = state.alerts || {};
const now = Date.now();
const lines = { fired: [], resolved: [], reminded: [] };

function ago(ms) {
  const m = Math.round(ms / 60000);
  return m < 90 ? `${m}m` : `${Math.round(m / 60)}h`;
}

function reconcile(owns, firing) {
  for (const [key, text] of Object.entries(firing)) {
    const a = state.alerts[key];
    if (!a) {
      state.alerts[key] = { text, since: now, notified: now };
      lines.fired.push(text);
    } else {
      a.text = text;
      if (now - a.notified > REMIND_HOURS * 3600e3) {
        a.notified = now;
        lines.reminded.push(`${text} (for ${ago(now - a.since)})`);
      }
    }
  }
  for (const key of Object.keys(state.alerts)) {
    if (owns(key) && !(key in firing)) {
      lines.resolved.push(`${state.alerts[key].text} (after ${ago(now - state.alerts[key].since)})`);
      delete state.alerts[key];
    }
  }
}

for (const item of $input.all()) {
  const headers = item.json.headers || {};
  const b = item.json.body || {};
  if (headers['x-heartbeat-token'] !== TOKEN || !b.host) continue; // ignore strangers

  const host = String(b.host).replace(/[^\w.-]/g, '').slice(0, 40);
  state.hosts[host] = {
    last: now,
    uptime_h: b.uptime_h,
    load1: b.load1,
    mem_pct: b.mem_pct,
    temp_c: b.temp_c,
  };

  const firing = {};
  for (const d of b.disks || []) {
    if (d.pct >= DISK_CRIT) firing[`${host}:disk:${d.mount}`] = `🔥 ${host}: disk ${d.mount} at ${d.pct}%`;
    else if (d.pct >= DISK_WARN) firing[`${host}:disk:${d.mount}`] = `⚠️ ${host}: disk ${d.mount} at ${d.pct}%`;
  }
  if (b.nas && b.nas.expected && !b.nas.mounted) {
    firing[`${host}:nas`] = `🔒 ${host}: NAS ${b.nas.path} is locked. Run: sudo unlock-nas.sh`;
  }
  for (const c of b.containers_down || []) {
    firing[`${host}:ctr:${c.name}`] = `📦 ${host}: container ${c.name} is ${c.state}`;
  }
  for (const u of b.failed_units || []) {
    firing[`${host}:unit:${u}`] = `⚙️ ${host}: systemd unit ${u} failed`;
  }
  if (b.mem_pct >= MEM_WARN) firing[`${host}:mem`] = `🧠 ${host}: memory at ${b.mem_pct}%`;
  if (b.temp_c >= TEMP_WARN) firing[`${host}:temp`] = `🌡️ ${host}: CPU at ${b.temp_c}°C`;
  if (b.reboot_required) firing[`${host}:reboot`] = `🔁 ${host}: reboot required after updates`;

  // This host just reported in, so its own ":heartbeat" alert (if any) resolves here too.
  reconcile((k) => k.startsWith(`${host}:`), firing);
}

if (!lines.fired.length && !lines.resolved.length && !lines.reminded.length) return [];

const parts = [];
if (lines.fired.length) parts.push('🔴 ALERT\n' + lines.fired.join('\n'));
if (lines.reminded.length) parts.push('⏰ STILL FIRING\n' + lines.reminded.join('\n'));
if (lines.resolved.length) parts.push('✅ RESOLVED\n' + lines.resolved.join('\n'));
return [{ json: { message: parts.join('\n\n') } }];
