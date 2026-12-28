// Server-side computations, so that totals and comparisons do not depend on the model's arithmetic.
const round = (v, d = 0) => (v == null ? undefined : Math.round(v * 10 ** d) / 10 ** d);
const day = (v) => v.start_date_local?.slice(0, 10);
const monday = (date) => {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7));
  return d.toISOString().slice(0, 10);
};
const RACES = ['RACE_A', 'RACE_B', 'RACE_C'];

function totals(list) {
  const by = {};
  for (const a of list) {
    const t = (by[a.type ?? 'Other'] ??= { count: 0, seconds: 0, meters: 0, load: 0 });
    t.count++;
    t.seconds += a.moving_time ?? 0;
    t.meters += a.distance ?? 0;
    t.load += a.icu_training_load ?? 0;
  }
  return Object.fromEntries(Object.entries(by).map(([k, t]) =>
    [k, { count: t.count, hours: round(t.seconds / 3600, 1), km: round(t.meters / 1000, 1), load: round(t.load) }]));
}

export function review({ activities, events, wellness, oldest, newest, today, groupBy }) {
  const key = groupBy === 'month' ? (d) => d.slice(0, 7) : monday;
  const planned = events.filter((e) => e.category === 'WORKOUT' || RACES.includes(e.category));
  const paired = new Set(activities.map((a) => a.paired_event_id).filter(Boolean));
  const done = (e) => paired.has(e.id) || !!e.paired_activity_id;
  const past = planned.filter((e) => day(e) < today);
  const periods = [...new Set([...activities, ...past].map((v) => key(day(v))))].sort();
  const sum = (list, k) => round(list.reduce((s, v) => s + (v[k] ?? 0), 0));
  const average = (values, d) => {
    const v = values.filter((x) => x != null);
    return v.length ? round(v.reduce((a, b) => a + b, 0) / v.length, d) : undefined;
  };
  const load = wellness.filter((w) => w.ctl != null);
  return {
    oldest,
    newest,
    totals: totals(activities),
    plan: {
      sessions: past.length,
      done: past.filter(done).length,
      missed: past.filter((e) => !done(e)).map((e) => ({ id: e.id, date: day(e), sport: e.type, name: e.name })),
      planned_load: sum(past, 'icu_training_load'),
      done_load: sum(activities, 'icu_training_load'),
      unplanned_activities: activities.filter((a) => !a.paired_event_id).length,
    },
    [groupBy === 'month' ? 'months' : 'weeks']: periods.map((p) => {
      const acts = activities.filter((a) => key(day(a)) === p);
      const plan = past.filter((e) => key(day(e)) === p);
      return {
        start: p, sessions: acts.length, hours: round(sum(acts, 'moving_time') / 3600, 1), load: sum(acts, 'icu_training_load'),
        planned: plan.length, planned_done: plan.filter(done).length, planned_load: sum(plan, 'icu_training_load'),
      };
    }),
    sleep_hours_average: average(wellness.map((w) => w.sleepSecs && w.sleepSecs / 3600), 1),
    nights_recorded: wellness.filter((w) => w.sleepSecs).length,
    fitness_ctl: load.length ? { start: round(load[0].ctl), end: round(load.at(-1).ctl) } : undefined,
    fatigue_atl_end: round(load.at(-1)?.atl),
  };
}

// Planned steps of a structured workout, repeats expanded.
export function plannedSteps(steps = [], out = []) {
  for (const s of steps) {
    if (s.steps) {
      for (let i = 0; i < (s.reps ?? 1) && out.length < 200; i++) plannedSteps(s.steps, out);
    } else {
      const { duration, distance, power, hr, pace, cadence, text, warmup, cooldown } = s;
      out.push({ seconds: duration, meters: distance, power, hr, pace, cadence, text, warmup, cooldown });
    }
  }
  return out;
}

export function compare(activity, event) {
  const planned = plannedSteps(event.workout_doc?.steps);
  const done = (activity.icu_intervals ?? []).map((i) => ({
    type: i.type, seconds: i.moving_time, meters: round(i.distance), average_speed: i.average_speed,
    average_watts: i.average_watts, average_heartrate: i.average_heartrate, average_cadence: i.average_cadence,
  }));
  const aligned = planned.length > 0 && planned.length === done.length;
  return {
    activity: { id: activity.id, name: activity.name, date: day(activity), seconds: activity.moving_time,
      meters: round(activity.distance), load: activity.icu_training_load, compliance: activity.compliance },
    planned: { id: event.id, name: event.name, description: event.description, seconds: event.moving_time,
      meters: event.distance, load: event.icu_training_load },
    aligned,
    ...(aligned
      ? { steps: planned.map((p, i) => ({ step: i + 1, planned: p, done: done[i] })) }
      : {
          note: 'Step counts differ, so steps are not paired: match the work intervals to the planned repeats yourself and say so.',
          planned_steps: planned,
          done_intervals: done,
        }),
    speed_unit: 'm/s',
  };
}

// Splits by distance and cardiac drift, from the recorded streams.
export function splits(streams, every) {
  const get = (type) => streams.find((s) => s.type === type)?.data;
  const time = get('time');
  const distance = get('distance');
  if (!time?.length || !distance?.length) return { note: 'No distance stream for this activity.' };
  const hr = get('heartrate');
  const watts = get('watts');
  const mean = (data, from, to) => {
    if (!data) return undefined;
    let total = 0;
    let n = 0;
    for (let i = from; i < to; i++) if (data[i] != null) { total += data[i]; n++; }
    return n ? total / n : undefined;
  };
  const rows = [];
  let from = 0;
  const push = (to) => {
    const meters = distance[to] - distance[from];
    const seconds = time[to] - time[from];
    if (meters <= 0 || seconds <= 0) return;
    rows.push({ split: rows.length + 1, meters: round(meters), seconds: round(seconds),
      seconds_per_km: round((seconds * 1000) / meters), heartrate: round(mean(hr, from, to + 1)), watts: round(mean(watts, from, to + 1)) });
    from = to;
  };
  for (let i = 1; i < distance.length && rows.length < 250; i++) {
    if (distance[i] - distance[from] >= every) push(i);
  }
  if (from < distance.length - 1) push(distance.length - 1);

  // Drift: output per heartbeat, first half against second half (by time).
  let drift;
  const last = time.length - 1;
  if (hr && time[last] - time[0] >= 1200) {
    const middle = time.findIndex((t) => t >= (time[0] + time[last]) / 2);
    const ratio = (a, b) => {
      const output = watts ? mean(watts, a, b + 1) : (distance[b] - distance[a]) / (time[b] - time[a]);
      return output / mean(hr, a, b + 1);
    };
    const [first, second] = [ratio(0, middle), ratio(middle, last)];
    if (first > 0 && second > 0) drift = round(((first - second) / first) * 100, 1);
  }
  return { split_meters: every, splits: rows, heart_rate_drift_percent: drift,
    note: 'Times include stops. Drift only means something for a steady effort.' };
}
