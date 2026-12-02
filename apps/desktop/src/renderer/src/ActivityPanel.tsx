import { useEffect, useRef } from 'react';
import type { ActivityItem } from '../../shared/api.ts';

const LABEL: Record<ActivityItem['kind'], string> = {
  denied: 'Blocked',
  tool: 'Tool',
  prompt: 'Request',
  turn_end: 'Done',
  notification: 'Waiting',
  session: 'Session',
  hired: 'Hired',
  task: 'Task',
  report: 'Report',
  dismissed: 'Dismissed',
  approval: 'Approval',
  commit: 'Commit',
  run: 'Run',
  limit: 'Limit',
  breaker: 'Breaker',
  note: 'Note',
};

const time = (at: number) =>
  new Date(at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });

export function ActivityPanel({ items }: { items: ActivityItem[] }) {
  const end = useRef<HTMLLIElement>(null);
  // A block body: scrollIntoView returns a promise in newer Chromium, and React would take a
  // returned value for a cleanup function.
  useEffect(() => {
    end.current?.scrollIntoView({ block: 'end' });
  }, [items.length]);

  if (items.length === 0)
    return <p className="empty-note">Nothing yet. What the manager and its workers do shows up here.</p>;

  return (
    <ol className="activity">
      {items.map((item) => (
        <li key={item.id} className={`activity-item kind-${item.kind}`}>
          <div className="activity-head">
            <span>
              <span className="badge">{LABEL[item.kind]}</span> · {item.agentId}
            </span>
            <time>{time(item.at)}</time>
          </div>
          <div className="activity-text">{item.text}</div>
          {item.detail && <code className="activity-detail">{item.detail}</code>}
        </li>
      ))}
      <li ref={end} aria-hidden="true" />
    </ol>
  );
}
