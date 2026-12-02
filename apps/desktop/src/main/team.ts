// The manager's workers: hiring them on the right CLI, running their tasks headless and
// collecting their reports (docs/DESIGN.md §5).
import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import { getAdapter, type AgentAdapter } from '@floorlead/adapters';
import {
  chooseWorkerCli,
  CircuitBreaker,
  isInBrief,
  roleDescription,
  workerPrompt,
  type BriefItem,
  type ProjectMapInfo,
  type Settings,
} from '@floorlead/core';
import { currentOs, resolveCommand } from '@floorlead/platform';
import { skillsForAgent } from './userSkills.ts';
import { HOOK_ENV } from '@floorlead/transport';
import type { ActivityItem, WorkerInfo, WorkspaceInfo } from '../shared/api.ts';
import type { Approvals } from './approvals.ts';
import { pathOf } from './environment.ts';
import { userCliSettings } from './cliSettings.ts';
import { readGuard } from './fileInfo.ts';

/** Guide files a project may keep in its root (docs/DESIGN.md §6). */
const PROJECT_GUIDES = ['AGENTS.md', 'DESIGN.md'];

const withBaseSettings = (s: Record<string, unknown> | undefined) => (s ? { baseSettings: s } : {});
import { writeLaunchFiles } from './launchFiles.ts';
import type { HookRouter } from './hookRouter.ts';
import type { UsageMonitor } from './usage.ts';
import { runWorkerTask, type WorkerRunHandle, type WorkerRunResult } from './workerRun.ts';

/** Problems the manager should hear about in plain words. */
export class TeamError extends Error {}

/** How to start an adapter's CLI: the resolved executable and arguments that come first. */
export interface Launcher {
  executable: string;
  prefixArgs: string[];
}

export interface TeamDeps {
  router: HookRouter;
  approvals: Approvals;
  endpoint: string;
  token: string;
  hookCommand: string;
  agentsDir: string;
  settings: () => Settings;
  workspace: () => WorkspaceInfo | null;
  /** The project's notes; workers start with them. */
  notes?: () => string[];
  /** What the user attached for the work; workers see the active items, and never change them. */
  brief?: () => BriefItem[];
  /** The project map; workers start from it. */
  map?: () => ProjectMapInfo | null;
  baseEnv: () => Promise<Record<string, string>>;
  /** Finds a CLI; defaults to looking up the adapter's command on PATH. */
  launcher?: (adapter: AgentAdapter, env: Record<string, string>) => Launcher | null;
  /** The id a worker goes by on the hook channel, unique across offices; defaults to its own id. */
  agentKey?: (workerId: string) => string;
  /** The account's usage; workers report it while they run. */
  usage?: UsageMonitor;
  /** The user's own skills for every project. */
  userSkillsDir?: string;
  /** Why no task may start right now (account limit, paused run), or null. */
  canAssign?: () => string | null;
  /** Files a worker changed in a task that ended (workspace-relative). */
  onFilesChanged?: (paths: string[]) => void;
  /** Called when a worker starts a task. */
  onTaskStart?: (worker: WorkerInfo) => void;
  /** Called when a worker's task ends (also when it was stopped). */
  onTaskEnd?: (worker: WorkerInfo, result: WorkerRunResult) => void;
  log: (agentId: string, kind: ActivityItem['kind'], text: string, detail?: string) => void;
  onChange: () => void;
}

interface Worker {
  info: WorkerInfo;
  adapter: AgentAdapter;
  launcher: Launcher;
  configDir: string;
  sessionId: string;
  hasSession: boolean;
  run: WorkerRunHandle | null;
  /** The latest report has not been handed to the manager yet. */
  unread: boolean;
  /** What Floorlead noticed during the current task; added to its report for the manager. */
  notes: string[];
  /** Files it claimed during the current task: lock key → path relative to the workspace. */
  claimed: Map<string, string>;
  /** Watches each task for loops, error storms and runaway work. */
  breaker: CircuitBreaker;
  /** Why the breaker stopped the current task, or null. */
  tripped: string | null;
}

