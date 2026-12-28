// End-to-end test: fake Intervals.icu + wrangler dev + full OAuth flow.
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { createHash, randomBytes } from 'node:crypto';
import assert from 'node:assert';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const calls = [];
const march = (id, date, extra) => ({ id, start_date_local: `${date}T08:00:00`, type: 'Run', ...extra });
function reply(url) {
  if (url.includes('oldest=2026-03-02')) {
    if (url.includes('/activities')) return [march('a', '2026-03-03', { moving_time: 3600, distance: 12000, icu_training_load: 60, paired_event_id: 21 }),
      march('b', '2026-03-10', { moving_time: 3600, distance: 10000, icu_training_load: 50 })];
    if (url.includes('/events')) return [march(21, '2026-03-03', { category: 'WORKOUT', icu_training_load: 65 }), march(22, '2026-03-05', { category: 'WORKOUT', name: 'Missed' })];
    return [{ id: '2026-03-02', ctl: 20, atl: 22, sleepSecs: 25200 }];
  }
  if (url.endsWith('/events/9')) return { id: 9, category: 'WORKOUT', workout_doc: { steps: [{ reps: 2, steps: [{ distance: 1000, pace: { value: 100, units: '%pace' } }, { duration: 120 }] }] } };
  if (url.includes('/activity/i50/streams')) {
    const time = Array.from({ length: 181 }, (_, i) => i * 10);
    return [{ type: 'time', data: time }, { type: 'distance', data: time.map((t) => t * (10 / 3)) },
      { type: 'heartrate', data: time.map((t) => (t < 900 ? 140 : 155)) }];
  }
  if (url.includes('/activity/i50')) return { id: 'i50', paired_event_id: 9, icu_intervals: [1, 2, 3, 4].map(() => ({ type: 'WORK', moving_time: 240 })) };
  if (url.includes('/events?') || url.includes('/activities?oldest=2026-12-11')) return [];
  if (url.endsWith('/events/6')) return { id: 6, category: 'SEASON_START' };
  if (url.endsWith('/events/7')) return { id: 7, category: 'NOTE' };
  if (url.endsWith('/events/8')) return { id: 8, category: 'WORKOUT', start_date_local: '2026-12-28T00:00:00', end_date_local: '2026-12-29T00:00:00' };
  if (url.includes('/sport-settings/')) return { ftp: 260, threshold_pace: 4 };
  if (url.includes('/wellness/')) return { id: '2026-12-24', comments: 'old' };
  if (url.endsWith('/activity/i42')) return { id: 'i42', description: 'before' };
  if (url.includes('newest=2026-11-10')) return [
    ...[1, 2, 3, 4, 5].map((d) => ({ id: `2026-11-0${d}`, hrv: 60, restingHR: 48 })),
    { id: '2026-11-10', hrv: 45, restingHR: 55, sleepSecs: 18000, ctl: 40, atl: 45 }];
  if (url.includes('/wellness')) return [{ id: '2026-12-22', hrv: 55, empty: null, updated: 'x', sportInfo: [{ type: 'Ride', eftp: 225.3 }] }];
  if (url.includes('/activity/')) return { id: 'i42', secret: 'x', icu_intervals: [{ type: 'WORK', distance: 1000, average_heartrate: 180, start_index: 3 }] };
  if (url.includes('/pace-curves')) return { list: [{ label: '90 days', distance: [50, 1000, 1200], values: [8, 205, 260], activity_id: ['a', 'a', 'a'] }], activities: { a: { start_date_local: '2026-12-01T10:00:00' } } };
  if (url.endsWith('/athlete/i1')) return { email: 'x@example.com', city: 'x', icu_weight: 70, sportSettings: [{ types: ['Run'], lthr: 180, other: 1 }] };
  return { id: 1, empty: null };
}
const fake = createServer((req, res) => {
  let body = '';
  req.on('data', (c) => (body += c));
  req.on('end', () => {
    calls.push({ method: req.method, url: req.url, auth: req.headers.authorization, body });
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify(reply(req.url)));
  });
}).listen(8899);

