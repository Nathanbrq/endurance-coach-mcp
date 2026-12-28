// Stateless MCP server (Streamable HTTP, JSON responses) on top of the Intervals.icu API.
import * as format from './format.js';
import * as insights from './insights.js';
import * as analysis from './analysis.js';

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const DAY = 86_400_000;
const DAYS_OFF = ['HOLIDAY', 'SICK', 'INJURED'];
const FEELINGS = ['soreness', 'fatigue', 'stress', 'mood', 'motivation', 'injury'];
const RACES = ['RACE_A', 'RACE_B', 'RACE_C'];
const SPORTS = ['Run', 'Ride', 'Swim', 'WeightTraining'];
const RULES_KEY = 'coach:rules';
const NUTRITION = { kcal: 'kcalConsumed', carbs_g: 'carbohydrates', protein_g: 'protein', fat_g: 'fatTotal', weight_kg: 'weight', systolic: 'systolic', diastolic: 'diastolic' };
const NUTRITION_MAX = { kcal: 15000, carbs_g: 2000, protein_g: 600, fat_g: 600, weight_kg: 250, systolic: 260, diastolic: 180 };
const LIMITS = { ftp: [50, 600], lthr: [80, 220], max_hr: [100, 240] };

const range = {
  oldest: { type: 'string', description: 'Start date YYYY-MM-DD' },
  newest: { type: 'string', description: 'End date YYYY-MM-DD' },
};
const workout = {
  date: { type: 'string', description: 'Planned date YYYY-MM-DD' },
  name: { type: 'string', description: 'Workout or race name' },
  sport: { type: 'string', enum: SPORTS, description: 'Sport (WeightTraining = strength session)' },
  steps: {
    type: 'string',
    description:
      'Workout in Intervals.icu text format, one step per line. "m" = minutes, "s" = seconds, ' +
      '"km" or "mtr" = distance. Cycling (indoor trainer, MyWhoosh): power targets in % FTP or watts, ' +
      'e.g. "- 8m 95% 90rpm" or "- 5m 220w". Running example:\nWarmup\n- 15m Z2 HR\n\n6x\n- 1km 4:15/km Pace\n- 2m Z1 HR\n\nCooldown\n- 10m Z1 HR',
  },
};
// Intervals.icu rejects the "Triathlon" type: multisport races are stored as "Other".
const raceSport = { type: 'string', enum: ['Run', 'Ride', 'Swim', 'Triathlon'], description: 'Sport' };

const score = (max) => ({ type: 'integer', minimum: 1, maximum: max });
const schema = (properties, required) => ({ type: 'object', properties, required, additionalProperties: false });
const read = { readOnlyHint: true };

function checkDate(v) {
  if (!DATE.test(v ?? '')) throw new Error(`Invalid date: ${v} (expected YYYY-MM-DD)`);
  return v;
}
function period(a) {
  return `oldest=${checkDate(a.oldest)}&newest=${checkDate(a.newest)}`;
}
const addDays = (date, n) => new Date(Date.parse(date) + n * DAY).toISOString().slice(0, 10);
const append = (old, note) => (old ? `${old}\n${note}` : note);
function checkScore(name, v, max) {
  if (!Number.isInteger(v) || v < 1 || v > max) throw new Error(`${name} must be between 1 and ${max}`);
  return v;
}
function activityId(v) {
  if (!/^i?\d+$/.test(v ?? '')) throw new Error('Invalid activity id');
  return v;
}
function checkNumber(name, v, min, max) {
  if (typeof v !== 'number' || !Number.isFinite(v) || v < min || v > max) throw new Error(`${name} must be between ${min} and ${max}`);
  return v;
}
function checkList(name, v) {
  if (!Array.isArray(v) || !v.length || v.length > 30) throw new Error(`${name} must contain 1 to 30 items`);
  return v;
}
function eventId(v) {
  if (!Number.isInteger(v) || v <= 0) throw new Error('Invalid event id');
  return v;
}

