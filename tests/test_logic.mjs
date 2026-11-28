// Runs the n8n Code-node scripts outside n8n with a fake $input / static data,
// so the alert logic (fire → dedupe → remind → resolve) can be tested.
//   node tests/test_logic.mjs
import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';

const dir = new URL('../n8n/code/', import.meta.url);
const src = (f) => readFileSync(new URL(f, dir), 'utf8');

function runNode(file, { input = [], staticData, nodes = {}, now }, patch = (s) => s) {
  const body = patch(src(file));
  const realNow = Date.now;
  if (now) Date.now = () => now;
  try {
    const fn = new Function('$input', '$getWorkflowStaticData', '$', body);
    return fn(
      { all: () => input.map((json) => ({ json })) },
      () => staticData,
      (name) => ({ all: () => (nodes[name] || []).map((json) => ({ json })) }),
    );
  } finally {
    Date.now = realNow;
  }
}

const TOKEN = 'test-token';
const withToken = (s) => s.replace("const TOKEN = 'CHANGE_ME';", `const TOKEN = '${TOKEN}';`);
const hb = (body, token = TOKEN) => [{ headers: { 'x-heartbeat-token': token }, body }];
const healthy = { host: 'pi5', disks: [{ mount: '/', pct: 40 }], containers_down: [], failed_units: [], mem_pct: 30, temp_c: 50, nas: { path: '/srv/nas', expected: true, mounted: true } };

let t = 1_700_000_000_000;
const state = {};
const step = (ms) => (t += ms);

// 1. healthy heartbeat → no message, host recorded
let out = runNode('evaluate-heartbeat.js', { input: hb(healthy), staticData: state, now: t }, withToken);
assert.deepEqual(out, []);
assert.ok(state.hosts.pi5);

// 2. wrong token → ignored completely
out = runNode('evaluate-heartbeat.js', { input: hb({ ...healthy, host: 'evil', disks: [{ mount: '/', pct: 99 }] }, 'nope'), staticData: state, now: step(1000) }, withToken);
assert.deepEqual(out, []);
assert.equal(state.hosts.evil, undefined);

// 3. NAS locked + container down + disk warn → one message with 3 alert lines
const bad = { ...healthy, disks: [{ mount: '/', pct: 88 }], containers_down: [{ name: 'jellyfin', state: 'exited' }], nas: { path: '/srv/nas', expected: true, mounted: false } };
out = runNode('evaluate-heartbeat.js', { input: hb(bad), staticData: state, now: step(60e3) }, withToken);
assert.equal(out.length, 1);
const msg = out[0].json.message;
assert.match(msg, /🔴 ALERT/);
assert.match(msg, /NAS \/srv\/nas is locked/);
assert.match(msg, /container jellyfin is exited/);
assert.match(msg, /⚠️ pi5: disk \/ at 88%/);
console.log('--- fired message ---\n' + msg);

// 4. same state again 2 min later → silent (deduped)
out = runNode('evaluate-heartbeat.js', { input: hb(bad), staticData: state, now: step(120e3) }, withToken);
assert.deepEqual(out, []);

// 5. 7h later still broken → reminder
out = runNode('evaluate-heartbeat.js', { input: hb(bad), staticData: state, now: step(7 * 3600e3) }, withToken);
assert.match(out[0].json.message, /⏰ STILL FIRING/);

// 6. disk escalates to critical → text updates silently (same key), no new alert
out = runNode('evaluate-heartbeat.js', { input: hb({ ...bad, disks: [{ mount: '/', pct: 96 }] }), staticData: state, now: step(60e3) }, withToken);
assert.deepEqual(out, []);
assert.match(state.alerts['pi5:disk:/'].text, /🔥/);

// 7. everything fixed → RESOLVED with all 3
out = runNode('evaluate-heartbeat.js', { input: hb(healthy), staticData: state, now: step(60e3) }, withToken);
assert.match(out[0].json.message, /✅ RESOLVED/);
assert.equal((out[0].json.message.match(/\(after /g) || []).length, 3);
assert.equal(Object.keys(state.alerts).length, 0);
console.log('--- resolved message ---\n' + out[0].json.message);

// keep pi5 reporting during the HTTP scenarios
const beat = () => runNode('evaluate-heartbeat.js', { input: hb(healthy), staticData: state, now: t }, withToken);

// 8. HTTP checks: one blip doesn't alert, second failure does
const targets = [{ name: 'n8n', url: 'x' }, { name: 'nextcloud', url: 'y' }];
const httpDown = [{ statusCode: 200 }, { error: { message: 'ECONNREFUSED' } }];
step(5 * 60e3); beat();
out = runNode('evaluate-checks.js', { input: httpDown, staticData: state, nodes: { Targets: targets }, now: t });
assert.deepEqual(out, [], 'first failure is only a blip');
step(5 * 60e3); beat();
out = runNode('evaluate-checks.js', { input: httpDown, staticData: state, nodes: { Targets: targets }, now: t });
assert.match(out[0].json.message, /nextcloud is DOWN \(ECONNREFUSED\)/);

// 9. 401/302 counts as up; 502 counts as down
step(5 * 60e3); beat();
out = runNode('evaluate-checks.js', { input: [{ statusCode: 401 }, { statusCode: 302 }], staticData: state, nodes: { Targets: targets }, now: t });
assert.match(out[0].json.message, /✅ RESOLVED[\s\S]*nextcloud/);
assert.doesNotMatch(out[0].json.message, /heartbeat/);
state.fails = {};
for (let k = 0; k < 2; k++) out = runNode('evaluate-checks.js', { input: [{ statusCode: 200 }, { statusCode: 502 }], staticData: state, nodes: { Targets: targets }, now: t });
assert.match(out[0].json.message, /nextcloud is DOWN \(HTTP 502\)/);
out = runNode('evaluate-checks.js', { input: [{ statusCode: 200 }, { statusCode: 200 }], staticData: state, nodes: { Targets: targets }, now: t });
assert.match(out[0].json.message, /✅ RESOLVED/);

// 10. stale host: pi5 last beat >10 min ago → 💀, next heartbeat resolves it
out = runNode('evaluate-checks.js', { input: [{ statusCode: 200 }, { statusCode: 200 }], staticData: state, nodes: { Targets: targets }, now: step(20 * 60e3) });
assert.match(out[0].json.message, /💀 pi5: no heartbeat/);
out = runNode('evaluate-heartbeat.js', { input: hb(healthy), staticData: state, now: step(60e3) }, withToken);
assert.match(out[0].json.message, /✅ RESOLVED[\s\S]*no heartbeat/);

// 11. formatter
out = runNode('format-signal.js', { input: [{ message: 'hi' }], staticData: {} });
assert.equal(out[0].json.number, '+10000000000');
assert.match(out[0].json.message, /^🏠 homelab\n\nhi$/);

console.log('\nall 11 scenarios passed');
