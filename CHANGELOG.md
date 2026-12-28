# Changelog

## 1.4.0 (2026-12-28)
- Coaching rules remembered across conversations.
- `review_period`: totals and planned versus done, computed by the server.
- `compare_workout` (step by step) and `get_activity_splits` (splits, heart rate drift).
- Create or move several workouts at once; `move_workouts` replaces `move_workout`.
- Calendar notes, weekly targets, mark a workout as done, manual sessions.
- Nutrition, weight and blood pressure logging; gear list; activity rename, tags, race flag, pairing.
- Fix: readiness no longer says "green" when both sleep and HRV are missing.
- After updating, reconnect the connector in Claude to see the new tools.

## 1.3.0 (2026-12-28)
- The project is renamed `endurance-coach-mcp`.
- `check_setup`: finds what is missing in your configuration.
- `get_readiness`: the same green, amber or red rules every morning.
- Documentation for watches other than Garmin (untested), race preparation prompt, example answer.

## 1.2.0 (2026-12-24)
- Move or reorganize workouts, keeping the weekly load.
- Log how an activity or a day felt (effort, soreness, injury, comment).
- Mark unavailability (holiday, sick, injured).
- Update thresholds (FTP, heart rate, pace) after your approval.

## 1.1.0 (2026-12-24)
- Shorter answers: only the fields useful for coaching are sent to Claude (no email, city or birth date).
- New tool `get_activity_detail`: pace, heart rate and power for each interval.
- Tests run on GitHub at every push, and before a sync.

## 1.0.0
- First public version.
