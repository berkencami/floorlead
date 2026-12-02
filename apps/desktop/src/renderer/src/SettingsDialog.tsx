// App settings (docs/DESIGN.md §6, §7, §15, §16): roles, team limits, git policy, runs, tokens.
// The main process validates everything before saving; new agents use the new settings.
import { useEffect, useState, type ReactNode } from 'react';
import type { AppSettings, SettingsView } from '../../shared/api.ts';
import { SetupCheck } from './SetupCheck.tsx';
import { Schedules, type Project } from './Schedules.tsx';

const KNOWN_CLIS = ['claude', 'codex', 'gemini'];

function Field({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) {
  return (
    <label className="field">
      <span>
        {label}
        {hint && <span className="muted"> · {hint}</span>}
      </span>
      {children}
    </label>
  );
}

function Choice<T extends string>({
  value,
  options,
  onChange,
}: {
  value: T;
  options: Array<[T, string]>;
  onChange: (v: T) => void;
}) {
  return (
    <select value={value} onChange={(e) => onChange(e.target.value as T)}>
      {options.map(([v, label]) => (
        <option key={v} value={v}>
          {label}
        </option>
      ))}
    </select>
  );
}

function NumberInput({
  value,
  onChange,
  min,
  max,
  step = 1,
}: {
  value: number;
  onChange: (v: number) => void;
  min: number;
  max: number;
  step?: number;
}) {
  return (
    <input
      type="number"
      value={value}
      min={min}
      max={max}
      step={step}
      onChange={(e) => onChange(Number(e.target.value))}
    />
  );
}

/** 0.85 ↔ 85 (%). */
const Percent = ({ value, onChange }: { value: number; onChange: (v: number) => void }) => (
  <NumberInput value={Math.round(value * 100)} min={10} max={100} onChange={(v) => onChange(v / 100)} />
);

export function SettingsDialog({ onClose, projects }: { onClose: () => void; projects: Project[] }) {
  const api = window.floorlead;
  const [view, setView] = useState<SettingsView | null>(null);
  const [s, setS] = useState<AppSettings | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [newRole, setNewRole] = useState('');

  useEffect(() => {
    void api.getSettings().then((v) => {
      setView(v);
      setS(structuredClone(v.settings));
    });
  }, [api]);

  if (!view || !s) return null;
  const clis = [...new Set([...view.clis, ...KNOWN_CLIS, ...s.fallback])];
  const cliOptions = clis.map((c): [string, string] => [
    c,
    view.clis.includes(c) ? c : `${c} (not supported yet)`,
  ]);
  const set = (fn: (d: AppSettings) => void) =>
    setS((cur) => {
      if (!cur) return cur;
      const next = structuredClone(cur);
      fn(next);
      return next;
    });

  const save = async () => {
    const err = await api.saveSettings(s);
    if (err) setError(err);
    else onClose();
  };

  return (
    <div className="modal-backdrop" role="presentation" onClick={onClose}>
      <div
        className="modal settings"
        role="dialog"
        aria-modal="true"
        aria-labelledby="settings-title"
        onClick={(e) => e.stopPropagation()}
      >
        <h2 id="settings-title">Settings</h2>
        {view.error && (
          <div className="error">
            The settings file could not be used, so defaults are shown. Saving replaces it. {view.error}
          </div>
        )}

        <section>
          <h3>On this computer</h3>
          <SetupCheck />
        </section>

        <section>
          <h3>Roles</h3>
          <p className="muted">
            Which CLI and model each kind of worker runs on. The manager picks roles from here.
          </p>
          <table className="settings-table">
            <thead>
              <tr>
                <th>Role</th>
                <th>CLI</th>
                <th>Model</th>
                <th />
              </tr>
            </thead>
            <tbody>
              <tr>
                <td>
                  <strong>manager</strong>
                </td>
                <td>
                  <Choice
                    value={s.manager.cli}
                    options={cliOptions}
                    onChange={(v) => set((d) => (d.manager.cli = v))}
                  />
                </td>
                <td>
                  <input
                    value={s.manager.model}
                    onChange={(e) => set((d) => (d.manager.model = e.target.value))}
                  />
                </td>
                <td />
              </tr>
              {Object.entries(s.roles).map(([role, r]) => (
                <tr key={role}>
                  <td>{role}</td>
                  <td>
                    <Choice
                      value={r.cli}
                      options={cliOptions}
                      onChange={(v) => set((d) => (d.roles[role]!.cli = v))}
                    />
                  </td>
                  <td>
                    <input
                      value={r.model}
                      placeholder="default"
                      onChange={(e) => set((d) => (d.roles[role]!.model = e.target.value))}
                    />
                  </td>
                  <td>
                    <button
                      aria-label={`Remove the ${role} role`}
                      onClick={() => set((d) => delete d.roles[role])}
                    >
                      ×
                    </button>
                  </td>
                </tr>
              ))}
              <tr>
                <td>
                  <input
                    value={newRole}
                    placeholder="new role"
                    onChange={(e) => setNewRole(e.target.value.toLowerCase())}
                  />
                </td>
                <td colSpan={3}>
                  <button
                    disabled={!/^[a-z][a-z0-9-]{0,31}$/.test(newRole) || newRole in s.roles}
                    onClick={() => {
                      set((d) => (d.roles[newRole] = { cli: 'claude', model: 'default' }));
                      setNewRole('');
                    }}
                  >
                    Add role
                  </button>
                </td>
              </tr>
            </tbody>
          </table>
          <p className="muted">
            Model: <code>default</code>, or a CLI model name such as <code>sonnet</code>, <code>opus</code>,{' '}
            <code>haiku</code>.
          </p>
        </section>

        <section className="settings-grid">
          <h3>Team</h3>
          <Field label="Workers at once">
            <NumberInput
              value={s.limits.maxWorkers}
              min={1}
              max={32}
              onChange={(v) => set((d) => (d.limits.maxWorkers = v))}
            />
          </Field>
          <Field label="Hiring">
            <Choice
              value={s.limits.hiring}
              options={[
                ['auto', 'The manager decides'],
                ['ask', 'Ask me every time'],
              ]}
              onChange={(v) => set((d) => (d.limits.hiring = v))}
            />
          </Field>
          <Field label="Other CLI than the role default">
            <Choice
              value={s.limits.modelOverride}
              options={[
                ['forbidden', 'Never'],
                ['ask', 'Ask me'],
                ['allowed', 'Allowed'],
              ]}
              onChange={(v) => set((d) => (d.limits.modelOverride = v))}
            />
          </Field>
          <Field label="No new tasks for a worker after" hint="tokens; empty: no cap">
            <input
              type="number"
              min={1}
              step={100000}
              placeholder="no cap"
              value={s.limits.workerTokenCap ?? ''}
              onChange={(e) =>
                set((d) => {
                  const v = Math.round(Number(e.target.value));
                  d.limits.workerTokenCap = e.target.value === '' || !(v > 0) ? null : v;
                })
              }
            />
          </Field>
        </section>

        <section className="settings-grid">
          <h3>Git</h3>
          <Field label="Commits" hint="always as you, never with AI credits">
            <Choice
              value={s.git.commit}
              options={[
                ['never', 'Never: I commit myself'],
                ['ask', 'Ask me for each commit'],
                ['auto', 'Commit verified work'],
              ]}
              onChange={(v) => set((d) => (d.git.commit = v))}
            />
          </Field>
          <Field label="Protected branches" hint="never pushed to">
            <input
              value={s.git.protectedBranches.join(', ')}
              onChange={(e) =>
                set(
                  (d) =>
                    (d.git.protectedBranches = e.target.value
                      .split(',')
                      .map((b) => b.trim())
                      .filter(Boolean)),
                )
              }
            />
          </Field>
          <Field label="Pushing" hint="never --force, never protected branches">
            <Choice
              value={s.git.push}
              options={[
                ['never', 'Never'],
                ['ask', 'Ask me for each push'],
                ['auto', 'When the manager decides'],
              ]}
              onChange={(v) => set((d) => (d.git.push = v))}
            />
          </Field>
          <Field label="Pull requests" hint="with the GitHub CLI">
            <Choice
              value={s.git.openPr}
              options={[
                ['never', 'Never'],
                ['ask', 'Ask me for each one'],
              ]}
              onChange={(v) => set((d) => (d.git.openPr = v))}
            />
          </Field>
          <p className="muted span">Runs always commit verified work on their own branch and never push.</p>
        </section>

        <section className="settings-grid">
          <h3>Runs</h3>
          <Field label="Pause at the 5-hour limit" hint="%">
            <Percent
              value={s.runs.fiveHourHeadroom}
              onChange={(v) => set((d) => (d.runs.fiveHourHeadroom = v))}
            />
          </Field>
          <Field label="Pause at the weekly limit" hint="%">
            <Percent
              value={s.runs.weeklyHeadroom}
              onChange={(v) => set((d) => (d.runs.weeklyHeadroom = v))}
            />
          </Field>
          <Field label="Stop after unfinished tasks in a row">
            <NumberInput
              value={s.runs.maxFailuresInRow}
              min={1}
              max={50}
              onChange={(v) => set((d) => (d.runs.maxFailuresInRow = v))}
            />
          </Field>
          <Field label="Stop after no progress for" hint="minutes">
            <NumberInput
              value={s.runs.noProgressMinutes}
              min={5}
              max={1440}
              onChange={(v) => set((d) => (d.runs.noProgressMinutes = v))}
            />
          </Field>
          <Field label="Time to wrap up after the time box" hint="minutes">
            <NumberInput
              value={s.runs.graceMinutes}
              min={1}
              max={120}
              onChange={(v) => set((d) => (d.runs.graceMinutes = v))}
            />
          </Field>
        </section>

        <section className="settings-grid">
          <h3>Tokens</h3>
          <Field label="Read large files only in parts above" hint="KB">
            <NumberInput
              value={s.tokens.wholeReadLimitKb}
              min={8}
              max={10000}
              onChange={(v) => set((d) => (d.tokens.wholeReadLimitKb = v))}
            />
          </Field>
          <Field label="Turns per worker task">
            <NumberInput
              value={s.tokens.maxTurnsPerTask}
              min={5}
              max={1000}
              onChange={(v) => set((d) => (d.tokens.maxTurnsPerTask = v))}
            />
          </Field>
          <Field label="Flag a worker as stuck after reads in a row">
            <NumberInput
              value={s.tokens.stallReads}
              min={5}
              max={500}
              onChange={(v) => set((d) => (d.tokens.stallReads = v))}
            />
          </Field>
          <Field label="Model for workers' own subagents" hint="or inherit">
            <input
              value={s.tokens.workerSubagentModel}
              onChange={(e) => set((d) => (d.tokens.workerSubagentModel = e.target.value))}
            />
          </Field>
        </section>

        <Schedules
          schedules={s.schedules ?? []}
          projects={projects}
          onChange={(next) => set((d) => (d.schedules = next))}
        />

        {error && <div className="error">{error}</div>}
        <div className="modal-actions">
          <span className="muted settings-path" title={view.path}>
            New agents use the new settings; restart the manager for its own.
          </span>
          <button onClick={onClose}>Cancel</button>
          <button className="primary" onClick={() => void save()}>
            Save
          </button>
        </div>
      </div>
    </div>
  );
}
