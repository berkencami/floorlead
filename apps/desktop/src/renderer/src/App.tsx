import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type CSSProperties,
  type PointerEvent as ReactPointerEvent,
} from 'react';
import type { AppInfo, AppSnapshot, ManagerState, Snapshot } from '../../shared/api.ts';
import { ActivityPanel } from './ActivityPanel.tsx';
import { ChangesPanel } from './ChangesPanel.tsx';
import { GitSetupButton } from './GitSetup.tsx';
import { Hud, PixelIcon, Toolbar, type ToolbarItem } from './Hud.tsx';
import { ManagerTerminal } from './ManagerTerminal.tsx';
import { NotesPanel } from './NotesPanel.tsx';
import { BriefPanel } from './BriefPanel.tsx';
import { TasksPanel } from './TasksPanel.tsx';
import { AgentCard } from './office/AgentCard.tsx';
import { MANAGER_ID } from './office/OfficeScene.ts';
import { ART_PACK, OfficeView } from './office/OfficeView.tsx';
import { ProposalCard, RunBar, RunReport } from './RunPanel.tsx';
import { SettingsDialog } from './SettingsDialog.tsx';
import { SetupCheck } from './SetupCheck.tsx';
import { ApprovalCards, formatTokens, TeamPanel } from './TeamPanel.tsx';

function statusText(m: ManagerState): string {
  switch (m.status) {
    case 'stopped':
      return 'Not running';
    case 'starting':
      return 'Starting…';
    case 'running':
      return m.activity === 'working' ? 'Working' : 'Waiting for you';
    case 'exited':
      return `Exited${m.exitCode === null ? '' : ` (code ${m.exitCode})`}`;
    case 'error':
      return 'Could not start';
  }
}

const statusClass = (m: ManagerState) => (m.status === 'running' ? m.activity : m.status);
const isRunning = (m: ManagerState) => m.status === 'running' || m.status === 'starting';

/** A panel that opens as a window over the office. */
type Panel = 'team' | 'tasks' | 'changes' | 'log' | 'notes' | 'brief';

const TALK_HEIGHT_KEY = 'floorlead.talkHeight';
const TALK_OPEN_KEY = 'floorlead.talkOpen';
const MIN_TALK = 160;

/** The talk drawer's height, dragged by the user and remembered. */
function useTalkHeight(): [number, (y: number, game: DOMRect) => void] {
  const [height, setHeight] = useState(() => Number(localStorage.getItem(TALK_HEIGHT_KEY)) || 320);
  const dragTo = useCallback((y: number, game: DOMRect) => {
    // The drawer sits on the toolbar (about 72 px); keep some office visible above it.
    const h = Math.round(Math.min(game.height - 200, Math.max(MIN_TALK, game.bottom - 72 - y)));
    setHeight(h);
    localStorage.setItem(TALK_HEIGHT_KEY, String(h));
  }, []);
  return [height, dragTo];
}

/** Per office, a number that changes whenever its manager starts a new session. */
function useSessionKeys(offices: Snapshot[]): Record<string, number> {
  const [keys, setKeys] = useState<Record<string, number>>({});
  const last = useRef<Record<string, string>>({});
  useEffect(() => {
    const starting = offices.filter(
      (o) => o.manager.status === 'starting' && last.current[o.id] !== 'starting',
    );
    for (const o of offices) last.current[o.id] = o.manager.status;
    if (starting.length) {
      setKeys((k) => ({ ...k, ...Object.fromEntries(starting.map((o) => [o.id, (k[o.id] ?? 0) + 1])) }));
    }
  }, [offices]);
  return keys;
}

