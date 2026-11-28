// ── Evaluate checks ─────────────────────────────────────────────────
// Runs after the HTTP checks. Also raises an alert for any host whose
// heartbeat agent has gone quiet (host down, network down, or agent broken).

// ===== settings =====
const STALE_MINUTES = 10;         // agent sends every 2 min, so 10 min = 5 missed beats
const FAILS_BEFORE_ALERT = 2;     // consecutive failed checks before alerting (avoids blips)
const REMIND_HOURS = 6;
// ====================

const state = $getWorkflowStaticData('global');
state.hosts = state.hosts || {};
state.alerts = state.alerts || {};
state.fails = state.fails || {};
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

const firing = {};

// HTTP results line up 1:1 with the Targets items.
const targets = $('Targets').all();
$input.all().forEach((item, i) => {
  const t = targets[i] ? targets[i].json : { name: `target-${i}` };
  const r = item.json;
  const code = r.statusCode;
  const down = r.error !== undefined || code === undefined || code >= 500;
  const key = `http:${t.name}`;
  state.fails[key] = down ? (state.fails[key] || 0) + 1 : 0;
  if (down && state.fails[key] >= FAILS_BEFORE_ALERT) {
    const why = r.error ? (r.error.message || 'no answer') : `HTTP ${code}`;
    firing[key] = `🌐 ${t.name} is DOWN (${String(why).slice(0, 80)})`;
  }
});

// Silent hosts
for (const [host, h] of Object.entries(state.hosts)) {
  if (now - h.last > STALE_MINUTES * 60e3) {
    firing[`${host}:heartbeat`] = `💀 ${host}: no heartbeat for ${ago(now - h.last)}`;
  }
}

reconcile((k) => k.startsWith('http:') || k.endsWith(':heartbeat'), firing);

if (!lines.fired.length && !lines.resolved.length && !lines.reminded.length) return [];

const parts = [];
if (lines.fired.length) parts.push('🔴 ALERT\n' + lines.fired.join('\n'));
if (lines.reminded.length) parts.push('⏰ STILL FIRING\n' + lines.reminded.join('\n'));
if (lines.resolved.length) parts.push('✅ RESOLVED\n' + lines.resolved.join('\n'));
return [{ json: { message: parts.join('\n\n') } }];
