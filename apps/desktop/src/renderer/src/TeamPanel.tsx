import { useEffect, useRef } from 'react';
import type { ApprovalRequest, WorkerInfo } from '../../shared/api.ts';

/** 1234 → "1.2k", 3_400_000 → "3.4M". */
export function formatTokens(n: number): string {
  if (n < 1000) return String(n);
  if (n < 1_000_000) return `${(n / 1000).toFixed(n < 10_000 ? 1 : 0)}k`;
  return `${(n / 1_000_000).toFixed(1)}M`;
}

export function ApprovalCards({ officeId, items }: { officeId: string; items: ApprovalRequest[] }) {
  const api = window.floorlead;
  if (items.length === 0) return null;
  return (
    <section className="approvals" aria-label="Waiting for your approval">
      <h2>Needs your approval</h2>
      {items.map((a) => (
        <div key={a.id} className="approval" role="alertdialog" aria-label={a.title}>
          <div className="approval-title">{a.title}</div>
          {a.detail && <code className="activity-detail">{a.detail}</code>}
          <div className="approval-actions">
            <button onClick={() => api.answerApproval(officeId, a.id, false)}>Deny</button>
            <button className="primary" onClick={() => api.answerApproval(officeId, a.id, true)}>
              Approve
            </button>
          </div>
        </div>
      ))}
    </section>
  );
}

export function TeamPanel({ workers, selectedId }: { workers: WorkerInfo[]; selectedId: string | null }) {
  const list = useRef<HTMLUListElement>(null);
  // Clicking someone in the office brings their card into view.
  useEffect(() => {
    if (!selectedId) return;
    const el = list.current?.querySelector<HTMLElement>(`[data-worker="${CSS.escape(selectedId)}"]`);
    el?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  }, [selectedId]);

  return (
    <section aria-label="Team">
      <h2>Team</h2>
      {workers.length === 0 ? (
        <p className="empty-note">No workers yet. The manager hires them when there is work.</p>
      ) : (
        <ul className="team" ref={list}>
          {workers.map((w) => (
            <li key={w.id} data-worker={w.id} className={`worker${w.id === selectedId ? ' selected' : ''}`}>
              <div className="worker-head">
                <strong>{w.id}</strong>
                <span className="muted">{w.cli}</span>
                <span
                  className={`status ${w.status === 'working' ? 'working' : w.status === 'idle' ? 'waiting' : 'stopped'}`}
                >
                  {w.status === 'working' ? 'Working' : w.status === 'idle' ? 'Idle' : 'Stopped'}
                </span>
              </div>
              {w.task && <div className="worker-task">{w.task}</div>}
              {w.status === 'working' && w.lastText && <div className="muted worker-last">{w.lastText}</div>}
              {w.status !== 'working' && w.report && (
                <details className="worker-report">
                  <summary className={w.report.ok ? '' : 'warn'}>
                    {w.report.ok ? 'Report' : 'Did not finish'}
                  </summary>
                  <div className="report-text">{w.report.text}</div>
                </details>
              )}
              {w.tokens > 0 && (
                <div className="muted worker-cost" title="Input, output and cache tokens together">
                  {formatTokens(w.tokens)} tokens · {w.tasksDone} done
                  {w.filesChanged ? ` · ${w.filesChanged} files last task` : ''}
                </div>
              )}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