export interface RoleInfo {
  role: string;
  description: string;
  cli: string | null;
  fallbackFrom?: string;
}

export interface WaitResult {
  finished: WorkerInfo[];
  working: WorkerInfo[];
}

const MANAGER = 'manager';

function defaultLauncher(adapter: AgentAdapter, env: Record<string, string>): Launcher | null {
  const key = Object.keys(env).find((k) => k.toUpperCase() === 'PATHEXT');
  const pathExt = key ? env[key] : undefined;
  const executable = resolveCommand(adapter.command, { path: pathOf(env), ...(pathExt ? { pathExt } : {}) });
  return executable ? { executable, prefixArgs: [] } : null;
}

export class Team {
  private readonly workers = new Map<string, Worker>();
  private readonly counters = new Map<string, number>();
  private readonly listeners = new Set<() => void>();
  private pendingHires = 0;
  /** File lock key → the worker changing it (§8). Held until that worker's task ends. */
  private readonly locks = new Map<string, string>();
  private spent = { day: '', usd: 0 };

  constructor(private readonly deps: TeamDeps) {}

  list(): WorkerInfo[] {
    return [...this.workers.values()].map((w) => ({ ...w.info }));
  }

  /** Roles from the settings, with the CLI each would run on right now. */
  async roles(): Promise<RoleInfo[]> {
    const settings = this.deps.settings();
    const available = await this.availability();
    return Object.keys(settings.roles).map((role) => {
      const choice = chooseWorkerCli(settings, role, available);
      const info: RoleInfo = { role, description: roleDescription(role), cli: choice?.cli ?? null };
      if (choice?.fallbackFrom) info.fallbackFrom = choice.fallbackFrom;
      return info;
    });
  }

  async hire(role: string, requestedCli?: string): Promise<{ worker: WorkerInfo; fallbackFrom?: string }> {
    const ws = this.deps.workspace();
    if (!ws) throw new TeamError('No workspace is open.');
    const settings = this.deps.settings();
    if (!/^[a-z][a-z0-9-]{0,31}$/.test(role)) throw new TeamError(`"${role}" is not a valid role name.`);
    if (!Object.hasOwn(settings.roles, role)) {
      throw new TeamError(
        `There is no "${role}" role. The user's roles: ${Object.keys(settings.roles).join(', ')}.`,
      );
    }
    // Hires still waiting for an approval hold their place, so two at once cannot pass the limit.
    const active = [...this.workers.values()].filter((w) => w.info.status !== 'stopped').length;
    if (active + this.pendingHires >= settings.limits.maxWorkers) {
      throw new TeamError(
        `The team is full (${settings.limits.maxWorkers} workers, the user's limit). Dismiss a worker first.`,
      );
    }
    this.pendingHires++;
    try {
      return await this.hireChecked(role, settings, requestedCli);
    } finally {
      this.pendingHires--;
    }
  }

