// Autonomous runs in the UI (docs/DESIGN.md §16): the form that starts one, the bar while it
// goes, the report when it is over, and the account usage in the status bar.
import { useEffect, useState } from 'react';
import type { RunInfo, Snapshot } from '../../shared/api.ts';
import { GitSetupButton } from './GitSetup.tsx';
import { formatTokens } from './TeamPanel.tsx';

const clock = (ms: number) => new Date(ms).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });

function duration(ms: number): string {
  const m = Math.max(0, Math.round(ms / 60_000));
  return m >= 60 ? `${Math.floor(m / 60)}h ${String(m % 60).padStart(2, '0')}m` : `${m}m`;
}

/** A clock that re-renders every half minute. */
function useNow(): number {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(t);
  }, []);
  return now;
}

const isActive = (r: RunInfo | null) => !!r && ['running', 'paused', 'finishing'].includes(r.status);
export const runIsActive = isActive;

/** Minutes until the next 07:00. */
function untilMorning(): number {
  const now = new Date();
  const t = new Date(now);
  t.setHours(7, 0, 0, 0);
  if (t <= now) t.setDate(t.getDate() + 1);
  return Math.round((t.getTime() - now.getTime()) / 60_000);
}

/** Longest run "until it is done" may take, as a safety net. */
const UNTIL_DONE_MINUTES = 12 * 60;

/**
 * The plan the manager proposed (propose_run): the user starts it as a run, or sends it back with
 * a note. The only way a run starts.
 */
export function ProposalCard({ office }: { office: Snapshot }) {
  const api = window.floorlead;
  const [minutes, setMinutes] = useState(UNTIL_DONE_MINUTES);
  const [changing, setChanging] = useState(false);
  const [note, setNote] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const p = office.proposal;
  if (!p) return null;
  const choices: Array<[string, number]> = [
    [`Until it is done (at most ${UNTIL_DONE_MINUTES / 60} h)`, UNTIL_DONE_MINUTES],
    ['1 hour', 60],
    ['2 hours', 120],
    ['4 hours', 240],
    [`Until 07:00 (${duration(untilMorning() * 60_000)})`, untilMorning()],
  ];

  const start = async () => {
    setBusy(true);
    setError(null);
    const err = await api.acceptProposal(office.id, minutes);
    setBusy(false);
    if (err) setError(err);
  };

  return (
    <section className="proposal" aria-label="Proposed plan">
      <h2>Plan ready</h2>
      <div className="proposal-goal">{p.goal}</div>
      <pre className="proposal-plan">{p.plan}</pre>
      {(() => {
        // The brief items the plan works from, and those it leaves out (the user may switch them off).
        const used = new Set(office.board?.tasks.flatMap((t) => t.brief ?? []) ?? []);
        const items = (office.brief ?? []).filter((b) => b.active);
        if (items.length === 0) return null;
        const names = (bs: typeof items) => bs.map((b) => b.name).join(', ');
        const inPlan = items.filter((b) => used.has(b.id));
        const left = items.filter((b) => !used.has(b.id));
        return (
          <p className="proposal-brief muted">
            {inPlan.length > 0 && <>Works from the brief: {names(inPlan)}. </>}
            {left.length > 0 && <>Not used by any task: {names(left)}.</>}
          </p>
        );
      })()}
      {!office.workspace?.isGitRepo && (
        <div className="warn wrap">
          No git here: the run changes files in place, with nothing to roll back. Safer: put the folder under
          git first, then the run gets its own branch. <GitSetupButton officeId={office.id} />
        </div>
      )}
      {changing ? (
        <>
          <textarea
            className="proposal-note"
            value={note}
            onChange={(e) => setNote(e.target.value)}
            rows={3}
            placeholder="What should change?"
            autoFocus
          />
          <div className="approval-actions">
            <button onClick={() => setChanging(false)}>Back</button>
            <button
              className="primary"
              disabled={!note.trim()}
              onClick={() => api.declineProposal(office.id, note)}
            >
              Send to the manager
            </button>
          </div>
        </>
      ) : (
        <>
          <label className="field">
            <span>Work</span>
            <select value={minutes} onChange={(e) => setMinutes(Number(e.target.value))}>
              {choices.map(([label, m]) => (
                <option key={label} value={m}>
                  {label}
                </option>
              ))}
            </select>
          </label>
          <p className="muted">
            The team then works on its own
            {office.workspace?.isGitRepo ? ', on a new branch, committing each verified task' : ''}. It asks
            you nothing; whatever needs you goes on a list.
          </p>
          {error && <div className="error">{error}</div>}
          <div className="approval-actions">
            <button onClick={() => setChanging(true)}>Request changes</button>
            <button className="primary" disabled={busy} onClick={() => void start()}>
              {busy ? 'Starting…' : 'Start run'}
            </button>
          </div>
        </>
      )}
    </section>
  );
}

