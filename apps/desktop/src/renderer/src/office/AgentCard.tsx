// The details of the character clicked in the office, over a corner of it.
import type { Snapshot } from '../../../shared/api.ts';
import { formatTokens } from '../TeamPanel.tsx';
import { MANAGER_ID } from './OfficeScene.ts';

export function AgentCard({
  office,
  selectedId,
  onClose,
}: {
  office: Snapshot;
  selectedId: string;
  onClose: () => void;
}) {
  const waiting = office.approvals.filter((a) => a.agentId === selectedId).length;
  let title: string;
  let rows: Array<[string, string]>;
  let text: string | undefined;

  if (selectedId === MANAGER_ID) {
    const m = office.manager;
    title = `Office Manager · ${office.managerCli}`;
    rows = [
      [
        'Status',
        m.status === 'running' ? (m.activity === 'working' ? 'working' : 'waiting for you') : m.status,
      ],
      ['Used', `${formatTokens(office.managerTokens)} tokens`],
    ];
  } else {
    const w = office.workers.find((x) => x.id === selectedId);
    if (!w) return null;
    title = `${w.id} · ${w.role}`;
    rows = [
      ['Runs on', `${w.cli}${w.model !== 'default' ? ` (${w.model})` : ''}`],
      ['Status', w.status],
      ['Done', `${w.tasksDone} task${w.tasksDone === 1 ? '' : 's'} · ${formatTokens(w.tokens)} tokens`],
    ];
    if (w.task) rows.push([w.status === 'working' ? 'Working on' : 'Last task', w.task]);
    text = w.status === 'working' ? w.lastText : w.report?.text;
  }
  if (waiting) rows.push(['Needs you', `${waiting} approval${waiting === 1 ? '' : 's'}`]);

  return (
    <div className="agent-card" role="dialog" aria-label={title}>
      <div className="agent-card-head">
        <strong>{title}</strong>
        <button className="link-button" aria-label="Close" onClick={onClose}>
          ×
        </button>
      </div>
      <dl>
        {rows.map(([k, v]) => (
          <div key={k}>
            <dt>{k}</dt>
            <dd>{v}</dd>
          </div>
        ))}
      </dl>
      {text && <div className="agent-card-text">{text}</div>}
    </div>
  );
}