  private async hireChecked(
    role: string,
    settings: Settings,
    requestedCli: string | undefined,
  ): Promise<{ worker: WorkerInfo; fallbackFrom?: string }> {
    const ws = this.deps.workspace();
    if (!ws) throw new TeamError('No workspace is open.');
    const roleDefault = settings.roles[role];
    if (requestedCli !== undefined && requestedCli !== roleDefault?.cli) {
      const mode = settings.limits.modelOverride;
      if (mode === 'forbidden') {
        throw new TeamError(`The user does not allow choosing a CLI; ${role} runs on its default.`);
      }
      if (mode === 'ask') {
        const ok = await this.deps.approvals.request(
          MANAGER,
          `Run a ${role} on ${requestedCli}?`,
          `The role default is ${roleDefault?.cli ?? 'not set'}.`,
          'cli',
        );
        if (!ok) throw new TeamError(`The user did not approve running a ${role} on ${requestedCli}.`);
      }
    }

    const env = await this.deps.baseEnv();
    const choice = chooseWorkerCli(settings, role, await this.availability(env), requestedCli);
    if (!choice) {
      const out = settings.fallback
        .map((cli) => [cli, this.deps.usage?.limitedUntil(cli)] as const)
        .filter(([, until]) => until);
      if (out.length) {
        throw new TeamError(
          `No worker CLI can take work now: ${out.map(([cli, until]) => `${cli} is at its usage limit until ${clock(until!)}`).join('; ')}. ` +
            'Wait for a reset, or tell the user.',
        );
      }
      throw new TeamError(`No worker CLI is installed. Tried: ${settings.fallback.join(', ')}.`);
    }
    if (settings.limits.hiring === 'ask') {
      const ok = await this.deps.approvals.request(
        MANAGER,
        `Hire a ${role}?`,
        `It will run on ${choice.cli}.`,
        'hire',
      );
      if (!ok) throw new TeamError(`The user did not approve hiring a ${role}.`);
    }

    const adapter = getAdapter(choice.cli);
    const launcher = adapter && this.launch(adapter, env);
    if (!adapter || !launcher) throw new TeamError(`${choice.cli} is not available.`);

    const n = (this.counters.get(role) ?? 0) + 1;
    this.counters.set(role, n);
    const id = `${role}-${n}`;
    const configDir = join(this.deps.agentsDir, id);
    const worker: Worker = {
      info: {
        id,
        role,
        cli: choice.cli,
        model: choice.model,
        status: 'idle',
        costUsd: 0,
        tokens: 0,
        tasksDone: 0,
      },
      adapter,
      launcher,
      configDir,
      sessionId: randomUUID(),
      hasSession: false,
      run: null,
      unread: false,
      notes: [],
      claimed: new Map(),
      breaker: new CircuitBreaker(),
      tripped: null,
    };
    this.workers.set(id, worker);
    const root = ws.path;
    this.deps.router.register(this.key(id), {
      actor: {
        kind: 'worker',
        isInsideWorkspace: (p) => isInside(root, p),
        reads: readGuard(root, () => this.deps.settings().tokens),
        claim: (p) => this.claim(id, root, p),
        isReadOnly: (p) => isInBrief(relative(root, resolve(root, p))),
      },
      adapter,
      autoAllow: true,
      watch: (tool, input) => this.watch(worker, tool, input),
    });
    this.deps.log(
      id,
      'hired',
      `Hired as ${role} on ${adapter.displayName}`,
      choice.fallbackFrom ? `${choice.fallbackFrom} is not available` : undefined,
    );
    this.deps.onChange();
    return choice.fallbackFrom
      ? { worker: { ...worker.info }, fallbackFrom: choice.fallbackFrom }
      : { worker: { ...worker.info } };
  }