const api = (env, path, method, body) =>
  call(env, `/athlete/${encodeURIComponent(env.INTERVALS_ATHLETE_ID)}${path}`, method, body);

async function call(env, path, method = 'GET', body) {
  const base = env.INTERVALS_BASE || 'https://intervals.icu';
  const res = await fetch(`${base}/api/v1${path}`, {
    method,
    headers: {
      Authorization: `Basic ${btoa(`API_KEY:${env.INTERVALS_API_KEY}`)}`,
      ...(body && { 'Content-Type': 'application/json' }),
    },
    body: body && JSON.stringify(body),
  });
  const out = await res.text();
  if (!res.ok) throw new Error(`Intervals.icu ${res.status}: ${out.slice(0, 300)}`);
  return out ? JSON.parse(out) : { ok: true };
}

// Drop empty fields to keep responses short.
const compact = (v) =>
  JSON.stringify(v, (k, x) => (k && (x === null || (Array.isArray(x) && x.length === 0)) ? undefined : x)) ?? 'null';

const event = (a, category = 'WORKOUT') => ({
  category,
  start_date_local: `${checkDate(a.date)}T00:00:00`,
  type: a.sport === 'Triathlon' ? 'Other' : a.sport,
  name: a.name,
  description: a.steps,
});

async function onlyWorkout(env, id, extra = []) {
  const found = await api(env, `/events/${eventId(id)}`);
  if (!['WORKOUT', ...RACES, ...extra].includes(found.category)) {
    throw new Error("This kind of event cannot be changed here: leaving it untouched.");
  }
  return found;
}