function Tabs({ snap }: { snap: AppSnapshot }) {
  const api = window.floorlead;
  const close = (o: Snapshot) => {
    if (
      isRunning(o.manager) &&
      !window.confirm(`Close ${o.workspace?.name}? Its manager and workers stop.`)
    ) {
      return;
    }
    void api.closeWorkspace(o.id);
  };
  return (
    <nav className="tabs" role="tablist" aria-label="Open projects">
      {snap.offices.map((o) => (
        <div
          key={o.id}
          role="tab"
          aria-selected={o.id === snap.activeId}
          tabIndex={0}
          className={`tab${o.id === snap.activeId ? ' active' : ''}`}
          title={o.workspace?.path}
          onClick={() => api.selectOffice(o.id)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' || e.key === ' ') api.selectOffice(o.id);
          }}
        >
          <span className={`status ${statusClass(o.manager)}`} aria-label={statusText(o.manager)} />
          <span className="tab-name">{o.workspace?.name ?? o.id}</span>
          {o.approvals.length > 0 && (
            <span className="tab-badge" title={`${o.approvals.length} waiting for your approval`}>
              {o.approvals.length}
            </span>
          )}
          <button
            className="tab-close"
            aria-label={`Close ${o.workspace?.name ?? o.id}`}
            onClick={(e) => {
              e.stopPropagation();
              close(o);
            }}
          >
            ×
          </button>
        </div>
      ))}
    </nav>
  );
}

const PANEL_TITLES: Record<Panel, string> = {
  team: 'Team',
  tasks: 'Tasks',
  changes: 'Changes',
  log: 'Activity',
  notes: 'Notes',
  brief: 'Brief',
};

