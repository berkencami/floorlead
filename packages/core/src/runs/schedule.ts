// Scheduled runs (docs/DESIGN.md §16): at a set time on set days, a project's manager plans a
// stored goal and the plan starts as a run by itself, while the user is away. Pure: the app keeps
// the clock and starts the work.

export interface ScheduledRun {
  id: string;
  /** The project folder (absolute path) the run works in. */
  workspace: string;
  /** What the run should achieve; the manager turns it into a plan. */
  goal: string;
  /** Local time of day, "HH:MM". */
  time: string;
  /** Days of the week it runs on, 0 = Sunday … 6 = Saturday. */
  days: number[];
  /** The longest the run may take, in hours. */
  hours: number;
  enabled: boolean;
}

/** How late a schedule may still fire (the app was busy, asleep or just opened). */
export const FIRE_WINDOW_MINUTES = 30;

/** A day key for "already fired today", in local time. */
export function dayKey(d: Date): string {
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

/**
 * The schedules due now: enabled, on today's weekday, their time passed less than
 * FIRE_WINDOW_MINUTES ago, and not fired today (`firedOn` holds the day key each last fired).
 */
export function dueSchedules(
  schedules: readonly ScheduledRun[],
  now: Date,
  firedOn: Readonly<Record<string, string>>,
): ScheduledRun[] {
  const today = dayKey(now);
  const minutes = now.getHours() * 60 + now.getMinutes();
  return schedules.filter((s) => {
    if (!s.enabled || !s.days.includes(now.getDay()) || firedOn[s.id] === today) return false;
    const m = /^(\d{1,2}):(\d{2})$/.exec(s.time);
    if (!m) return false;
    const at = Number(m[1]) * 60 + Number(m[2]);
    return minutes >= at && minutes - at < FIRE_WINDOW_MINUTES;
  });
}

/** What the manager is told when a schedule fires. */
export function scheduledKickoff(s: ScheduledRun): string {
  return (
    `Scheduled work (set up by the user for ${s.time}; they are away): ${s.goal.trim()}\n\n` +
    'Read the project, make a plan with the plan-work skill, check it with check_plan, then call ' +
    `propose_run. The plan starts as a run by itself (at most ${s.hours} h). Do not ask the user ` +
    'anything; if the goal is unclear, plan the clear part and note the rest with note_for_user once ' +
    'the run is going.'
  );
}