  /** Starts a task. The worker keeps its session from earlier tasks unless `fresh` is set. */
  async assign(id: string, task: string, fresh = false, taskId?: string): Promise<WorkerInfo> {
    const w = this.get(id);
    if (w.info.status === 'working') {
      throw new TeamError(`${id} is still working on a task. Wait for it, or dismiss it.`);
    }
    if (w.info.status === 'stopped') throw new TeamError(`${id} was dismissed.`);
    const ws = this.deps.workspace();
    if (!ws) throw new TeamError('No workspace is open.');
    const budget = this.deps.settings().limits.dailyBudgetUsd;
    if (budget !== null && this.spentToday() >= budget) {
      throw new TeamError(`Today's budget of $${budget.toFixed(2)} is used up. Tell the user.`);
    }
    const limitedUntil = this.deps.usage?.limitedUntil(w.info.cli);
    if (limitedUntil) {
      throw new TeamError(
        `${id} runs on ${w.info.cli}, which is at its usage limit until ${clock(limitedUntil)}. Hire the ` +
          'role again (it gets a CLI that is not out) and give the task to the new worker, or wait.',
      );
    }
    const blocked = this.deps.canAssign?.();
    if (blocked) throw new TeamError(blocked);
    const cap = this.deps.settings().limits.workerTokenCap;
    if (cap !== null && w.info.tokens >= cap) {
      throw new TeamError(
        `${id} has used ${w.info.tokens.toLocaleString('en')} tokens, past the user's cap of ` +
          `${cap.toLocaleString('en')} per worker. Dismiss it, and hire a fresh worker if the work must go on.`,
      );
    }

    const plan = w.adapter.launchPlan({
      configDir: w.configDir,
      hookCommand: this.deps.hookCommand,
      systemPrompt: workerPrompt({
        workerId: id,
        role: w.info.role,
        workspaceName: ws.name,
        projectFiles: PROJECT_GUIDES.filter((f) => existsSync(join(ws.path, f))),
        notes: this.deps.notes?.() ?? [],
        brief: this.deps.brief?.() ?? [],
        map: this.deps.map?.() ?? null,
      }),
      env: {
        [HOOK_ENV.endpoint]: this.deps.endpoint,
        [HOOK_ENV.token]: this.deps.token,
        [HOOK_ENV.agentId]: this.key(id),
      },
      model: w.info.model,
      subagentModel: this.deps.settings().tokens.workerSubagentModel,
      skills: skillsForAgent({ kind: 'worker', role: w.info.role }, this.skillDirs(ws.path)),
      os: currentOs(),
      ...withBaseSettings(userCliSettings(w.adapter.id)),
    });
    writeLaunchFiles(plan);
    const headless = w.adapter.headless;
    if (!headless) throw new TeamError(`${w.adapter.displayName} cannot run without a terminal.`);
    if (fresh) {
      w.sessionId = randomUUID();
      w.hasSession = false;
    }

    const env = { ...(await this.deps.baseEnv()), ...plan.env };
    const args = [
      ...w.launcher.prefixArgs,
      ...plan.args,
      ...headless.args({
        sessionId: w.sessionId,
        resume: w.hasSession,
        maxTurns: this.deps.settings().tokens.maxTurnsPerTask,
      }),
    ];
    w.info = { ...w.info, status: 'working', task };
    delete w.info.lastText;
    if (taskId) w.info.taskId = taskId.toUpperCase();
    else delete w.info.taskId;
    w.unread = false;
    w.notes = [];
    w.breaker.reset();
    w.tripped = null;
    this.release(w);
    this.deps.log(id, 'task', 'Got a task', task.slice(0, 300));

    const run = runWorkerTask({
      executable: w.launcher.executable,
      args,
      cwd: ws.path,
      env,
      task,
      parseLine: headless.parseLine,
      onOutput: (out) => {
        if (out.type === 'session') {
          // Codex makes its own session id; the others echo the one they were given.
          w.sessionId = out.sessionId;
          w.hasSession = true;
        } else if (out.type === 'limits') this.deps.usage?.update(w.info.cli, out.limits);
        else if (out.type === 'toolResult') {
          const v = w.breaker.toolResult(out.failed);
          if (v.action === 'stop') this.trip(w, v.reason);
        } else if (out.type === 'text') {
          w.info = { ...w.info, lastText: out.text.slice(0, 500) };
          this.deps.onChange();
        }
      },
    });
    w.run = run;
    this.deps.onTaskStart?.({ ...w.info });
    this.deps.onChange();

    void run.done.then((ended) => {
      if (w.run !== run) return;
      w.run = null;
      // A task the breaker stopped is a report the manager must read, not a quiet stop.
      const r: WorkerRunResult = w.tripped
        ? {
            ...ended,
            ok: false,
            stopped: false,
            text:
              `Floorlead's circuit breaker stopped this task: ${w.tripped} ` +
              'What it changed so far is still in the files; check it before going on, and give the ' +
              'next try a different approach or a smaller step.',
          }
        : ended;
      this.addSpent(r.costUsd);
      if (!r.stopped) w.notes.push(...finishGate(w.info.role, r, w.claimed.size));
      const files = w.claimed.size;
      if (!r.stopped && files) this.deps.onFilesChanged?.([...w.claimed.values()]);
      this.release(w);
      const t = r.tokens;
      w.info = {
        ...w.info,
        status: w.info.status === 'stopped' ? 'stopped' : 'idle',
        report: {
          ok: r.ok,
          text: w.notes.length ? `${r.text}\n\n[Floorlead] ${w.notes.join(' ')}` : r.text,
          at: Date.now(),
        },
        filesChanged: files,
        costUsd: w.info.costUsd + r.costUsd,
        tokens: w.info.tokens + (t ? t.input + t.output + t.cacheRead + t.cacheWrite : 0),
        tasksDone: w.info.tasksDone + (r.ok ? 1 : 0),
      };
      w.unread = !r.stopped;
      if (r.limitReached) {
        this.deps.usage?.limitReached(w.info.cli);
        this.deps.log(id, 'limit', `Stopped: the ${w.info.cli} usage limit is reached`);
      }
      this.deps.log(
        id,
        'report',
        r.ok ? 'Finished its task' : 'Stopped without finishing',
        r.text.slice(0, 300),
      );
      this.deps.onTaskEnd?.({ ...w.info }, r);
      this.emit();
    });
    return { ...w.info };
  }

