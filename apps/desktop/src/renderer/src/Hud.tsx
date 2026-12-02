// The game layer over the office: the HUD in the top-left corner, the toolbar at the bottom and
// the pixel icons they use. Panels open as windows over the office (see App.tsx).
import { useState } from 'react';
import type { AccountUsage, Snapshot } from '../../shared/api.ts';
import { formatTokens } from './TeamPanel.tsx';
import activityUrl from './assets/ui/icon-activity.png';
import briefUrl from './assets/ui/icon-brief.png';
import changesUrl from './assets/ui/icon-changes.png';
import chevronUrl from './assets/ui/icon-chevron.png';
import coinUrl from './assets/ui/icon-coin.png';
import notesUrl from './assets/ui/icon-notes.png';
import scheduleUrl from './assets/ui/icon-schedule.png';
import tasksUrl from './assets/ui/icon-tasks.png';
import newProjectUrl from './assets/ui/icon-new-project.png';
import settingsUrl from './assets/ui/icon-settings.png';
import talkUrl from './assets/ui/icon-talk.png';
import teamUrl from './assets/ui/icon-team.png';

/** The UI kit's icons (assets/ui, art/README.md), drawn at whole art pixels. */
const ICONS = {
  talk: { url: talkUrl, w: 28, h: 28 },
  team: { url: teamUrl, w: 31, h: 26 },
  changes: { url: changesUrl, w: 25, h: 28 },
  log: { url: activityUrl, w: 26, h: 30 },
  settings: { url: settingsUrl, w: 27, h: 28 },
  plus: { url: newProjectUrl, w: 29, h: 25 },
  notes: { url: notesUrl, w: 33, h: 27 },
  tasks: { url: tasksUrl, w: 33, h: 32 },
  brief: { url: briefUrl, w: 28, h: 34 },
  schedule: { url: scheduleUrl, w: 31, h: 30 },
  coin: { url: coinUrl, w: 23, h: 23 },
} as const;

export type IconName = keyof typeof ICONS;

/** An icon at its own size, or scaled to `height` (pixels stay crisp, if a little uneven). */
export function PixelIcon({ name, height }: { name: IconName; height?: number }) {
  const icon = ICONS[name];
  const h = height ?? icon.h;
  return (
    <img
      className="pixel-icon"
      src={icon.url}
      width={Math.round((icon.w * h) / icon.h)}
      height={h}
      alt=""
      aria-hidden="true"
      draggable={false}
    />
  );
}

function Bar({ label, value }: { label: string; value: number | undefined }) {
  const pct = value === undefined ? null : Math.round(value * 100);
  const level = pct === null ? '' : pct >= 85 ? ' high' : pct >= 60 ? ' mid' : '';
  return (
    <div className="hud-bar" title={pct === null ? `${label}: not reported yet` : `${label}: ${pct}% used`}>
      <span className="hud-bar-label">{label}</span>
      <span className={`hud-bar-track${level}`}>
        <span className="hud-bar-fill" style={{ width: `${pct ?? 0}%` }} />
      </span>
      <span className="hud-bar-value">{pct === null ? '–' : `${pct}%`}</span>
    </div>
  );
}

const PROVIDER_NAMES: Record<string, string> = { claude: 'Claude', gemini: 'Gemini', codex: 'Codex' };
const providerName = (cli: string) => PROVIDER_NAMES[cli] ?? cli;
const clock = (ms: number) => new Date(ms).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });

/** Tokens this office spent, per CLI: the manager's and every worker's. */
function tokensByCli(office: Snapshot): Map<string, number> {
  const by = new Map<string, number>([[office.managerCli, office.managerTokens]]);
  for (const w of office.workers) by.set(w.cli, (by.get(w.cli) ?? 0) + w.tokens);
  return by;
}

/**
 * One provider's line: its 5-hour and weekly windows when its CLI reports them (Claude does),
 * otherwise whether it can take work (Gemini only says so when its quota runs out).
 */
function ProviderUsage({ cli, usage }: { cli: string; usage: AccountUsage | undefined }) {
  const out = usage?.limitedUntil !== undefined && usage.limitedUntil > Date.now();
  const windows = usage?.fiveHour !== undefined || usage?.weekly !== undefined;
  return (
    <div className={`hud-provider${out ? ' out' : ''}`}>
      <div className="hud-provider-head">
        <span>{providerName(cli)}</span>
        {out ? (
          <span className="hud-state out">Out · back {clock(usage.limitedUntil!)}</span>
        ) : windows ? null : (
          <span className="hud-state" title={usage ? undefined : 'Reported once its agents have worked'}>
            {usage ? 'OK' : 'No data yet'}
          </span>
        )}
      </div>
      {windows && !out && (
        <>
          <Bar label="5H" value={usage?.fiveHour?.utilization} />
          <Bar label="7D" value={usage?.weekly?.utilization} />
        </>
      )}
    </div>
  );
}