/** Under the tabs while a run goes, or when one was interrupted. */
export function RunBar({ office }: { office: Snapshot }) {
  const api = window.floorlead;
  const now = useNow();
  const [error, setError] = useState<string | null>(null);
  const r = office.run;
  if (!r || !(isActive(r) || r.status === 'interrupted')) return null;

  if (r.status === 'interrupted') {
    return (
      <div className="runbar interrupted" role="status">
        <span>
          ⏸ A run on {r.branch} was interrupted: {r.reason}
        </span>
        {error && <span className="warn">{error}</span>}
        <span className="runbar-actions">
          <button className="primary" onClick={() => void api.resumeRun(office.id).then((e) => setError(e))}>
            Resume run
          </button>
          <button onClick={() => api.closeRunReport(office.id)}>Discard</button>
        </span>
      </div>
    );
  }

  const label =
    r.status === 'paused'
      ? `😴 Paused for the usage limit until ${clock(r.resumesAt ?? now)}`
      : r.status === 'finishing'
        ? '🌙 Time is up: finishing'
        : `🌙 Running · ${duration(r.endsAt - now)} left (until ${clock(r.endsAt)})`;
  return (
    <div className={`runbar ${r.status}`} role="status">
      <span>{label}</span>
      <span className="muted">
        {r.branch
          ? `${r.branch} · ${r.commits.length} ${r.commits.length === 1 ? 'commit' : 'commits'}`
          : `no git · ${r.files.length} ${r.files.length === 1 ? 'file' : 'files'} changed`}{' '}
        · {r.tasksDone} {r.tasksDone === 1 ? 'task' : 'tasks'} done
        {r.forYou.length > 0 && ` · ${r.forYou.length} for you`}
      </span>
      <span className="runbar-actions">
        <button
          onClick={() => {
            if (window.confirm('Stop the run? Running workers finish their current step.')) {
              void api.stopRun(office.id);
            }
          }}
        >
          Stop run
        </button>
      </span>
    </div>
  );
}

/** What happened while the user was away. */
export function RunReport({ office }: { office: Snapshot }) {
  const api = window.floorlead;
  const r = office.run;
  if (!r || isActive(r) || r.status === 'interrupted' || r.reportClosed) return null;
  const title =
    r.status === 'done'
      ? 'Run finished'
      : r.status === 'stopped'
        ? 'Run stopped'
        : 'Run stopped by a breaker';
  return (
    <section className="run-report" aria-label="Run report">
      <h2>{title}</h2>
      <p className={r.status === 'tripped' ? 'warn' : 'muted'}>{r.reason}</p>
      <dl>
        <dt>Goal</dt>
        <dd>{r.goal}</dd>
        <dt>Branch</dt>
        <dd>
          {r.branch ? (
            <>
              <code>{r.branch}</code> from <code>{r.baseBranch}</code>
            </>
          ) : (
            'none (no git): changes went straight into the folder'
          )}
        </dd>
        <dt>Time</dt>
        <dd>
          {clock(r.startedAt)} – {clock(r.endedAt ?? r.startedAt)} ·{' '}
          {duration((r.endedAt ?? r.startedAt) - r.startedAt)}
        </dd>
        <dt>Work</dt>
        <dd>
          {r.tasksDone} tasks done, {r.tasksFailed} not finished · {formatTokens(r.tokens)} worker tokens
        </dd>
      </dl>
      {r.summary && (
        <>
          <h3>Summary</h3>
          <div className="report-text run-summary">{r.summary}</div>
        </>
      )}
      {r.branch && (
        <>
          <h3>Commits ({r.commits.length})</h3>
          {r.commits.length ? (
            <ul className="run-list">
              {r.commits.map((c) => (
                <li key={c.hash}>
                  <code>{c.hash}</code> {c.header}
                </li>
              ))}
            </ul>
          ) : (
            <p className="muted">None.</p>
          )}
        </>
      )}
      <h3>Files changed ({r.files.length})</h3>
      {r.files.length ? (
        <ul className="run-list">
          {r.files.map((f) => (
            <li key={f}>
              <code>{f}</code>
            </li>
          ))}
        </ul>
      ) : (
        <p className="muted">None seen.</p>
      )}
      <h3>For you ({r.forYou.length})</h3>
      {r.forYou.length ? (
        <ul className="run-list">
          {r.forYou.map((f, i) => (
            <li key={i}>
              <strong>{f.what}</strong> <span className="muted">({f.agentId})</span>
              <div className="muted">{f.why}</div>
            </li>
          ))}
        </ul>
      ) : (
        <p className="muted">Nothing.</p>
      )}
      <p className="muted">
        {r.branch
          ? 'Review the branch, revert what you don’t want, then merge it. Nothing was pushed.'
          : 'Review the changed files above; without git there is no automatic way back.'}
      </p>
      <button onClick={() => api.closeRunReport(office.id)}>Close report</button>
    </section>
  );
}