  /**
   * Waits until the given worker, or every working worker, is done or the time is up. Returns the
   * reports the manager has not read yet.
   */
  async wait(id: string | undefined, timeoutMs: number): Promise<WaitResult> {
    const targets = id === undefined ? [...this.workers.values()] : [this.get(id)];
    const busy = () => targets.filter((w) => w.info.status === 'working');
    if (busy().length > 0) {
      await new Promise<void>((resolve) => {
        const timer = setTimeout(done, timeoutMs);
        function done() {
          clearTimeout(timer);
          stop();
          resolve();
        }
        const check = () => {
          if (busy().length === 0) done();
        };
        const stop = this.subscribe(check);
      });
    }
    const finished = targets.filter((w) => w.unread && w.info.status !== 'working');
    for (const w of finished) w.unread = false;
    return { finished: finished.map((w) => ({ ...w.info })), working: busy().map((w) => ({ ...w.info })) };
  }

  /** The breaker's view of a tool request: a reason refuses it (and may stop the task). */
  private watch(w: Worker, tool: string, input: unknown): string | null {
    if (w.info.status !== 'working') return null;
    const v = w.breaker.toolRequest(tool, input);
    if (v.action === 'ok') return null;
    if (v.action === 'warn') this.deps.log(w.info.id, 'breaker', `Refused a repeated ${tool} call`, v.reason);
    else this.trip(w, v.reason);
    return v.reason;
  }

  /** Stops the current task for the breaker; the manager hears why with the report. */
  private trip(w: Worker, reason: string): void {
    if (w.tripped || !w.run) return;
    w.tripped = reason;
    this.deps.log(w.info.id, 'breaker', 'Stopped by the circuit breaker', reason);
    w.run.stop();
  }

  /** Something Floorlead noticed about a working worker; the manager reads it with the report. */
  note(id: string, text: string): void {
    const w = this.workers.get(id);
    if (w && w.info.status === 'working' && !w.notes.includes(text)) w.notes.push(text);
  }

  report(id: string): WorkerInfo {
    const w = this.get(id);
    w.unread = false;
    return { ...w.info };
  }

  dismiss(id: string): void {
    const w = this.get(id);
    this.stopWorker(w);
    this.workers.delete(id);
    this.deps.log(id, 'dismissed', 'Dismissed');
    this.emit();
  }

  stopAll(): void {
    for (const w of this.workers.values()) this.stopWorker(w);
    this.workers.clear();
    this.counters.clear();
    this.emit();
  }

  spentToday(): number {
    return this.spent.day === today() ? this.spent.usd : 0;
  }

  /** Where the user's own skills are: every project's, then this one's (which wins). */
  private skillDirs(workspace: string): string[] {
    return [
      ...(this.deps.userSkillsDir ? [this.deps.userSkillsDir] : []),
      join(workspace, '.floorlead', 'skills'),
    ];
  }

  /** Claims a file for the worker's task; returns another holder's id, or null. */
  private claim(workerId: string, root: string, p: string): string | null {
    const key = lockKey(root, p);
    const holder = this.locks.get(key);
    if (holder && holder !== workerId && this.workers.get(holder)?.info.status === 'working') return holder;
    this.locks.set(key, workerId);
    this.workers.get(workerId)?.claimed.set(key, relative(root, resolve(root, p)).split(sep).join('/'));
    return null;
  }