/** Top-left: the project, tokens spent and each provider's usage. */
export function Hud({ office, usage }: { office: Snapshot; usage: Record<string, AccountUsage> }) {
  const byCli = tokensByCli(office);
  const tokens = [...byCli.values()].reduce((a, b) => a + b, 0);
  // Providers this office uses, the manager's first, then any other one heard from.
  const providers = [
    ...new Set([office.managerCli, ...office.workers.map((w) => w.cli), ...Object.keys(usage)]),
  ];
  const split = [...byCli].filter(([, n]) => n > 0);
  const [open, setOpen] = useState(() => localStorage.getItem(HUD_OPEN_KEY) === '1');
  const toggle = () =>
    setOpen((o) => {
      localStorage.setItem(HUD_OPEN_KEY, o ? '0' : '1');
      return !o;
    });
  const r = office.run;
  const lastReport =
    r && r.reportClosed && !['running', 'paused', 'finishing', 'interrupted'].includes(r.status) ? (
      <button className="link-button hud-report" onClick={() => window.floorlead.reopenRunReport(office.id)}>
        Last run report
      </button>
    ) : null;
  return (
    <div className={`hud pixel-panel${open ? '' : ' compact'}`} aria-label="Project and usage">
      <div className="hud-title">
        <span className="hud-name">{office.workspace?.name ?? office.id}</span>
        <span className="hud-tag">{office.workspace?.isGitRepo ? 'git' : 'no git'}</span>
        <button
          className={`hud-toggle${open ? ' open' : ''}`}
          aria-expanded={open}
          title={open ? 'Show less' : 'Show the usage of each account'}
          aria-label={open ? 'Show less' : 'Show more'}
          onClick={toggle}
        >
          <img src={chevronUrl} width={12} height={8} alt="" />
        </button>
      </div>
      {!open && (
        <div className="hud-tokens">
          <PixelIcon name="coin" height={18} />
          <strong>{formatTokens(tokens)}</strong>
          <span className="hud-mini">
            {providers.map((cli) => (
              <MiniUsage key={cli} cli={cli} usage={usage[cli]} />
            ))}
          </span>
        </div>
      )}
      {!open && lastReport}
      {open && (
        <>
          <div className="hud-tokens">
            <PixelIcon name="coin" height={18} />
            <strong>{formatTokens(tokens)}</strong> tokens
            <span className="muted"> · {office.workers.length} on the team</span>
          </div>
          {split.length > 1 && (
            <div className="hud-split">
              {split.map(([cli, n]) => (
                <span key={cli}>
                  {providerName(cli)} {formatTokens(n)}
                </span>
              ))}
            </div>
          )}
          {providers.map((cli) => (
            <ProviderUsage key={cli} cli={cli} usage={usage[cli]} />
          ))}
          {lastReport}
        </>
      )}
    </div>
  );
}

const HUD_OPEN_KEY = 'floorlead.hud.open';

/** One account at a glance: its name and its fullest window, or that it is out. */
function MiniUsage({ cli, usage }: { cli: string; usage: AccountUsage | undefined }) {
  const out = usage?.limitedUntil !== undefined && usage.limitedUntil > Date.now();
  const worst = Math.max(usage?.fiveHour?.utilization ?? 0, usage?.weekly?.utilization ?? 0);
  const known = usage?.fiveHour !== undefined || usage?.weekly !== undefined;
  const level = out ? 'out' : worst >= 0.9 ? 'high' : worst >= 0.6 ? 'mid' : 'ok';
  return (
    <span
      className={`hud-mini-item ${level}`}
      title={out ? `Out until ${clock(usage!.limitedUntil!)}` : undefined}
    >
      {providerName(cli)} {out ? 'out' : known ? `${Math.round(worst * 100)}%` : '–'}
    </span>
  );
}

export interface ToolbarItem {
  id: string;
  icon: IconName;
  label: string;
  active?: boolean;
  badge?: number;
  onClick: () => void;
}

/** Bottom: one button per panel, and opening another project on the right. */
export function Toolbar({ items, onNewProject }: { items: ToolbarItem[]; onNewProject: () => void }) {
  return (
    <nav className="toolbar" aria-label="Panels">
      <div className="toolbar-group pixel-panel">
        {items.map((it) => (
          <button
            key={it.id}
            className={`tool${it.active ? ' active' : ''}`}
            aria-pressed={it.active ?? false}
            onClick={it.onClick}
          >
            <PixelIcon name={it.icon} />
            <span className="tool-label">{it.label}</span>
            {it.badge ? <span className="tool-badge">{it.badge}</span> : null}
          </button>
        ))}
      </div>
      <button className="new-project pixel-button" onClick={onNewProject}>
        <PixelIcon name="plus" /> New project
      </button>
    </nav>
  );
}
