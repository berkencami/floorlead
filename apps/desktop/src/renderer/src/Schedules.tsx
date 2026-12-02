// Settings → Scheduled runs: at a set time on set days, a project's manager plans a goal and the
// plan starts as a run by itself. The app must be open (and the computer awake) at that time.
import type { ScheduledRunSetting } from '../../shared/api.ts';
import { PixelIcon } from './Hud.tsx';

const DAYS: Array<[number, string]> = [
  [1, 'Mon'],
  [2, 'Tue'],
  [3, 'Wed'],
  [4, 'Thu'],
  [5, 'Fri'],
  [6, 'Sat'],
  [0, 'Sun'],
];

export interface Project {
  path: string;
  name: string;
}

const newId = () => `s${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;

export function Schedules({
  schedules,
  projects,
  onChange,
}: {
  schedules: ScheduledRunSetting[];
  projects: Project[];
  onChange: (next: ScheduledRunSetting[]) => void;
}) {
  const update = (i: number, patch: Partial<ScheduledRunSetting>) =>
    onChange(schedules.map((s, j) => (j === i ? { ...s, ...patch } : s)));
  const add = () =>
    onChange([
      ...schedules,
      {
        id: newId(),
        workspace: projects[0]?.path ?? '',
        goal: '',
        time: '02:00',
        days: [1, 2, 3, 4, 5],
        hours: 2,
        enabled: true,
      },
    ]);
  // A schedule may name a project that is not open now; keep it in the list.
  const options = (s: ScheduledRunSetting) =>
    projects.some((p) => p.path === s.workspace) || !s.workspace
      ? projects
      : [...projects, { path: s.workspace, name: s.workspace }];

  return (
    <section className="settings-grid schedules">
      <h3 className="schedules-title">
        <PixelIcon name="schedule" height={20} /> Scheduled runs
      </h3>
      <p className="muted schedules-intro">
        At the time you set, the project&apos;s manager plans the goal and the plan starts as a run by itself.
        Floorlead must be open then, and the computer awake.
      </p>
      {schedules.map((s, i) => (
        <div key={s.id} className="schedule">
          <div className="schedule-row">
            <label className="schedule-on">
              <input
                type="checkbox"
                checked={s.enabled}
                onChange={(e) => update(i, { enabled: e.target.checked })}
              />
              On
            </label>
            <select value={s.workspace} onChange={(e) => update(i, { workspace: e.target.value })}>
              {!s.workspace && <option value="">Choose a project</option>}
              {options(s).map((p) => (
                <option key={p.path} value={p.path}>
                  {p.name}
                </option>
              ))}
            </select>
            <input
              type="time"
              value={s.time}
              aria-label="Time"
              onChange={(e) => update(i, { time: e.target.value })}
            />
            <input
              type="number"
              min={0.5}
              max={12}
              step={0.5}
              value={s.hours}
              aria-label="At most, in hours"
              title="At most, in hours"
              onChange={(e) => update(i, { hours: Number(e.target.value) })}
            />
            <span className="muted">h</span>
            <button
              className="link-button"
              aria-label="Remove this scheduled run"
              onClick={() => onChange(schedules.filter((_, j) => j !== i))}
            >
              ×
            </button>
          </div>
          <div className="schedule-days">
            {DAYS.map(([d, label]) => (
              <label key={d}>
                <input
                  type="checkbox"
                  checked={s.days.includes(d)}
                  onChange={(e) =>
                    update(i, {
                      days: e.target.checked ? [...s.days, d].sort() : s.days.filter((x) => x !== d),
                    })
                  }
                />
                {label}
              </label>
            ))}
          </div>
          <textarea
            rows={2}
            value={s.goal}
            maxLength={2000}
            placeholder="The goal, e.g. “Fix the failing tests and triage the open issues”"
            onChange={(e) => update(i, { goal: e.target.value })}
          />
        </div>
      ))}
      <button
        onClick={add}
        disabled={projects.length === 0}
        title={projects.length ? '' : 'Open a project first'}
      >
        Add a scheduled run
      </button>
    </section>
  );
}
