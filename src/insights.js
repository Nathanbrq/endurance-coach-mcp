// Setup diagnosis and morning readiness: fixed rules, so that the answer does not vary from one day to the next.
const DEVICES = ['garmin', 'coros', 'suunto', 'wahoo', 'polar', 'zepp', 'huawei'];

export function setup(athlete, wellness, activities) {
  const devices = [];
  for (const d of DEVICES) {
    // Garmin flags are prefixed with "icu_", the others are not.
    const flag = (k) => athlete[d === 'garmin' ? `icu_garmin_${k}` : `${d}_${k}`];
    const activitiesOn = flag('sync_activities');
    const wellnessOn = flag('download_wellness');
    const uploadOn = flag('upload_workouts');
    if (activitiesOn || wellnessOn || uploadOn) {
      devices.push({ device: d, activities: !!activitiesOn, wellness: !!wellnessOn, planned_workouts_upload: uploadOn ?? null });
    }
  }
  const days = (k) => wellness.filter((w) => w[k] != null).length;
  const sport = (type) => athlete.sportSettings?.find((s) => s.types?.includes(type));
  const report = {
    devices,
    last_14_days: {
      activities: activities.length,
      activities_from_strava: activities.filter((a) => a.source === 'STRAVA').length,
      days_with_sleep: days('sleepSecs'),
      days_with_hrv: days('hrv'),
      days_with_resting_hr: days('restingHR'),
    },
    thresholds: {
      ride_ftp: sport('Ride')?.ftp ?? null,
      run_threshold_pace_set: !!sport('Run')?.threshold_pace,
      swim_threshold_pace_set: !!sport('Swim')?.threshold_pace,
    },
    to_fix: [],
  };
  const fix = report.to_fix;
  if (!devices.length) fix.push('No watch is linked: connect it in Intervals.icu > Settings.');
  else if (!devices.some((d) => d.planned_workouts_upload)) fix.push('Planned workouts are not sent to a watch: tick "Upload planned workouts" in Intervals.icu (not available for every brand).');
  if (devices.length && !devices.some((d) => d.wellness)) fix.push('Wellness import is off: enable it to get sleep and HRV.');
  if (!report.last_14_days.days_with_sleep) fix.push('No sleep data in 14 days: wear the watch at night and sync its app.');
  if (!report.last_14_days.days_with_hrv) fix.push('No HRV in 14 days: the watch may not record or share it.');
  if (report.last_14_days.activities_from_strava) fix.push('Some activities come through Strava and are limited: import them from the watch brand directly.');
  if (!report.thresholds.ride_ftp) fix.push('No cycling FTP set.');
  if (!report.thresholds.run_threshold_pace_set) fix.push('No running threshold pace set.');
  return report;
}

const median = (values) => {
  const v = values.filter((x) => x != null).sort((a, b) => a - b);
  if (v.length < 5) return null;
  const m = Math.floor(v.length / 2);
  return v.length % 2 ? v[m] : (v[m - 1] + v[m]) / 2;
};

export function readiness(wellness, date) {
  const today = wellness.find((w) => w.id === date) ?? {};
  const before = wellness.filter((w) => w.id < date);
  const base = { hrv: median(before.map((w) => w.hrv)), restingHR: median(before.map((w) => w.restingHR)) };
  const flags = [];
  const sleepHours = today.sleepSecs ? Math.round(today.sleepSecs / 360) / 10 : null;
  if (sleepHours !== null && today.sleepSecs < 6 * 3600) flags.push('short sleep (under 6 h)');
  if (today.hrv != null && base.hrv && today.hrv < base.hrv * 0.9) flags.push('HRV at least 10% under your median');
  if (today.restingHR != null && base.restingHR && today.restingHR >= base.restingHR + 5) flags.push('resting HR up 5 bpm or more');
  if (today.atl != null && today.ctl != null && today.atl - today.ctl > Math.max(10, today.ctl * 0.3)) flags.push('fatigue far above fitness');
  if (today.injury >= 2) flags.push('pain or injury logged');
  if (today.soreness >= 3) flags.push('marked soreness logged');

  const missing = ['sleepSecs', 'hrv', 'restingHR'].filter((k) => today[k] == null);
  let verdict = flags.length >= 2 || today.injury >= 4 ? 'red' : flags.length ? 'amber' : 'green';
  // Without sleep nor HRV, "green" would be a guess: resting HR and load are not enough.
  if (verdict === 'green' && today.sleepSecs == null && today.hrv == null) verdict = 'unknown';
  return {
    date,
    verdict,
    reasons: flags,
    not_synced: missing,
    values: { sleep_hours: sleepHours, hrv: today.hrv, restingHR: today.restingHR, fitness_ctl: today.ctl && Math.round(today.ctl), fatigue_atl: today.atl && Math.round(today.atl) },
    medians_before: base,
  };
}
