// The running office: one workspace, its Office Manager, the manager's workers, the user's open
// approvals and what happened so far.
import { createHash } from 'node:crypto';
import { existsSync, writeFileSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { getAdapter, type AgentAdapter } from '@floorlead/adapters';
import {
  checkPlan,
  type BriefKind,
  looksLikeMap,
  managerPrompt,
  mapperTask,
  scheduledKickoff,
  type ScheduledRun,
  PRODUCT_ID,
  type AgentEvent,
  type ManagerPromptInput,
  type Settings,
} from '@floorlead/core';
import { resolveCommand } from '@floorlead/platform';
import { ProjectNotes } from './projectNotes.ts';
import { ProjectBrief } from './brief.ts';
import { ProjectMapStore } from './projectMap.ts';
import { skillsForAgent } from './userSkills.ts';
import { HOOK_ENV } from '@floorlead/transport';
import type {
  ActivityItem,
  BoardTask,
  ManagerState,
  ProjectMapSummary,
  Snapshot,
  TaskBoard,
  TaskStatus,
  WorkspaceInfo,
} from '../shared/api.ts';
import { AgentProcess } from './agentProcess.ts';
import { Approvals } from './approvals.ts';
import { Committer } from './commits.ts';
import { Git, GitError } from './git.ts';
import { agentBaseEnv, pathOf } from './environment.ts';
import { readGuard } from './fileInfo.ts';
import { TERMINAL_LIMIT_TEXT, TranscriptMeter } from './transcriptMeter.ts';
import { writeLaunchFiles } from './launchFiles.ts';
import type { HookRouter, RoutedEvent } from './hookRouter.ts';
import { ManagerTools, type RunTools } from './managerTools.ts';
import { RunController, RunError } from './run.ts';
import { Team, TeamError, type Launcher } from './team.ts';
import type { UsageMonitor } from './usage.ts';

export const MANAGER_ID = 'manager';

/** What a fresh .gitignore leaves out: dependencies, build output, secrets, logs, OS noise. */
const DEFAULT_GITIGNORE = [
  'node_modules/',
  'dist/',
  'build/',
  'out/',
  '.next/',
  'coverage/',
  '__pycache__/',
  '.venv/',
  'venv/',
  'target/',
  'bin/',
  'obj/',
  '.env',
  '.env.*',
  '*.log',
  '.DS_Store',
  'Thumbs.db',
];

const ESC = String.fromCharCode(27);
const BEL = String.fromCharCode(7);
/** Terminal control sequences, dropped before looking for words in the manager's output. */
const ANSI_CSI = new RegExp(`${ESC}\\[[0-9;?]*[ -/]*[@-~]`, 'g');
const ANSI_OSC = new RegExp(`${ESC}\\][^${BEL}]*${BEL}`, 'g');
const MAX_ACTIVITY = 300;

export interface OfficeDeps {
  /**
   * Unique among open offices. The office's agents go by `<id>/<agent>` on the shared hook
   * channel, so several offices can run at once. Without it they go by their bare ids.
   */
  id?: string;
  router: HookRouter;
  endpoint: string;
  token: string;
  /** Command line that runs the hook shim (see hookLauncher). */
  hookCommand: string;
  /** How the manager's CLI starts the MCP bridge: an absolute runtime and its arguments. */
  mcpBridge: { command: string; args: string[] };
  agentsDir: string;
  settings: () => Settings;
  /** The manager's standing instructions; defaults to the core manager prompt. */
  managerPrompt?: (input: ManagerPromptInput) => string;
  /** Finds worker CLIs; defaults to PATH lookup. */
  workerLauncher?: (adapter: AgentAdapter, env: Record<string, string>) => Launcher | null;
  isPackaged: boolean;
  /** The account's usage, shared by every office. */
  usage?: UsageMonitor;
  /** Where project maps are kept (`<userData>/projects`). Without it, no maps. */
  mapsDir?: string;
  /** Where autonomous runs keep their state, one folder per workspace. Without it, no runs. */
  runsDir?: string;
  /** The user's own skills for every project (`<userData>/skills`). */
  userSkillsDir?: string;
  keepAwake?: (on: boolean) => void;
  notify?: (title: string, body: string) => void;
  onChange: () => void;
  onManagerData: (data: string) => void;
}

/** A stable folder name for a workspace path (office ids change between app starts). */
export function workspaceKey(path: string): string {
  return createHash('sha256').update(resolve(path).toLowerCase()).digest('hex').slice(0, 16);
}

export function workspaceInfo(path: string): WorkspaceInfo {
  return { path, name: basename(path), isGitRepo: existsSync(join(path, '.git')) };
}

const summarize = (input: unknown): string | undefined => {
  if (!input || typeof input !== 'object') return undefined;
  const rec = input as Record<string, unknown>;
  const v = rec['command'] ?? rec['file_path'] ?? rec['path'] ?? rec['pattern'] ?? rec['url'];
  return typeof v === 'string' ? v.slice(0, 300) : undefined;
};

const MCP_PREFIX = `mcp__${PRODUCT_ID}__`;

export class Office {
  private workspace: WorkspaceInfo | null = null;
  private manager: AgentProcess | null = null;
  private managerState: ManagerState = { status: 'stopped' };
  private activity: ActivityItem[] = [];
  private nextId = 1;
  private size = { cols: 100, rows: 30 };
  private readonly approvals: Approvals;
  private readonly tools: ManagerTools;
  /** Per worker: reads and searches in a row without an edit or a command (§15 stall watch). */
  private readonly readsInRow = new Map<string, number>();
  /** The manager's token use, from its transcript. */
  private readonly managerMeter = new TranscriptMeter();
  /** The end of the manager's terminal output, as text, to notice a usage-limit message. */
  private terminalTail = '';
  private limitSeenAt = 0;
  private run: RunController | null = null;
  readonly team: Team;
  /** What the manager and the user learned about the project (.floorlead/memory.md). */
  readonly notes = new ProjectNotes(() => this.workspace?.path ?? null);
  /** What the user attached for the work (.floorlead/brief/). */
  readonly brief = new ProjectBrief(() => this.workspace?.path ?? null);
  /** What a mapper learned about the project, kept by the app (docs/DESIGN.md §18). */
  readonly map: ProjectMapStore | null;
  /** The worker making the map now, and whether to dismiss it when it is done. */
  private mapper: { id: string; dismiss: boolean } | null = null;

  constructor(private readonly deps: OfficeDeps) {
    this.approvals = new Approvals(() => deps.onChange());
    this.map = deps.mapsDir
      ? new ProjectMapStore({
          dir: deps.mapsDir,
          root: () => this.workspace?.path ?? null,
          git: () => this.gitDeps(),
        })
      : null;
    this.team = new Team({
      ...(deps.usage ? { usage: deps.usage } : {}),
      ...(deps.userSkillsDir ? { userSkillsDir: deps.userSkillsDir } : {}),
      canAssign: () => this.run?.assignBlock() ?? null,
      onFilesChanged: (paths) => this.run?.onFilesChanged(paths),
      onTaskStart: (w) => this.boardUpdate(w.taskId, 'doing', w.id),
      onTaskEnd: (w, r) => {
        this.boardUpdate(w.taskId, r.stopped ? 'todo' : r.ok ? 'done' : 'stuck', w.id);
        if (this.mapper?.id === w.id) void this.mapperDone(w.id, r.ok, r.text);
        const t = r.tokens;
        this.run?.onTaskEnd(r.ok, t ? t.input + t.output + t.cacheRead + t.cacheWrite : 0, r.stopped);
      },
      router: deps.router,
      approvals: this.approvals,
      endpoint: deps.endpoint,
      token: deps.token,
      hookCommand: deps.hookCommand,
      agentsDir: deps.agentsDir,
      settings: deps.settings,
      workspace: () => this.workspace,
      notes: () => this.notes.list(),
      brief: () => this.brief.list(),
      map: () => this.map?.current() ?? null,
      baseEnv: () => agentBaseEnv(deps.isPackaged),
      ...(deps.workerLauncher ? { launcher: deps.workerLauncher } : {}),
      agentKey: (id) => this.agentKey(id),
      log: (agentId, kind, text, detail) => this.log(agentId, kind, text, detail),
      onChange: () => deps.onChange(),
    });
    const committer = new Committer({
      workspacePath: () => this.workspace?.path ?? null,
      // A run commits each verified task on its own branch (decided in docs/DESIGN.md §16).
      policy: () => (this.run?.active ? { ...deps.settings().git, commit: 'auto' } : deps.settings().git),
      approvals: this.approvals,
      requester: MANAGER_ID,
      git: () => this.gitDeps(),
      auditLog: join(deps.agentsDir, 'audit.log'),
      log: (text, detail) => this.log(MANAGER_ID, 'commit', text, detail),
      requiredBranch: () => this.run?.branch() ?? null,
      onCommit: (c) => this.run?.onCommit(c),
    });
    const runTools: RunTools | undefined = deps.runsDir
      ? {
          active: () => this.run?.active ?? false,
          propose: (goal, plan) => {
            if (!this.run) throw new RunError('Runs are not available here.');
            this.run.propose(goal, plan);
            // A scheduled run's plan starts by itself: nobody is there to press Start.
            const auto = this.autoAccept;
            if (auto && Date.now() < auto.until) {
              this.autoAccept = null;
              // As if the user pressed Start once the manager ended its turn (it was told to).
              const start = () =>
                this.acceptProposal(auto.minutes).catch((e: unknown) =>
                  this.log(MANAGER_ID, 'run', 'The scheduled run did not start', String(e)),
                );
              const giveUp = Date.now() + 3 * 60_000;
              const whenIdle = () => {
                const idle =
                  this.managerState.status === 'running' && this.managerState.activity === 'waiting';
                if (idle || Date.now() > giveUp || !this.manager) void start();
                else setTimeout(whenIdle, 2000);
              };
              whenIdle();
            }
          },
          noteForUser: (what, why) => this.run?.noteForUser(MANAGER_ID, what, why),
          finish: (summary) => this.run?.finish(summary),
        }
      : undefined;
    this.tools = new ManagerTools(
      this.team,
      this.agentKey(MANAGER_ID),
      committer,
      () => deps.settings().git,
      runTools,
      async () => {
        const env = await agentBaseEnv(deps.isPackaged);
        return resolveCommand('gh', { path: pathOf(env), ...pathExtOf(env) });
      },
      {
        add: (note) => {
          const stored = this.notes.add(note);
          this.log(MANAGER_ID, 'note', 'Noted for the project', stored);
          deps.onChange();
          return stored;
        },
      },
      () =>
        this.brief
          .list()
          .filter((b) => b.active)
          .map((b) => ({ id: b.id, kind: b.kind })),
      this.map ? { start: () => this.mapProject(false) } : undefined,
    );
  }

  // ---- the project map (docs/DESIGN.md §18) ---------------------------------------------

  /**
   * A mapper reads the project and its final message becomes the map (or updates it). The manager
   * starts one with map_project; the user with a button (then the mapper leaves when it is done).
   */
  async mapProject(byUser: boolean): Promise<string> {
    if (!this.map) throw new TeamError('Project maps are not available here.');
    if (this.mapper && this.team.list().some((w) => w.id === this.mapper?.id && w.status === 'working')) {
      throw new TeamError(`${this.mapper.id} is already mapping the project. Wait for it.`);
    }
    const previous = await this.map.refresh();
    const { worker } = await this.team.hire('mapper');
    this.mapper = { id: worker.id, dismiss: byUser };
    await this.team.assign(worker.id, mapperTask(previous), true);
    this.log(worker.id, 'task', previous ? 'Updating the project map' : 'Mapping the project');
    return worker.id;
  }

  private async mapperDone(id: string, ok: boolean, text: string): Promise<void> {
    const dismiss = this.mapper?.dismiss ?? false;
    this.mapper = null;
    if (ok && looksLikeMap(text)) {
      try {
        const info = await this.map?.save(text);
        this.log(id, 'note', 'Saved the project map', `${info?.text.split('\n').length ?? 0} lines`);
      } catch (e) {
        this.log(id, 'note', 'Could not save the project map', e instanceof Error ? e.message : String(e));
      }
    } else {
      this.log(id, 'note', 'No project map this time', 'Its last message was not a map.');
    }
    if (dismiss) {
      try {
        this.team.dismiss(id);
      } catch {
        // Already gone.
      }
    }
    this.deps.onChange();
  }

  private mapSummary(): ProjectMapSummary {
    const m = this.map?.current() ?? null;
    const mapping = this.mapper !== null;
    if (!m) return { exists: false, mapping, changed: 0, lines: 0 };
    return {
      exists: true,
      mapping,
      at: m.at,
      commit: m.commit,
      changed: m.changed.length,
      lines: m.text.split('\n').length,
    };
  }

  /** The map's text for the user to read. */
  async mapText(): Promise<string | null> {
    return (await this.map?.refresh())?.text ?? null;
  }

  /** The user corrects the map. */
  async editMap(text: string): Promise<void> {
    if (!this.map) throw new TeamError('Project maps are not available here.');
    await this.map.edit(text);
    this.log(MANAGER_ID, 'note', 'You edited the project map');
    this.deps.onChange();
  }

  // ---- reviewing changes (docs/DESIGN.md §12) --------------------------------------------

  private async repo(): Promise<Git> {
    const ws = this.workspace?.path;
    if (!ws) throw new GitError('No workspace is open.');
    const deps = await this.gitDeps();
    const top = (await new Git({ ...deps, cwd: ws }).run(['rev-parse', '--show-toplevel'])).trim();
    return new Git({ ...deps, cwd: top });
  }

  /** The changed files in the working tree, for the review panel. */
  async changes(): Promise<Array<{ path: string; status: string }>> {
    try {
      return await (await this.repo()).changes();
    } catch {
      return [];
    }
  }

  async diff(path: string): Promise<string> {
    const git = await this.repo();
    if (!(await git.changes()).some((c) => c.path === path)) throw new GitError(`${path} has no changes.`);
    return git.diffFile(path);
  }

  /**
   * The user puts the workspace under git (a button, never an agent): `git init`, a .gitignore
   * for the usual build and dependency folders when there is none, and a first commit as the user.
   * Runs then get their own branch and commits, and the review panel works.
   */
  async initGit(): Promise<void> {
    const ws = this.workspace;
    if (!ws) throw new GitError('No workspace is open.');
    const git = new Git({ ...(await this.gitDeps()), cwd: ws.path });
    if (await git.isRepo()) throw new GitError('This folder is already a git repository.');
    const name = (await git.run(['config', '--get', 'user.name'], undefined, [0, 1])).trim();
    const email = (await git.run(['config', '--get', 'user.email'], undefined, [0, 1])).trim();
    if (!name || !email) {
      throw new GitError(
        'git does not know who you are yet. Run: git config --global user.name "Your Name" and ' +
          'git config --global user.email "you@example.com", then try again.',
      );
    }
    await git.run(['init', '-q']);
    const ignore = join(ws.path, '.gitignore');
    if (!existsSync(ignore)) writeFileSync(ignore, `${DEFAULT_GITIGNORE.join('\n')}\n`, 'utf8');
    await git.run(['add', '-A']);
    await git.run(['commit', '-q', '--allow-empty', '-m', 'chore: start tracking with git']);
    this.workspace = workspaceInfo(ws.path);
    this.log(MANAGER_ID, 'commit', 'You put this folder under git', 'chore: start tracking with git');
  }

  /** The user throws away the changes to one file. */
  async revert(path: string): Promise<void> {
    const git = await this.repo();
    if (!(await git.changes()).some((c) => c.path === path)) throw new GitError(`${path} has no changes.`);
    await git.revertFile(path);
    this.log(MANAGER_ID, 'commit', `You reverted ${path}`);
  }

  /** Where the user's own skills are: every project's, then this one's (which wins). */
  private skillDirs(): string[] {
    const ws = this.workspace?.path;
    return [
      ...(this.deps.userSkillsDir ? [this.deps.userSkillsDir] : []),
      ...(ws ? [join(ws, '.floorlead', 'skills')] : []),
    ];
  }

  private async gitDeps(): Promise<{ executable: string; env: Record<string, string> }> {
    const env = await agentBaseEnv(this.deps.isPackaged);
    return { executable: resolveCommand('git', { path: pathOf(env), ...pathExtOf(env) }) ?? 'git', env };
  }

  // ---- autonomous runs -------------------------------------------------------------------

  async resumeRun(): Promise<void> {
    if (!this.run) throw new RunError('Runs are not available here.');
    await this.run.resume();
  }

  /** While set: the next proposed plan starts as a run by itself (a scheduled run). */
  private autoAccept: { minutes: number; until: number } | null = null;

  /**
   * A schedule fired: the manager plans its goal, and the plan starts as a run by itself. Skipped
   * when a run is already going.
   */
  async startScheduled(s: ScheduledRun): Promise<void> {
    if (!this.run || !this.workspace) return;
    if (this.run.active) {
      this.log(MANAGER_ID, 'run', 'Skipped a scheduled run: another run is going', s.goal);
      return;
    }
    this.autoAccept = { minutes: Math.round(s.hours * 60), until: Date.now() + 60 * 60_000 };
    this.log(MANAGER_ID, 'run', `Scheduled run (${s.time}): planning`, s.goal);
    this.deps.notify?.('A scheduled run is starting', s.goal);
    const fresh = !this.manager;
    if (fresh) await this.startManager();
    // A manager that just started needs a moment before its terminal takes input.
    setTimeout(() => this.tellManager(scheduledKickoff(s)), fresh ? 8000 : 0);
  }

  /** The user starts the manager's proposed plan as a run. */
  async acceptProposal(minutes: number): Promise<void> {
    if (!this.run) throw new RunError('Runs are not available here.');
    await this.run.acceptProposal(minutes);
  }

  declineProposal(note: string): void {
    this.run?.declineProposal(note);
  }

  stopRun(): void {
    this.run?.stop();
  }

  reopenRunReport(): void {
    this.run?.reopenReport();
  }

  closeRunReport(): void {
    this.run?.closeReport();
  }

  /** The manager's turn ended: during a run, its next instruction. */
  continueTurn(agentId: string): string | null {
    return agentId === MANAGER_ID ? (this.run?.continuation() ?? null) : null;
  }

  private createRun(ws: WorkspaceInfo): RunController | null {
    const d = this.deps;
    if (!d.runsDir || !d.usage) return null;
    return new RunController({
      dir: join(d.runsDir, workspaceKey(ws.path)),
      workspacePath: () => this.workspace?.path ?? null,
      settings: () => d.settings().runs,
      git: () => this.gitDeps(),
      usage: d.usage,
      managerCli: () => d.settings().manager.cli,
      tellManager: (text) => this.tellManager(text),
      isManagerRunning: () => this.manager !== null,
      isManagerIdle: () => this.managerState.status === 'running' && this.managerState.activity === 'waiting',
      startManager: () => this.startManager(),
      setAutoAnswer: (auto) => this.approvals.setAutoAnswer(auto),
      keepAwake: (on) => d.keepAwake?.(on),
      notify: (title, body) => d.notify?.(title, body),
      log: (text, detail) => this.log(MANAGER_ID, 'run', text, detail),
      onChange: () => d.onChange(),
    });
  }

  /**
   * The manager runs in a terminal, so the usage limit shows up as text there. Seen once, its
   * provider counts as out until the reset, like when a worker on it hits the limit.
   */
  private watchTerminal(data: string): void {
    const text = data.replace(ANSI_CSI, ' ').replace(ANSI_OSC, '');
    this.terminalTail = (this.terminalTail + text).slice(-4000);
    if (!TERMINAL_LIMIT_TEXT.test(this.terminalTail)) return;
    this.terminalTail = '';
    const now = Date.now();
    if (now - this.limitSeenAt < 10 * 60_000) return;
    this.limitSeenAt = now;
    const cli = this.deps.settings().manager.cli;
    this.deps.usage?.limitReached(cli);
    this.log(MANAGER_ID, 'limit', `The ${cli} usage limit is reached`);
  }

  /** A worker that only reads, on and on, is probably stuck; the manager hears about it. */
  private watchForStall(agentId: string, toolClass: string): void {
    if (toolClass === 'write' || toolClass === 'shell') {
      this.readsInRow.set(agentId, 0);
      return;
    }
    if (toolClass !== 'read') return;
    const n = (this.readsInRow.get(agentId) ?? 0) + 1;
    this.readsInRow.set(agentId, n);
    if (n === this.deps.settings().tokens.stallReads) {
      const text = `It made ${n} reads and searches in a row without changing or running anything; it may be stuck.`;
      this.log(agentId, 'notification', 'Looks stuck: reading without acting', text);
      this.team.note(agentId, text);
    }
  }

  /** Types a message into the manager's terminal and submits it. */
  private tellManager(text: string): void {
    if (!this.manager || !text) return;
    this.manager.write(text);
    // A separate Enter, after the TUI took the text in (pasting and submitting at once can be
    // read as a multi-line paste).
    setTimeout(() => this.manager?.write('\r'), 400);
    this.setManagerState({ status: 'running', activity: 'working' });
  }

  /** The id an agent of this office goes by on the hook channel. */
  agentKey(agentId: string): string {
    return this.deps.id === undefined ? agentId : `${this.deps.id}/${agentId}`;
  }

  get id(): string {
    return this.deps.id ?? '';
  }

  get workspacePath(): string | null {
    return this.workspace?.path ?? null;
  }

  /** How far each plan task is, for the plan it was tracked against. */
  private board = { plan: '', status: new Map<string, { status: TaskStatus; worker: string }>() };

  /** The plan on the board: the run's, or the one proposed. */
  private boardSource(): { goal: string; plan: string } | null {
    const run = this.run?.info();
    if (run && run.status !== 'done' && run.status !== 'stopped' && run.status !== 'tripped') return run;
    return this.run?.proposed() ?? run ?? null;
  }

  private boardUpdate(taskId: string | undefined, status: TaskStatus, worker: string): void {
    const src = this.boardSource();
    if (!taskId || !src) return;
    if (src.plan !== this.board.plan) this.board = { plan: src.plan, status: new Map() };
    this.board.status.set(taskId, { status, worker });
  }

  private taskBoard(): TaskBoard | null {
    const src = this.boardSource();
    if (!src) return null;
    if (src.plan !== this.board.plan) this.board = { plan: src.plan, status: new Map() };
    const tasks = checkPlan(src.plan).tasks.map((t): BoardTask => {
      const s = this.board.status.get(t.id);
      return {
        id: t.id,
        role: t.role,
        title: t.title,
        wave: t.wave,
        status: s?.status ?? 'todo',
        ...(t.brief.length ? { brief: t.brief } : {}),
        ...(s ? { worker: s.worker } : {}),
      };
    });
    return tasks.length ? { goal: src.goal, tasks } : null;
  }

  /** The user adds a note to the project's notes. */
  addNote(note: string): void {
    if (!note.trim()) return;
    this.notes.add(note);
    this.deps.onChange();
  }

  /** The user attaches files or folders; resolves to an error message, or null. */
  addBrief(paths: readonly string[], kind?: BriefKind): string | null {
    try {
      const added = this.brief.add(paths, kind);
      for (const i of added) this.log(MANAGER_ID, 'note', `Attached to the brief: ${i.name}`, i.kind);
      return null;
    } catch (e) {
      return e instanceof Error ? e.message : String(e);
    } finally {
      this.deps.onChange();
    }
  }

  /** The user changes an item's note, switches it on or off, or moves it to another kind. */
  updateBrief(id: string, change: { note?: string; active?: boolean; kind?: BriefKind }): string | null {
    try {
      this.brief.update(id, change);
      return null;
    } catch (e) {
      return e instanceof Error ? e.message : String(e);
    } finally {
      this.deps.onChange();
    }
  }

  removeBrief(id: string): void {
    this.brief.remove(id);
    this.deps.onChange();
  }

  /** The user removes a note. */
  removeNote(index: number): void {
    this.notes.remove(index);
    this.deps.onChange();
  }

  snapshot(): Snapshot {
    return {
      id: this.id,
      workspace: this.workspace,
      manager: this.managerState,
      managerCli: this.deps.settings().manager.cli,
      workers: this.team.list(),
      approvals: this.approvals.list(),
      activity: this.activity,
      run: this.run?.info() ?? null,
      proposal: this.run?.proposed() ?? null,
      managerTokens: this.managerMeter.tokens,
      notes: this.notes.list(),
      brief: this.brief.list(),
      board: this.taskBoard(),
      ...(this.map ? { projectMap: this.mapSummary() } : {}),
    };
  }

  get managerOutput(): string {
    return this.manager?.output ?? '';
  }

  setWorkspace(info: WorkspaceInfo | null): void {
    if (this.workspace?.path === info?.path) return;
    this.stopManager();
    this.team.stopAll();
    this.approvals.cancelAll();
    this.run?.dispose();
    this.workspace = info;
    this.mapper = null;
    if (info) void this.map?.refresh().then(() => this.deps.onChange());
    this.run = info ? this.createRun(info) : null;
    this.activity = [];
    this.managerState = { status: 'stopped' };
    this.deps.onChange();
  }

  async startManager(): Promise<void> {
    const ws = this.workspace;
    if (!ws || this.manager) return;
    const settings = this.deps.settings();
    const adapter = getAdapter(settings.manager.cli);
    if (!adapter) return this.fail(`No adapter for "${settings.manager.cli}".`);

    this.setManagerState({ status: 'starting' });
    try {
      // What changed since the map was made, as of now.
      await this.map?.refresh().catch(() => null);
      const baseEnv = await agentBaseEnv(this.deps.isPackaged);
      const executable = resolveCommand(adapter.command, { path: pathOf(baseEnv), ...pathExtOf(baseEnv) });
      if (!executable)
        return this.fail(`${adapter.displayName} (\`${adapter.command}\`) was not found on PATH.`);

      const channel = {
        [HOOK_ENV.endpoint]: this.deps.endpoint,
        [HOOK_ENV.token]: this.deps.token,
        [HOOK_ENV.agentId]: this.agentKey(MANAGER_ID),
      };
      const plan = adapter.launchPlan({
        configDir: join(this.deps.agentsDir, MANAGER_ID),
        hookCommand: this.deps.hookCommand,
        systemPrompt: (this.deps.managerPrompt ?? managerPrompt)({
          workspaceName: ws.name,
          git: settings.git,
          canHire: true,
          notes: this.notes.list(),
          brief: this.brief.list(),
          ...(this.map ? { map: this.map.current() } : {}),
        }),
        env: channel,
        mcpServer: {
          name: PRODUCT_ID,
          command: this.deps.mcpBridge.command,
          args: this.deps.mcpBridge.args,
          env: { ELECTRON_RUN_AS_NODE: '1', ...channel },
        },
        model: settings.manager.model,
        skills: skillsForAgent({ kind: 'manager' }, this.skillDirs()),
      });
      writeLaunchFiles(plan);

      this.deps.router.register(this.agentKey(MANAGER_ID), {
        actor: { kind: 'manager', reads: readGuard(ws.path, () => this.deps.settings().tokens) },
        adapter,
        // The user answers the CLI's own prompts in the terminal, except during a run: then
        // nobody is there, and what the policy allows goes ahead.
        autoAllow: () => this.run?.active ?? false,
        tools: this.tools,
      });
      this.manager = new AgentProcess(
        { executable, args: plan.args, cwd: ws.path, env: { ...baseEnv, ...plan.env }, ...this.size },
        (data) => {
          this.deps.onManagerData(data);
          this.watchTerminal(data);
        },
        (exitCode) => this.onManagerExit(exitCode),
      );
      this.setManagerState({ status: 'running', activity: 'waiting' });
    } catch (e) {
      this.deps.router.unregister(this.agentKey(MANAGER_ID));
      this.manager = null;
      this.fail(e instanceof Error ? e.message : String(e));
    }
  }

  /** Stops the manager. Its workers stop with it, so nothing runs unsupervised. */
  stopManager(): void {
    this.manager?.kill();
  }

  /** Stops everything; for quitting the app. */
  shutdown(): void {
    // A run that is going stays "interrupted" on disk and can be resumed next time.
    this.run?.dispose();
    this.stopManager();
    this.team.stopAll();
    this.approvals.cancelAll();
  }

  managerInput(data: string): void {
    this.manager?.write(data);
  }

  resize(cols: number, rows: number): void {
    this.size = { cols, rows };
    this.manager?.resize(cols, rows);
  }

  get isManagerRunning(): boolean {
    return this.manager !== null;
  }

  answerApproval(id: string, approved: boolean): void {
    this.approvals.answer(id, approved);
  }

  /** A tool request the policy wants the user to decide. */
  askUser(agentId: string, event: AgentEvent, reason: string): Promise<boolean> {
    const detail = event.type === 'tool_request' ? summarize(event.input) : undefined;
    const tool = event.type === 'tool_request' ? event.tool : 'action';
    this.log(agentId, 'approval', `Asks to use ${tool}: ${reason}`, detail);
    return this.approvals.request(
      agentId,
      `${agentId} wants to run ${tool}`,
      detail ? `${detail}\n${reason}` : reason,
    );
  }

  /** Hook events from any agent of this office, with the agent's id inside the office. */
  onAgentEvent({ agentId, event, decision, asked, continued }: RoutedEvent): void {
    if (agentId === MANAGER_ID && this.managerState.status === 'running') {
      if (event.type === 'prompt_submitted' || event.type === 'tool_request') {
        this.setManagerState({ status: 'running', activity: 'working' }, false);
      } else if ((event.type === 'turn_end' && !continued) || event.type === 'notification') {
        this.setManagerState({ status: 'running', activity: 'waiting' }, false);
      }
    }
    if (agentId === MANAGER_ID && event.type === 'turn_end' && event.transcriptPath) {
      this.managerMeter.update(event.transcriptPath);
    }
    if (event.type === 'tool_request') {
      this.run?.noteActivity();
      if (agentId !== MANAGER_ID) this.watchForStall(agentId, event.toolClass);
    }

    switch (event.type) {
      case 'tool_request': {
        const detail = summarize(event.input);
        const tool = event.tool.startsWith(MCP_PREFIX) ? event.tool.slice(MCP_PREFIX.length) : event.tool;
        if (decision?.action === 'deny') {
          this.log(agentId, 'denied', `${tool}: ${decision.reason}`, detail);
        } else this.log(agentId, 'tool', asked ? `${tool} (approved by you)` : tool, detail);
        break;
      }
      case 'prompt_submitted':
        // Worker tasks are logged when they are assigned.
        if (agentId === MANAGER_ID) this.log(agentId, 'prompt', 'New request', event.prompt?.slice(0, 300));
        break;
      case 'turn_end':
        if (agentId === MANAGER_ID) this.log(agentId, 'turn_end', 'Finished its turn');
        break;
      case 'notification':
        this.log(agentId, 'notification', event.message);
        break;
      case 'session_start':
        if (agentId === MANAGER_ID) this.log(agentId, 'session', 'Session started');
        break;
      default:
        this.deps.onChange();
    }
  }

  private log(agentId: string, kind: ActivityItem['kind'], text: string, detail?: string): void {
    const item: ActivityItem = { id: this.nextId++, at: Date.now(), agentId, kind, text };
    if (detail !== undefined) item.detail = detail;
    this.activity = [...this.activity, item].slice(-MAX_ACTIVITY);
    this.deps.onChange();
  }

  private onManagerExit(exitCode: number | null): void {
    this.deps.router.unregister(this.agentKey(MANAGER_ID));
    this.manager = null;
    this.approvals.cancelFor(MANAGER_ID);
    this.team.stopAll();
    this.setManagerState({ status: 'exited', exitCode });
  }

  private fail(message: string): void {
    this.setManagerState({ status: 'error', message });
  }

  private setManagerState(s: ManagerState, notify = true): void {
    this.managerState = s;
    if (notify) this.deps.onChange();
  }
}

function pathExtOf(env: Record<string, string>): { pathExt?: string } {
  const key = Object.keys(env).find((k) => k.toUpperCase() === 'PATHEXT');
  const v = key ? env[key] : undefined;
  return v ? { pathExt: v } : {};
}