  /** Frees the files a worker held for its task. */
  private release(w: Worker): void {
    for (const key of w.claimed.keys()) if (this.locks.get(key) === w.info.id) this.locks.delete(key);
    w.claimed.clear();
  }

  private stopWorker(w: Worker): void {
    this.release(w);
    this.deps.router.unregister(this.key(w.info.id));
    this.deps.approvals.cancelFor(w.info.id);
    w.info = { ...w.info, status: 'stopped' };
    w.run?.stop();
  }

  private get(id: string): Worker {
    const w = this.workers.get(id);
    if (!w) {
      const names = [...this.workers.keys()];
      throw new TeamError(
        `There is no worker "${id}". ${names.length ? `Workers: ${names.join(', ')}.` : 'Nobody is hired.'}`,
      );
    }
    return w;
  }

  private key(workerId: string): string {
    return this.deps.agentKey ? this.deps.agentKey(workerId) : workerId;
  }

  private launch(adapter: AgentAdapter, env: Record<string, string>): Launcher | null {
    return (this.deps.launcher ?? defaultLauncher)(adapter, env);
  }

  private async availability(env?: Record<string, string>): Promise<(cli: string) => boolean> {
    const e = env ?? (await this.deps.baseEnv());
    const cache = new Map<string, boolean>();
    return (cli) => {
      let ok = cache.get(cli);
      if (ok === undefined) {
        const adapter = getAdapter(cli);
        ok = adapter?.headless !== undefined && this.launch(adapter, e) !== null;
        cache.set(cli, ok);
      }
      // A provider at its usage limit counts as unavailable: hiring falls back to the next CLI.
      if (ok && this.deps.usage?.limitedUntil(cli)) return false;
      return ok;
    };
  }

  private addSpent(usd: number): void {
    const day = today();
    this.spent = { day, usd: (this.spent.day === day ? this.spent.usd : 0) + usd };
  }

  private subscribe(fn: () => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  private emit(): void {
    this.deps.onChange();
    for (const fn of [...this.listeners]) fn();
  }
}

const today = () => new Date().toISOString().slice(0, 10);

/** A time of day the manager can repeat to the user, e.g. "18:30". */
export const clock = (ms: number) =>
  new Date(ms).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });

/** One key per file, however the agent wrote its path. */
function lockKey(root: string, p: string): string {
  const abs = resolve(root, p);
  return currentOs() === 'windows' ? abs.toLowerCase() : abs;
}

/** Roles whose work is reading and judging, not changing files. */
const READ_ONLY_ROLES = new Set(['reviewer', 'researcher', 'mapper']);

/**
 * The finish gate (§9): what a "done" report lacks, said plainly so the manager checks before it
 * believes it. Notes only; the manager decides (check-results skill).
 */
export function finishGate(
  role: string,
  r: Pick<WorkerRunResult, 'ok' | 'text'>,
  filesChanged: number,
): string[] {
  const notes: string[] = [];
  if (!r.text.trim()) notes.push('It left no report.');
  if (!r.ok) return notes;
  if (filesChanged === 0 && !READ_ONLY_ROLES.has(role))
    notes.push('It said it is done but changed no files.');
  // A mapper's message is the map itself, not a report.
  if (role !== 'mapper' && !/^\s*\**\s*Verified\b/im.test(r.text))
    notes.push('Its report says nothing about verification.');
  return notes;
}

/** Whether `p` (absolute, or relative to the workspace) lies inside the workspace folder. */
export function isInside(root: string, p: string, windows = currentOs() === 'windows'): boolean {
  // Git Bash writes C:\Users as /c/Users.
  if (windows) p = p.replace(/^\/([a-z])(?=\/|$)/i, (_, d: string) => `${d.toUpperCase()}:`);
  const rel = relative(root, resolve(root, p));
  return rel === '' || (rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel));
}