const tools = [
  {
    name: 'check_setup',
    description: 'Diagnose the configuration: linked watch, workout upload, sleep and HRV arriving, thresholds. Use it when something is missing or on first use. today = current date.',
    inputSchema: schema({ today: { type: 'string', description: 'YYYY-MM-DD' } }, ['today']),
    annotations: read,
    run: async (env, a) => {
      const today = checkDate(a.today);
      const range = `oldest=${addDays(today, -13)}&newest=${today}`;
      const [athlete, wellness, activities] = await Promise.all([api(env, ''), api(env, `/wellness?${range}`), api(env, `/activities?${range}`)]);
      return insights.setup(athlete, wellness, activities);
    },
  },
  {
    name: 'get_readiness',
    description: 'Readiness verdict for a day (green, amber, red or unknown) from fixed rules on sleep, HRV, resting HR, load and logged pain. Use it for morning briefings. Not medical advice.',
    inputSchema: schema({ date: { type: 'string', description: 'YYYY-MM-DD' } }, ['date']),
    annotations: read,
    run: async (env, a) => {
      const date = checkDate(a.date);
      const [wellness, rules] = await Promise.all([api(env, `/wellness?oldest=${addDays(date, -14)}&newest=${date}`), env.OAUTH_KV.get(RULES_KEY)]);
      return { ...insights.readiness(wellness, date), coaching_rules: rules };
    },
  },
  {
    name: 'get_profile',
    description: 'Athlete profile: age, weight, thresholds, pace and heart rate zones.',
    inputSchema: schema({}, []),
    annotations: read,
    run: async (env) => format.profile(await api(env, '')),
  },
  {
    name: 'get_activities',
    description: 'Completed activities over a period (summary). Use get_activity_detail for reps.',
    inputSchema: schema(range, ['oldest', 'newest']),
    annotations: read,
    run: async (env, a) => format.activities(await api(env, `/activities?${period(a)}`)),
  },
  {
    name: 'get_activity_detail',
    description: 'One activity with its intervals (pace, heart rate, power per rep). id comes from get_activities.',
    inputSchema: schema({ id: { type: 'string' } }, ['id']),
    annotations: read,
    run: async (env, a) => {
      return format.activity(await call(env, `/activity/${activityId(a.id)}?intervals=true`));
    },
  },
  {
    name: 'get_wellness',
    description: 'Daily data: sleep, HRV, resting HR, fitness (ctl) and fatigue (atl).',
    inputSchema: schema(range, ['oldest', 'newest']),
    annotations: read,
    run: async (env, a) => format.wellness(await api(env, `/wellness?${period(a)}`)),
  },
  {
    name: 'get_best_efforts',
    description: 'Best running paces per distance, to estimate race times.',
    inputSchema: schema({ days: { type: 'integer', minimum: 7, maximum: 730 } }, []),
    annotations: read,
    run: async (env, a) => format.paces(await api(env, `/pace-curves?type=Run&curves=${Number.isInteger(a.days) ? a.days : 90}d`)),
  },
  {
    name: 'get_power_curve',
    description: 'Best cycling power per duration, indoor rides included.',
    inputSchema: schema({ days: { type: 'integer', minimum: 7, maximum: 730 } }, []),
    annotations: read,
    run: async (env, a) => format.powers(await api(env, `/power-curves?type=Ride&curves=${Number.isInteger(a.days) ? a.days : 90}d`)),
  },
  {
    name: 'get_planned',
    description: 'Planned workouts and races in the calendar.',
    inputSchema: schema(range, ['oldest', 'newest']),
    annotations: read,
    run: async (env, a) => format.events(await api(env, `/events?${period(a)}`)),
  },
  {
    name: 'create_workout',
    description: 'Create a planned workout; Intervals.icu forwards it to the linked watch.',
    inputSchema: schema(workout, ['date', 'name', 'sport', 'steps']),
    annotations: { readOnlyHint: false, destructiveHint: false },
    run: (env, a) => {
      if (a.sport === 'Triathlon') throw new Error('Triathlon: use create_race');
      return api(env, '/events', 'POST', event(a)).then(format.event);
    },
  },
  {
    name: 'create_race',
    description:
      'Add a race to the calendar with its priority: A (main goal), B (important) or C (tune-up). ' +
      'steps describes distance and target, e.g. "- 21.1km 3:47/km Pace".',
    inputSchema: schema({ ...workout, sport: raceSport, priority: { type: 'string', enum: ['A', 'B', 'C'] } }, ['date', 'name', 'sport', 'steps', 'priority']),
    annotations: { readOnlyHint: false, destructiveHint: false },
    run: (env, a) => {
      if (!['A', 'B', 'C'].includes(a.priority)) throw new Error('Priority must be A, B or C');
      return api(env, '/events', 'POST', event(a, `RACE_${a.priority}`)).then(format.event);
    },
  },
  {
    name: 'update_workout',
    description: 'Replace a planned workout or race (category is kept).',
    inputSchema: schema({ id: { type: 'integer' }, ...workout, sport: { type: 'string', enum: [...workout.sport.enum, 'Triathlon'], description: 'Sport' } }, ['id', 'date', 'name', 'sport', 'steps']),
    annotations: { readOnlyHint: false, destructiveHint: true },
    run: async (env, a) => {
      const { category } = await onlyWorkout(env, a.id);
      if (a.sport === 'Triathlon' && category === 'WORKOUT') throw new Error('Triathlon is only valid for races');
      return api(env, `/events/${a.id}`, 'PUT', event(a, category)).then(format.event);
    },
  },
  {
    name: 'delete_workout',
    description: 'Delete a planned workout, race, unavailability, note or weekly target. Ask first.',
    inputSchema: schema({ id: { type: 'integer' } }, ['id']),
    annotations: { readOnlyHint: false, destructiveHint: true },
    run: async (env, a) => {
      await onlyWorkout(env, a.id, [...DAYS_OFF, 'NOTE', 'TARGET']);
      return api(env, `/events/${a.id}`, 'DELETE');
    },
  },
  {
    name: 'move_workouts',
    description:
      'Move one or several planned workouts or races to other dates, keeping their content. For "reorganize my week": read the plan ' +
      'and the coaching rules first, and keep the weekly load about the same. If a simple move of one session is enough, do it and ' +
      'say so. If several sessions change, show the new plan and wait for approval before writing anything.',
    inputSchema: schema({ moves: { type: 'array', minItems: 1, maxItems: 30, items: schema(
      { id: { type: 'integer' }, date: { type: 'string', description: 'New date YYYY-MM-DD' } }, ['id', 'date']) } }, ['moves']),
    annotations: { readOnlyHint: false, destructiveHint: true },
    run: async (env, a) => {
      // Check everything before the first write, so that a bad item does not leave the week half moved.
      const moves = await Promise.all(checkList('moves', a.moves).map(async (m) => {
        const date = checkDate(m.date);
        return { id: m.id, date, found: await onlyWorkout(env, m.id) };
      }));
      const moved = [];
      for (const { id, date, found } of moves) {
        const body = { start_date_local: `${date}T${found.start_date_local?.slice(11) || '00:00:00'}` };
        if (found.end_date_local && found.start_date_local) {
          const days = Math.round((Date.parse(found.end_date_local.slice(0, 10)) - Date.parse(found.start_date_local.slice(0, 10))) / DAY);
          body.end_date_local = `${addDays(date, days)}T00:00:00`;
        }
        try {
          moved.push(format.event(await api(env, `/events/${id}`, 'PUT', body)));
        } catch (e) {
          throw new Error(`Moved ${moved.length} of ${moves.length}, then failed on ${id}: ${e.message}`);
        }
      }
      return moved;
    },
  },
  {
    name: 'log_activity_feedback',
    description: 'Record how a completed activity felt. rpe: 1 (very easy) to 10 (maximal). feel: 1 (strong) to 5 (weak). carbs_g: carbohydrates eaten during it. note is added to the description.',
    inputSchema: schema({ id: { type: 'string' }, rpe: score(10), feel: score(5), carbs_g: { type: 'integer' }, note: { type: 'string' } }, ['id']),
    annotations: { readOnlyHint: false, destructiveHint: false },
    run: async (env, a) => {
      const id = activityId(a.id);
      const body = {};
      if (a.rpe !== undefined) body.icu_rpe = checkScore('rpe', a.rpe, 10);
      if (a.feel !== undefined) body.feel = checkScore('feel', a.feel, 5);
      if (a.carbs_g !== undefined) body.carbs_ingested = checkNumber('carbs_g', a.carbs_g, 0, 2000);
      if (a.note) body.description = append((await call(env, `/activity/${id}`)).description, a.note);
      if (!Object.keys(body).length) throw new Error('Nothing to record');
      return format.activities([await call(env, `/activity/${id}`, 'PUT', body)])[0];
    },
  },
  {
    name: 'log_wellness',
    description:
      'Record how the athlete feels on a day. Scores go from 1 (best) to 4 (worst): soreness, fatigue, stress, mood, ' +
      'motivation, injury (1 = none). Put where it hurts in comment. Also daily nutrition totals (kcal, grams), weight and ' +
      'blood pressure; these replace the value of the day, so add to what is already logged. Only the given fields change.',
    inputSchema: schema({ date: { type: 'string', description: 'YYYY-MM-DD' }, ...Object.fromEntries(FEELINGS.map((k) => [k, score(4)])),
      ...Object.fromEntries(Object.keys(NUTRITION).map((k) => [k, { type: 'number' }])), comment: { type: 'string' } }, ['date']),
    annotations: { readOnlyHint: false, destructiveHint: false },
    run: async (env, a) => {
      const date = checkDate(a.date);
      const body = {};
      for (const k of FEELINGS) if (a[k] !== undefined) body[k] = checkScore(k, a[k], 4);
      for (const [k, field] of Object.entries(NUTRITION)) {
        if (a[k] !== undefined) body[field] = checkNumber(k, a[k], 0, NUTRITION_MAX[k]);
      }
      if (a.comment) body.comments = append((await api(env, `/wellness/${date}`)).comments, a.comment);
      if (!Object.keys(body).length) throw new Error('Nothing to record');
      return format.wellness([await api(env, `/wellness/${date}`, 'PUT', body)])[0];
    },
  },
  {
    name: 'add_unavailability',
    description: 'Mark days off in the calendar: HOLIDAY (vacation, travel, busy), SICK or INJURED. end is the last day included. Then offer to adapt the planned workouts.',
    inputSchema: schema(
      { start: { type: 'string', description: 'First day YYYY-MM-DD' }, end: { type: 'string', description: 'Last day YYYY-MM-DD' },
        type: { type: 'string', enum: DAYS_OFF }, name: { type: 'string' }, note: { type: 'string' } },
      ['start', 'end', 'type', 'name']),
    annotations: { readOnlyHint: false, destructiveHint: false },
    run: (env, a) => {
      if (!DAYS_OFF.includes(a.type)) throw new Error('type must be HOLIDAY, SICK or INJURED');
      const start = checkDate(a.start);
      if (checkDate(a.end) < start) throw new Error('end is before start');
      return api(env, '/events', 'POST', { category: a.type, start_date_local: `${start}T00:00:00`,
        end_date_local: `${addDays(a.end, 1)}T00:00:00`, name: a.name, description: a.note }).then(format.event);
    },
  },
  {
    name: 'update_threshold',
    description:
      'Change FTP, threshold heart rate, max heart rate or threshold pace of a sport. All training zones depend on them: ' +
      'call it only when the athlete asks for that value or approves your proposal (show old and new first). ' +
      'There is no VMA field: from a VMA, propose a threshold pace, say how you derived it and wait for approval.',
    inputSchema: schema({ sport: { type: 'string', enum: ['Run', 'Ride', 'Swim'] }, ftp: { type: 'integer' }, lthr: { type: 'integer' },
      max_hr: { type: 'integer' }, threshold_pace: { type: 'string', description: 'm:ss per km (Run) or per 100 m (Swim)' } }, ['sport']),
    annotations: { readOnlyHint: false, destructiveHint: true },
    run: async (env, a) => {
      if (!['Run', 'Ride', 'Swim'].includes(a.sport)) throw new Error('sport must be Run, Ride or Swim');
      const body = {};
      for (const [k, [min, max]] of Object.entries(LIMITS)) {
        if (a[k] === undefined) continue;
        if (!Number.isInteger(a[k]) || a[k] < min || a[k] > max) throw new Error(`${k} must be between ${min} and ${max}`);
        body[k] = a[k];
      }
      if (a.threshold_pace !== undefined) {
        const m = /^(\d{1,2}):([0-5]\d)$/.exec(a.threshold_pace);
        const seconds = m && Number(m[1]) * 60 + Number(m[2]);
        const [meters, min, max] = a.sport === 'Run' ? [1000, 150, 600] : [100, 55, 240];
        if (a.sport === 'Ride' || !seconds || seconds < min || seconds > max) throw new Error('Invalid threshold_pace');
        body.threshold_pace = meters / seconds;
      }
      if (!Object.keys(body).length) throw new Error('Nothing to change');
      const before = await api(env, `/sport-settings/${a.sport}`);
      const recalc = body.lthr !== undefined || body.max_hr !== undefined;
      const after = await api(env, `/sport-settings/${a.sport}?recalcHrZones=${recalc}`, 'PUT', body);
      const keys = Object.keys(body);
      const only = (o) => Object.fromEntries(keys.map((k) => [k, o[k] ?? null]));
      return { sport: a.sport, before: only(before), after: only(after), threshold_pace_unit: 'm/s' };
    },
  },
  {
    name: 'get_coaching_rules',
    description: 'The athlete\'s standing rules and preferences (availability, constraints, goals). Read them before planning or advising.',
    inputSchema: schema({}, []),
    annotations: read,
    run: async (env) => ({ rules: (await env.OAUTH_KV.get(RULES_KEY)) ?? '' }),
  },
  {
    name: 'save_coaching_rules',
    description:
      'Save the standing rules used in every future conversation. It replaces the whole text: read the current rules first, ' +
      'keep what still applies, show the result and save only when the athlete asks or approves. An empty string erases them. ' +
      'Store training preferences only, never passwords, keys or sensitive personal data.',
    inputSchema: schema({ rules: { type: 'string', maxLength: 4000 } }, ['rules']),
    annotations: { readOnlyHint: false, destructiveHint: true },
    run: async (env, a) => {
      if (typeof a.rules !== 'string' || a.rules.length > 4000) throw new Error('rules must be a text of 4000 characters maximum');
      if (a.rules.trim()) await env.OAUTH_KV.put(RULES_KEY, a.rules.trim());
      else await env.OAUTH_KV.delete(RULES_KEY);
      return { rules: a.rules.trim() };
    },
  },
  {
    name: 'review_period',
    description:
      'Week, month or season review computed by the server: totals per sport, planned versus done, missed sessions, load per ' +
      'week or month, sleep and fitness. 400 days maximum. Use it rather than adding up activities yourself.',
    inputSchema: schema({ ...range, group_by: { type: 'string', enum: ['week', 'month'] } }, ['oldest', 'newest']),
    annotations: read,
    run: async (env, a) => {
      const q = period(a);
      const days = (Date.parse(a.newest) - Date.parse(a.oldest)) / DAY;
      if (!(days >= 0 && days <= 400)) throw new Error('The period must be between 1 and 400 days');
      const [activities, events, wellness] = await Promise.all([api(env, `/activities?${q}`), api(env, `/events?${q}`), api(env, `/wellness?${q}`)]);
      return analysis.review({ activities, events, wellness, oldest: a.oldest, newest: a.newest,
        today: new Date().toISOString().slice(0, 10), groupBy: a.group_by });
    },
  },
  {
    name: 'compare_workout',
    description:
      'Planned versus done, step by step, for one activity. Uses the paired planned workout; give event_id if the activity is ' +
      'not paired. Power, pace and heart rate targets are in the units written in the plan.',
    inputSchema: schema({ activity_id: { type: 'string' }, event_id: { type: 'integer' } }, ['activity_id']),
    annotations: read,
    run: async (env, a) => {
      const activity = await call(env, `/activity/${activityId(a.activity_id)}?intervals=true`);
      const id = a.event_id ?? activity.paired_event_id;
      if (!id) throw new Error('This activity is not paired with a planned workout: give event_id (see get_planned).');
      return analysis.compare(activity, await api(env, `/events/${eventId(id)}`));
    },
  },
  {
    name: 'get_activity_splits',
    description: 'Splits every N meters (default 1000) with time, heart rate and power, plus heart rate drift. For swim use 100.',
    inputSchema: schema({ id: { type: 'string' }, every_meters: { type: 'integer', minimum: 50, maximum: 50000 } }, ['id']),
    annotations: read,
    run: async (env, a) => {
      const every = a.every_meters === undefined ? 1000 : checkNumber('every_meters', a.every_meters, 50, 50000);
      return analysis.splits(await call(env, `/activity/${activityId(a.id)}/streams.json?types=time,distance,heartrate,watts`), every);
    },
  },
  {
    name: 'create_workouts',
    description: 'Create several planned workouts at once (a week or a block, 30 maximum). Show the plan and wait for approval first.',
    inputSchema: schema({ workouts: { type: 'array', minItems: 1, maxItems: 30, items: schema(workout, ['date', 'name', 'sport', 'steps']) } }, ['workouts']),
    annotations: { readOnlyHint: false, destructiveHint: false },
    run: async (env, a) => {
      const events = checkList('workouts', a.workouts).map((w) => {
        if (!SPORTS.includes(w.sport)) throw new Error(`sport must be one of ${SPORTS.join(', ')}`);
        return event(w);
      });
      return format.events(await api(env, '/events/bulk', 'POST', events));
    },
  },
  {
    name: 'add_note',
    description: 'Add a note to the calendar. for_week = true shows it on the whole week, for example a training phase.',
    inputSchema: schema({ date: { type: 'string', description: 'YYYY-MM-DD' }, name: { type: 'string' }, text: { type: 'string' },
      for_week: { type: 'boolean' } }, ['date', 'name']),
    annotations: { readOnlyHint: false, destructiveHint: false },
    run: (env, a) => api(env, '/events', 'POST', { category: 'NOTE', start_date_local: `${checkDate(a.date)}T00:00:00`,
      name: a.name, description: a.text, for_week: a.for_week === true }).then(format.event),
  },
  {
    name: 'set_week_target',
    description: 'Set the weekly objective of one sport (load, hours, km). Any date of the week is accepted. Replaces the existing one.',
    inputSchema: schema({ date: { type: 'string', description: 'YYYY-MM-DD' }, sport: { type: 'string', enum: SPORTS },
      load: { type: 'integer' }, hours: { type: 'number' }, km: { type: 'number' } }, ['date', 'sport']),
    annotations: { readOnlyHint: false, destructiveHint: true },
    run: async (env, a) => {
      if (!SPORTS.includes(a.sport)) throw new Error(`sport must be one of ${SPORTS.join(', ')}`);
      const date = checkDate(a.date);
      const start = addDays(date, -((new Date(`${date}T00:00:00Z`).getUTCDay() + 6) % 7));
      const body = { category: 'TARGET', type: a.sport, start_date_local: `${start}T00:00:00`, name: 'Weekly target' };
      if (a.load !== undefined) body.load_target = checkNumber('load', a.load, 0, 3000);
      if (a.hours !== undefined) body.time_target = Math.round(checkNumber('hours', a.hours, 0, 60) * 3600);
      if (a.km !== undefined) body.distance_target = Math.round(checkNumber('km', a.km, 0, 2000) * 1000);
      if (body.load_target === undefined && body.time_target === undefined && body.distance_target === undefined) throw new Error('Give load, hours or km');
      const found = (await api(env, `/events?oldest=${start}&newest=${start}&category=TARGET`))
        .find((e) => e.category === 'TARGET' && e.type === a.sport);
      return (found ? api(env, `/events/${found.id}`, 'PUT', body) : api(env, '/events', 'POST', body)).then(format.event);
    },
  },
  {
    name: 'mark_done',
    description: 'Record a planned workout as done without a watch file: creates a matching manual activity.',
    inputSchema: schema({ id: { type: 'integer' } }, ['id']),
    annotations: { readOnlyHint: false, destructiveHint: false },
    run: async (env, a) => {
      await onlyWorkout(env, a.id);
      return format.activities([await api(env, `/events/${a.id}/mark-done`, 'POST')])[0];
    },
  },
  {
    name: 'add_activity',
    description: 'Log a session done without a watch. Do not use it for a session the watch already recorded.',
    inputSchema: schema({ date: { type: 'string', description: 'YYYY-MM-DD' }, time: { type: 'string', description: 'HH:MM' },
      sport: { type: 'string', enum: SPORTS }, name: { type: 'string' }, minutes: { type: 'number' }, km: { type: 'number' },
      rpe: score(10), note: { type: 'string' } }, ['date', 'sport', 'name', 'minutes']),
    annotations: { readOnlyHint: false, destructiveHint: false },
    run: async (env, a) => {
      if (!SPORTS.includes(a.sport)) throw new Error(`sport must be one of ${SPORTS.join(', ')}`);
      const time = a.time ?? '12:00';
      if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(time)) throw new Error('time must be HH:MM');
      const seconds = Math.round(checkNumber('minutes', a.minutes, 1, 2880) * 60);
      const body = { type: a.sport, name: a.name, start_date_local: `${checkDate(a.date)}T${time}:00`,
        moving_time: seconds, elapsed_time: seconds, description: a.note };
      if (a.km !== undefined) body.distance = Math.round(checkNumber('km', a.km, 0, 2000) * 1000);
      if (a.rpe !== undefined) body.icu_rpe = checkScore('rpe', a.rpe, 10);
      return format.activities([await api(env, '/activities/manual', 'POST', body)])[0];
    },
  },
  {
    name: 'get_gear',
    description: 'Bikes, shoes and other gear with their ids and usage.',
    inputSchema: schema({}, []),
    annotations: read,
    run: async (env) => format.gear(await api(env, '/gear')),
  },
  {
    name: 'update_activity',
    description:
      'Fix a completed activity: name, gear (id from get_gear), race flag, tags (replaces them), or pair it with a planned ' +
      'workout (event_id). It cannot delete activities.',
    inputSchema: schema({ id: { type: 'string' }, name: { type: 'string' }, gear_id: { type: 'string' }, race: { type: 'boolean' },
      tags: { type: 'array', items: { type: 'string' } }, event_id: { type: 'integer' } }, ['id']),
    annotations: { readOnlyHint: false, destructiveHint: true },
    run: async (env, a) => {
      const id = activityId(a.id);
      const body = {};
      if (a.name) body.name = String(a.name);
      if (a.gear_id) body.gear = { id: String(a.gear_id) };
      if (typeof a.race === 'boolean') body.race = a.race;
      if (Array.isArray(a.tags)) body.tags = a.tags.map(String);
      if (a.event_id !== undefined) {
        await onlyWorkout(env, a.event_id);
        body.paired_event_id = a.event_id;
      }
      if (!Object.keys(body).length) throw new Error('Nothing to change');
      return format.activities([await call(env, `/activity/${id}`, 'PUT', body)])[0];
    },
  },
];