export function App() {
  const [info, setInfo] = useState<AppInfo | null>(null);
  const [snap, setSnap] = useState<AppSnapshot | null>(null);
  const [selected, setSelected] = useState<Record<string, string | null>>({});
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [panel, setPanel] = useState<Panel | null>(null);
  const [briefError, setBriefError] = useState<string | null>(null);
  const [talkOpen, setTalkOpenState] = useState(() => localStorage.getItem(TALK_OPEN_KEY) !== '0');
  const [talkHeight, dragTalk] = useTalkHeight();
  const api = window.floorlead;

  const setTalkOpen = useCallback((open: boolean | ((was: boolean) => boolean)) => {
    setTalkOpenState((was) => {
      const next = typeof open === 'function' ? open(was) : open;
      localStorage.setItem(TALK_OPEN_KEY, next ? '1' : '0');
      return next;
    });
  }, []);

  useEffect(() => {
    void api.appInfo().then((i) => {
      // The top bar leaves room for the system window buttons, which differ per OS.
      document.documentElement.dataset['os'] = i.os;
      setInfo(i);
    });
    void api.snapshot().then(setSnap);
    return api.onSnapshot(setSnap);
  }, [api]);

  // Ctrl+` opens and closes the talk drawer from anywhere, the terminal included; Escape closes
  // a panel window (not the drawer: the manager's terminal uses Escape itself).
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.ctrlKey && e.key === '`') {
        e.preventDefault();
        e.stopPropagation();
        setTalkOpen((o) => !o);
      } else if (e.key === 'Escape' && panel && !(e.target as HTMLElement | null)?.closest('.talk')) {
        setPanel(null);
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [panel, setTalkOpen]);

  // Files dropped anywhere on the window go into the brief (dropped on the Brief window, into its
  // open tab); without this the window would navigate to the file.
  const activeId = snap?.activeId ?? null;
  useEffect(() => {
    const over = (e: DragEvent) => {
      if (e.dataTransfer?.types.includes('Files')) e.preventDefault();
    };
    const drop = (e: DragEvent) => {
      e.preventDefault();
      const files = [...(e.dataTransfer?.files ?? [])];
      if (!activeId || files.length === 0) return;
      const paths = files.map((f) => api.pathForFile(f)).filter(Boolean);
      if (paths.length === 0) return;
      setPanel('brief');
      void api.addBrief(activeId, paths).then(setBriefError);
    };
    window.addEventListener('dragover', over);
    window.addEventListener('drop', drop);
    return () => {
      window.removeEventListener('dragover', over);
      window.removeEventListener('drop', drop);
    };
  }, [api, activeId]);

  const sessionKeys = useSessionKeys(snap?.offices ?? []);

  const startDrag = (e: ReactPointerEvent<HTMLDivElement>) => {
    const game = e.currentTarget.closest('.game');
    if (!game) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    const move = (ev: PointerEvent) => dragTalk(ev.clientY, game.getBoundingClientRect());
    const up = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  };

  if (!snap) return null;
  // Floating cards and windows stop above the talk drawer, or above the toolbar when it is closed.
  const office = snap.offices.find((o) => o.id === snap.activeId) ?? null;
  const selectedId = office ? (selected[office.id] ?? null) : null;
  const togglePanel = (p: Panel) => setPanel((cur) => (cur === p ? null : p));
  const working = office?.workers.filter((w) => w.status === 'working').length ?? 0;

  const tools: ToolbarItem[] = [
    { id: 'talk', icon: 'talk', label: 'Talk', active: talkOpen, onClick: () => setTalkOpen((o) => !o) },
    {
      id: 'team',
      icon: 'team',
      label: 'Team',
      active: panel === 'team',
      ...(working ? { badge: working } : {}),
      onClick: () => togglePanel('team'),
    },
    {
      id: 'tasks',
      icon: 'tasks',
      label: 'Tasks',
      active: panel === 'tasks',
      onClick: () => togglePanel('tasks'),
    },
    ...(office?.workspace?.isGitRepo
      ? [
          {
            id: 'changes',
            icon: 'changes' as const,
            label: 'Changes',
            active: panel === 'changes',
            onClick: () => togglePanel('changes'),
          },
        ]
      : []),
    { id: 'log', icon: 'log', label: 'Activity', active: panel === 'log', onClick: () => togglePanel('log') },
    {
      id: 'notes',
      icon: 'notes',
      label: 'Notes',
      active: panel === 'notes',
      onClick: () => togglePanel('notes'),
    },
    {
      id: 'brief',
      icon: 'brief',
      label: 'Brief',
      active: panel === 'brief',
      ...(office?.brief?.length ? { badge: office.brief.filter((b) => b.active).length } : {}),
      onClick: () => togglePanel('brief'),
    },
    { id: 'settings', icon: 'settings', label: 'Settings', onClick: () => setSettingsOpen(true) },
  ];

  return (
    <main className="shell">
      <header className="topbar">
        <div className="brand">
          <span className="brand-mark" aria-hidden="true" />
          Floorlead
        </div>
        <Tabs snap={snap} />
      </header>
      {settingsOpen && (
        <SettingsDialog
          onClose={() => setSettingsOpen(false)}
          projects={(snap?.offices ?? []).flatMap((o) =>
            o.workspace ? [{ path: o.workspace.path, name: o.workspace.name }] : [],
          )}
        />
      )}

      {office ? (
        <section
          className="game"
          aria-label={`Office of ${office.workspace?.name ?? office.id}`}
          style={{ '--talk-space': `${talkOpen ? talkHeight + 116 : 104}px` } as CSSProperties}
        >
          <OfficeView
            key={office.id}
            snapshot={office}
            selectedId={selectedId}
            onSelect={(id) => {
              // The manager is who you talk to: clicking it opens the conversation.
              if (id === MANAGER_ID) {
                setTalkOpen(true);
                return;
              }
              setSelected((s) => ({ ...s, [office.id]: s[office.id] === id ? null : id }));
            }}
          />

          <div className="hud-layer">
            {/* The left column: the HUD, and under it the open panel window. */}
            <div className="hud-col">
              <Hud office={office} usage={snap.usage} />
              {panel && (
                <section
                  className={`window pixel-panel pane${panel === 'tasks' || panel === 'brief' || panel === 'notes' ? ' wide' : ''}`}
                  aria-label={PANEL_TITLES[panel]}
                >
                  <header className="window-head">
                    <span>{PANEL_TITLES[panel]}</span>
                    <button className="window-close" aria-label="Close" onClick={() => setPanel(null)}>
                      ×
                    </button>
                  </header>
                  <div className="window-body">
                    {panel === 'team' && <TeamPanel workers={office.workers} selectedId={selectedId} />}
                    {panel === 'tasks' && <TasksPanel board={office.board ?? null} />}
                    {panel === 'changes' && (
                      <ChangesPanel officeId={office.id} refreshKey={office.activity.at(-1)?.id ?? 0} />
                    )}
                    {panel === 'log' && <ActivityPanel items={office.activity} />}
                    {panel === 'notes' && (
                      <NotesPanel officeId={office.id} notes={office.notes ?? []} map={office.projectMap} />
                    )}
                    {panel === 'brief' && (
                      <BriefPanel
                        officeId={office.id}
                        items={office.brief ?? []}
                        error={briefError}
                        onError={setBriefError}
                      />
                    )}
                  </div>
                </section>
              )}
            </div>
            <div className="run-strip">
              <RunBar office={office} />
            </div>
          </div>

          {/* Things that wait for the user, like quests: the plan, a finished run, approvals. */}
          <div className="quests pane">
            <ProposalCard office={office} />
            <RunReport office={office} />
            <ApprovalCards officeId={office.id} items={office.approvals} />
          </div>

          {selectedId && (
            <AgentCard
              office={office}
              selectedId={selectedId}
              onClose={() => setSelected((s) => ({ ...s, [office.id]: null }))}
            />
          )}

          <section
            className={`talk pixel-panel-dark${talkOpen ? ' open' : ''}`}
            style={{ height: talkHeight }}
            aria-label="Talk to the Office Manager"
            aria-hidden={!talkOpen}
          >
            <div
              className="talk-grip"
              role="separator"
              aria-orientation="horizontal"
              aria-label="Resize the conversation"
              onPointerDown={startDrag}
            />
            <header className="window-head talk-head">
              <span className="talk-title">
                <span className={`status ${statusClass(office.manager)}`} />
                Office Manager
                <span className="talk-meta">
                  {statusText(office.manager)} · {office.managerCli}
                  {office.managerTokens > 0 && ` · ${formatTokens(office.managerTokens)} tokens`}
                </span>
              </span>
              <span className="talk-actions">
                {office.workspace && !office.workspace.isGitRepo && (
                  <span className="warn">
                    Not a git repository <GitSetupButton officeId={office.id} />
                  </span>
                )}
                {!isRunning(office.manager) && (
                  <button className="small-button" onClick={() => void api.startManager(office.id)}>
                    Restart
                  </button>
                )}
                <button
                  className="window-close"
                  title="Hide (Ctrl+`)"
                  aria-label="Hide the conversation"
                  onClick={() => setTalkOpen(false)}
                >
                  ▾
                </button>
              </span>
            </header>
            {office.manager.status === 'error' && <div className="error">{office.manager.message}</div>}
            <ManagerTerminal key={office.id} officeId={office.id} sessionKey={sessionKeys[office.id] ?? 0} />
          </section>

          <Toolbar items={tools} onNewProject={() => void api.openWorkspace()} />
          <span className="art-credit">{ART_PACK.credit}</span>
        </section>
      ) : (
        <section className="title-screen">
          <div className="title-card pixel-panel">
            <span className="brand-mark" aria-hidden="true" />
            <h1>Floorlead</h1>
            <p>One manager, many agents. Open a project folder to set up its office.</p>
            <button className="pixel-button" onClick={() => void api.openWorkspace()}>
              <PixelIcon name="plus" height={20} /> Open a project
            </button>
            <SetupCheck compact />
            <button className="link-button" onClick={() => setSettingsOpen(true)}>
              Settings
            </button>
            <span className="muted version">{info ? `${info.version} · ${info.os}` : ''}</span>
          </div>
        </section>
      )}
    </main>
  );
}