const password = 'a-very-long-test-password';
const base = 'http://localhost:8787';
// Fresh local storage each run, so that the rate limit of a previous run is forgotten.
const state = mkdtempSync(join(tmpdir(), 'endurance-coach-'));
const dev = spawn('npx', ['wrangler', 'dev', '--port', '8787', '--var', `MCP_PASSWORD:${password}`,
  '--persist-to', state, '--var', 'INTERVALS_API_KEY:k', '--var', 'INTERVALS_ATHLETE_ID:i1', '--var', 'INTERVALS_BASE:http://localhost:8899'],
  { detached: true, stdio: ['ignore', 'pipe', 'pipe'] });
let log = '';
dev.stdout.on('data', (d) => (log += d));
dev.stderr.on('data', (d) => (log += d));

try {
  for (let i = 0; i < 60; i++) {
    try { await fetch(base); break; } catch { await new Promise((r) => setTimeout(r, 500)); }
  }
  assert.equal((await fetch(`${base}/mcp`, { method: 'POST' })).status, 401);

  const redirect = 'https://claude.ai/api/mcp/auth_callback';
  const reg = await (await fetch(`${base}/oauth/register`, { method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ client_name: 'Claude', redirect_uris: [redirect], token_endpoint_auth_method: 'none' }) })).json();
  const verifier = randomBytes(32).toString('base64url');
  const q = new URLSearchParams({ response_type: 'code', client_id: reg.client_id, redirect_uri: redirect, state: 's', scope: 'mcp',
    code_challenge: createHash('sha256').update(verifier).digest('base64url'), code_challenge_method: 'S256', resource: `${base}/mcp` });
  const page = await fetch(`${base}/authorize?${q}`);
  const html = await page.text();
  assert.equal(page.status, 200, html);
  const handle = html.match(/name="handle" value="([^"]+)"/)[1];
  const cookie = page.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ');
  const submit = (pw) => fetch(`${base}/authorize?${q}`, { method: 'POST', redirect: 'manual',
    headers: { cookie, origin: base }, body: new URLSearchParams({ handle, password: pw }) });
  assert.equal((await submit('faux')).status, 401);
  const ok = await submit(password);
  assert.equal(ok.status, 302, await ok.clone().text());
  const code = new URL(ok.headers.get('location')).searchParams.get('code');
  const tok = await (await fetch(`${base}/oauth/token`, { method: 'POST', body: new URLSearchParams({ grant_type: 'authorization_code',
    code, client_id: reg.client_id, redirect_uri: redirect, code_verifier: verifier, resource: `${base}/mcp` }) })).json();
  assert.ok(tok.access_token, JSON.stringify(tok));

  const rpc = async (method, params) => (await fetch(`${base}/mcp`, { method: 'POST',
    headers: { Authorization: `Bearer ${tok.access_token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) })).json();
  assert.equal((await rpc('initialize', { protocolVersion: '2025-06-18' })).result.protocolVersion, '2025-06-18');
  assert.equal((await rpc('tools/list')).result.tools.length, 30);
  const call = async (name, args) => (await rpc('tools/call', { name, arguments: args })).result;
  assert.equal((await call('get_wellness', { oldest: '2026-12-01', newest: '2026-12-22' })).content[0].text, '[{"id":"2026-12-22","hrv":55,"ride_eftp":225}]');
  assert.equal((await call('get_profile', {})).content[0].text,
    '{"icu_weight":70,"threshold_pace_unit":"m/s","sportSettings":[{"types":["Run"],"lthr":180}]}');
  assert.equal((await call('get_activity_detail', { id: 'i42' })).content[0].text,
    '{"id":"i42","intervals":[{"type":"WORK","distance":1000,"average_heartrate":180}]}');
  assert.ok(calls.at(-1).url.endsWith('/api/v1/activity/i42?intervals=true'));
  assert.equal((await call('get_activity_detail', { id: '../athlete' })).isError, true);
  assert.deepEqual(JSON.parse((await call('get_best_efforts', {})).content[0].text)[0].efforts,
    [{ meters: 1000, seconds: 205, date: '2026-12-01' }, { meters: 1200, seconds: 260, date: '2026-12-01' }]);
  await call('create_workout', { date: '2026-12-23', name: 'Footing', sport: 'Run', steps: '- 30m Z2 HR' });
  assert.equal(calls.at(-1).method, 'POST');
  assert.equal(JSON.parse(calls.at(-1).body).start_date_local, '2026-12-23T00:00:00');
  assert.equal((await call('get_planned', { oldest: '2026-12-22', newest: '2026-12-31' })).content[0].text, '[]');
  await call('create_race', { date: '2027-04-25', name: 'Semi', sport: 'Run', steps: '- 21.1km 3:47/km Pace', priority: 'A' });
  assert.equal(JSON.parse(calls.at(-1).body).category, 'RACE_A');
  await call('create_race', { date: '2027-06-06', name: '70.3', sport: 'Triathlon', steps: 'Half', priority: 'A' });
  assert.equal(JSON.parse(calls.at(-1).body).type, 'Other');
  await call('create_workout', { date: '2026-12-28', name: 'Renfo', sport: 'WeightTraining', steps: 'Squats 4x8' });
  assert.equal(JSON.parse(calls.at(-1).body).type, 'WeightTraining');
  await call('get_power_curve', {});
  assert.ok(calls.at(-1).url.endsWith('/power-curves?type=Ride&curves=90d'));
  assert.equal((await call('delete_workout', { id: 6 })).isError, true);
  assert.ok(!calls.some((c) => c.method === 'DELETE'));
  assert.equal((await call('get_activities', { oldest: 'x', newest: 'y' })).isError, true);
  const json = async (name, args) => JSON.parse((await call(name, args)).content[0].text);
  const bad = await json('get_readiness', { date: '2026-11-10' });
  assert.equal(bad.verdict, 'red');
  assert.equal(bad.reasons.length, 3);
  assert.equal((await json('get_readiness', { date: '2026-11-20' })).verdict, 'unknown');
  const report = await json('check_setup', { today: '2026-12-24' });
  assert.ok(report.to_fix.some((m) => m.startsWith('No watch is linked')));
  const sent = () => JSON.parse(calls.at(-1).body);
  await call('move_workouts', { moves: [{ id: 8, date: '2026-12-31' }] });
  assert.deepEqual(sent(), { start_date_local: '2026-12-31T00:00:00', end_date_local: '2027-01-01T00:00:00' });
  await call('log_activity_feedback', { id: 'i42', rpe: 7, feel: 2, note: 'calf' });
  assert.deepEqual(sent(), { icu_rpe: 7, feel: 2, description: 'before\ncalf' });
  await call('log_wellness', { date: '2026-12-24', soreness: 3, comment: 'left calf' });
  assert.deepEqual(sent(), { soreness: 3, comments: 'old\nleft calf' });
  await call('add_unavailability', { start: '2027-01-18', end: '2027-01-29', type: 'HOLIDAY', name: 'School' });
  assert.equal(sent().end_date_local, '2027-01-30T00:00:00');
  await call('update_threshold', { sport: 'Run', threshold_pace: '4:00' });
  assert.ok(calls.at(-1).url.endsWith('/sport-settings/Run?recalcHrZones=false'));
  assert.equal(sent().threshold_pace, 1000 / 240);
  const writes = () => calls.filter((c) => c.method !== 'GET').length;
  const n = writes();
  assert.equal((await call('update_threshold', { sport: 'Ride', ftp: 2600 })).isError, true);
  assert.equal((await call('log_wellness', { date: '2026-12-24', fatigue: 9 })).isError, true);
  // One bad item: nothing at all is written.
  assert.equal((await call('move_workouts', { moves: [{ id: 8, date: '2026-12-31' }, { id: 7, date: '2026-12-31' }] })).isError, true);
  assert.equal(writes(), n);

  // 1.4: rules, review, comparison, splits and the new writes.
  assert.equal((await json('get_coaching_rules', {})).rules, '');
  await call('save_coaching_rules', { rules: ' No running at lunch ' });
  assert.equal((await json('get_coaching_rules', {})).rules, 'No running at lunch');
  const morning = await json('get_readiness', { date: '2026-11-10' });
  assert.equal(morning.coaching_rules, 'No running at lunch');
  // Resting HR alone is not enough to say "green".
  assert.equal((await json('get_readiness', { date: '2026-11-15' })).verdict, 'unknown');
  await call('save_coaching_rules', { rules: '' });
  assert.equal((await json('get_coaching_rules', {})).rules, '');

  const review = await json('review_period', { oldest: '2026-03-02', newest: '2026-03-15' });
  assert.deepEqual(review.totals, { Run: { count: 2, hours: 2, km: 22, load: 110 } });
  assert.equal(review.plan.sessions, 2);
  assert.equal(review.plan.done, 1);
  assert.equal(review.plan.missed[0].id, 22);
  assert.deepEqual(review.weeks.map((w) => [w.start, w.sessions]), [['2026-03-02', 1], ['2026-03-09', 1]]);
  assert.equal((await call('review_period', { oldest: '2024-01-01', newest: '2026-01-01' })).isError, true);

  const cmp = await json('compare_workout', { activity_id: 'i50' });
  assert.equal(cmp.aligned, true);
  assert.equal(cmp.steps.length, 4);
  assert.equal(cmp.steps[0].planned.meters, 1000);
  assert.equal(cmp.steps[0].done.seconds, 240);

  const split = await json('get_activity_splits', { id: 'i50' });
  assert.equal(split.splits.length, 6);
  assert.equal(split.splits[0].seconds_per_km, 300);
  assert.ok(split.heart_rate_drift_percent > 5);

  await call('create_workouts', { workouts: [{ date: '2026-12-29', name: 'A', sport: 'Run', steps: '- 30m Z2 HR' }, { date: '2026-12-30', name: 'B', sport: 'Swim', steps: '- 1000mtr' }] });
  assert.ok(calls.at(-1).url.endsWith('/events/bulk'));
  assert.equal(sent().length, 2);
  await call('add_note', { date: '2027-01-04', name: 'Base phase', for_week: true });
  assert.equal(sent().category, 'NOTE');
  await call('set_week_target', { date: '2027-01-07', sport: 'Run', hours: 3.5, km: 40 });
  assert.deepEqual([calls.at(-1).method, sent().start_date_local, sent().time_target, sent().distance_target], ['POST', '2027-01-04T00:00:00', 12600, 40000]);
  await call('add_activity', { date: '2026-12-28', sport: 'WeightTraining', name: 'Renfo', minutes: 45, rpe: 5 });
  assert.ok(calls.at(-1).url.endsWith('/activities/manual'));
  assert.equal(sent().moving_time, 2700);
  await call('mark_done', { id: 8 });
  assert.ok(calls.at(-1).url.endsWith('/events/8/mark-done'));
  await call('update_activity', { id: 'i42', name: 'Tempo', event_id: 8 });
  assert.deepEqual(sent(), { name: 'Tempo', paired_event_id: 8 });
  await call('get_gear', {});
  assert.ok(calls.at(-1).url.endsWith('/gear'));
  await call('log_wellness', { date: '2026-12-24', carbs_g: 420, kcal: 3000 });
  assert.deepEqual(sent(), { kcalConsumed: 3000, carbohydrates: 420 });
  const before = writes();
  assert.equal((await call('create_workouts', { workouts: [] })).isError, true);
  assert.equal((await call('add_activity', { date: '2026-12-28', sport: 'Run', name: 'x', minutes: -5 })).isError, true);
  assert.equal((await call('update_activity', { id: 'i42', event_id: 7 })).isError, true);
  assert.equal((await call('mark_done', { id: 7 })).isError, true);
  assert.equal(writes(), before);

  for (let i = 0; i < 4; i++) await submit('faux');
  assert.equal((await submit('faux')).status, 429);
  console.log('ALL TESTS PASSED');
} catch (e) {
  console.error(e.message, "\n", e.stack.split("\n").filter((l) => l.includes("e2e.mjs")).join("\n"), "\n", log.slice(-600));
  process.exitCode = 1;
} finally {
  process.kill(-dev.pid);
  fake.close();
  rmSync(state, { recursive: true, force: true, maxRetries: 5 });
}