const VERSIONS = ['2025-11-25', '2025-06-18', '2025-03-26'];

export async function handleMcp(request, env) {
  if (request.method !== 'POST') return new Response(null, { status: 405, headers: { Allow: 'POST' } });
  let msg;
  try {
    msg = await request.json();
  } catch {
    return Response.json({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } }, { status: 400 });
  }
  const { id, method, params = {} } = msg ?? {};
  if (id === undefined) return new Response(null, { status: 202 }); // notification
  const reply = (result) => Response.json({ jsonrpc: '2.0', id, result });
  const fail = (code, message) => Response.json({ jsonrpc: '2.0', id, error: { code, message } });

  if (method === 'initialize') {
    return reply({
      protocolVersion: VERSIONS.includes(params.protocolVersion) ? params.protocolVersion : VERSIONS[0],
      capabilities: { tools: {} },
      serverInfo: { name: 'endurance-coach', version: '1.4.0' },
      instructions: 'Read get_coaching_rules before planning or advising. Show plans and wait for approval before writing several events.',
    });
  }
  if (method === 'ping') return reply({});
  if (method === 'tools/list') return reply({ tools: tools.map(({ run, ...t }) => t) });
  if (method === 'tools/call') {
    const tool = tools.find((t) => t.name === params.name);
    if (!tool) return fail(-32602, 'Unknown tool');
    try {
      return reply({ content: [{ type: 'text', text: compact(await tool.run(env, params.arguments ?? {})) }] });
    } catch (e) {
      return reply({ content: [{ type: 'text', text: e.message }], isError: true });
    }
  }
  return fail(-32601, 'Unknown method');
}
