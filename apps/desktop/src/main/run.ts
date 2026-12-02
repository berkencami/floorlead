// Autonomous runs (docs/DESIGN.md §16): the user starts a run and walks away; the office keeps
// working on its own branch until the goal is done, the time box ends or a breaker trips, pausing
// at the account's limit and resuming after it resets. One controller per office.
import { mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import type { RunSettings } from '@floorlead/core';
import type { RunInfo, RunProposal, StartRunRequest } from '../shared/api.ts';
import type { ApprovalKind, AutoAnswer } from './approvals.ts';
import { Git, repoPath, type GitDeps } from './git.ts';
import { clock } from './team.ts';
import type { UsageMonitor } from './usage.ts';

const TICK_MS = 30_000;
/** Manager turns in a row that did nothing before the run is stopped. */
const MAX_IDLE_TURNS = 3;
const MAX_FOR_YOU = 200;

export class RunError extends Error {}

export type { RunProposal };

export interface RunDeps {
  /** Folder for this workspace's run state (`run.json`, `REPORT.md`). */
  dir: string;
  workspacePath: () => string | null;
  settings: () => RunSettings;
  git: () => Promise<Omit<GitDeps, 'cwd'>>;
  usage: UsageMonitor;
  /** The CLI the manager runs on: the run pauses when its provider runs out (workers on other
   *  providers stop on their own when theirs does). */
  managerCli: () => string;
  /** Types a message into the manager's terminal and submits it. */
  tellManager: (text: string) => void;
  isManagerRunning: () => boolean;
  /** The manager is waiting for input (its turn ended). */
  isManagerIdle: () => boolean;
  startManager: () => Promise<void>;
  setAutoAnswer: (auto: AutoAnswer | null) => void;
  keepAwake: (on: boolean) => void;
  notify: (title: string, body: string) => void;
  log: (text: string, detail?: string) => void;
  onChange: () => void;
  now?: () => number;
  /** Injected for tests. */
  setInterval?: (fn: () => void, ms: number) => unknown;
  clearInterval?: (handle: unknown) => void;
}

const ACTIVE: ReadonlySet<RunInfo['status']> = new Set(['running', 'paused', 'finishing']);
const oneLine = (s: string) => s.replace(/\s*\n\s*/g, ' / ').trim();

export class RunController {
  private run: RunInfo | null = null;
  private timer: unknown = null;
  private lastProgressAt = 0;
  private toolsSinceTurn = 0;
  private idleTurns = 0;
  private readonly now: () => number;

  constructor(private readonly deps: RunDeps) {
    this.now = deps.now ?? Date.now;
    this.load();
  }

  info(): RunInfo | null {
    return this.run ? structuredClone(this.run) : null;
  }

  // ---- the plan the manager proposes --------------------------------------------------------

  private proposal: RunProposal | null = null;

  /** The plan waiting for the user to start it, if any. */
  proposed(): RunProposal | null {
    return this.proposal ? { ...this.proposal } : null;
  }

  /**
   * The manager proposes a plan for a run. The user starts it, or asks for changes, from a card in
   * the app; either way the manager hears it in its terminal. Returns at once.
   */
  propose(goal: string, plan: string): void {
    if (this.active) throw new RunError('A run is already going; finish it before proposing another.');
    if (!goal.trim()) throw new RunError('Give the run a goal.');
    this.proposal = { goal: goal.trim(), plan: plan.trim(), at: this.now() };
    this.deps.log('Proposed a plan', goal.trim());
    this.deps.notify('A plan is ready', goal.trim());
    this.deps.onChange();
  }

  /** The user starts the proposed plan as a run. */
  async acceptProposal(minutes: number): Promise<void> {
    const p = this.proposal;
    if (!p) throw new RunError('There is no plan to start.');
    await this.start({ goal: p.goal, plan: p.plan, minutes }, true);
    this.proposal = null;
    this.deps.onChange();
  }

  /** The user wants the plan changed; the manager gets their note. */
  declineProposal(note: string): void {
    if (!this.proposal) return;
    this.proposal = null;
    const said = note.trim() ? ` They said: ${oneLine(note.trim())}` : '';
    this.deps.tellManager(
      `[Floorlead] The user did not start the run yet and wants changes to the plan.${said} Revise the plan, ` +
        'ask what you need to, then propose it again with propose_run.',
    );
    this.deps.onChange();
  }

  get active(): boolean {
    return this.run !== null && ACTIVE.has(this.run.status);
  }

  /** The branch commits must go to while a run is active. */
  branch(): string | null {
    return this.active ? (this.run?.branch ?? null) : null;
  }

  async start(req: StartRunRequest, ownPlan = false): Promise<void> {
    if (this.active) throw new RunError('A run is already going in this workspace.');
    const goal = req.goal.trim();
    if (!goal) throw new RunError('Give the run a goal.');
    if (!(req.minutes >= 10 && req.minutes <= 24 * 60))
      throw new RunError('The time box must be 10 minutes to 24 hours.');
    // The user starts the manager once themselves: a first start in a folder can ask them to
    // trust it, and nobody would be there to answer.
    if (!this.deps.isManagerRunning()) {
      throw new RunError('Start the manager first (and answer it if it asks anything), then start the run.');
    }
    // With git, the run gets its own branch and a commit per verified task. Without it, it works
    // straight in the folder and the report lists the files it changed.
    const git = await this.git();
    let baseBranch = '';
    let branch = '';
    if (git) {
      const dirty = (await git.run(['status', '--porcelain', '--untracked-files=no'])).trim();
      if (dirty) {
        throw new RunError(
          'The working tree has uncommitted changes. Commit or stash them first, so the run starts clean.',
        );
      }
      baseBranch = await git.branch();
      branch = await this.freeBranchName(git);
      await git.run(['switch', '-c', branch]);
    }

    const now = this.now();
    this.run = {
      goal,
      plan: req.plan.trim(),
      startedAt: now,
      endsAt: now + req.minutes * 60_000,
      branch,
      baseBranch,
      status: 'running',
      commits: [],
      files: [],
      forYou: [],
      failuresInRow: 0,
      tasksDone: 0,
      tasksFailed: 0,
      tokens: 0,
    };
    this.lastProgressAt = now;
    this.idleTurns = 0;
    this.toolsSinceTurn = 0;
    this.save();
    this.deps.log(
      branch ? `Run started on ${branch}` : 'Run started (no git: changes go straight into the folder)',
      `${goal} · until ${clock(this.run.endsAt)}`,
    );
    this.engage();
    this.deps.tellManager(this.kickoff(ownPlan));
  }

  /** Picks up a run that was going when Floorlead closed. */
  async resume(): Promise<void> {
    const r = this.run;
    if (!r || r.status !== 'interrupted') throw new RunError('There is no interrupted run to resume.');
    if (this.now() >= r.endsAt) throw new RunError('The run’s time box is already over.');
    const git = r.branch ? await this.git() : null;
    if (r.branch && !git)
      throw new RunError(`The run worked on ${r.branch}, but the folder is no longer a git repository.`);
    if (git && (await git.branch()) !== r.branch) {
      const dirty = (await git.run(['status', '--porcelain', '--untracked-files=no'])).trim();
      if (dirty) throw new RunError(`Uncommitted changes are in the way of switching back to ${r.branch}.`);
      await git.run(['switch', r.branch]);
    }
    r.status = 'running';
    delete r.reason;
    delete r.endedAt;
    this.lastProgressAt = this.now();
    this.idleTurns = 0;
    this.save();
    this.deps.log('Run resumed', r.branch || 'no git');
    this.engage();
    if (!this.deps.isManagerRunning()) await this.deps.startManager();
    this.deps.tellManager(`${this.kickoff()} Already done: ${this.doneSoFar()}. Do not redo it.`);
  }

  stop(): void {
    if (this.active) this.end('stopped', 'You stopped the run.');
  }

  /** The manager says the goal and the in-scope extra work are done. */
  finish(summary: string): void {
    if (!this.active || !this.run) throw new RunError('No run is going.');
    this.run.summary = summary.trim();
    this.end('done', 'The team finished the goal and the work in its scope.');
  }

  /** Something only the user can decide, put aside for them. */
  noteForUser(agentId: string, what: string, why: string): void {
    if (!this.run) return;
    this.run.forYou.push({ at: this.now(), agentId, what: what.slice(0, 500), why: why.slice(0, 500) });
    if (this.run.forYou.length > MAX_FOR_YOU) this.run.forYou.splice(0, this.run.forYou.length - MAX_FOR_YOU);
    this.save();
    this.deps.onChange();
  }

  /** Hides a finished run's report; it stays (also after a restart) until the next run starts. */
  closeReport(): void {
    if (this.run && !this.active) {
      this.run.reportClosed = true;
      this.save();
    }
  }

  /** Shows the last run's report again. */
  reopenReport(): void {
    if (this.run && !this.active && this.run.reportClosed) {
      delete this.run.reportClosed;
      this.save();
    }
  }

  /**
   * The manager's turn ended. While the run goes on, the answer is its next instruction (the Stop
   * hook keeps it working); null lets it stop.
   */
  continuation(): string | null {
    const r = this.run;
    if (!r || !ACTIVE.has(r.status) || r.status === 'paused') return null;
    if (this.toolsSinceTurn === 0) this.idleTurns++;
    else this.idleTurns = 0;
    this.toolsSinceTurn = 0;
    if (this.idleTurns >= MAX_IDLE_TURNS) {
      this.end('tripped', 'The manager stopped several times in a row without doing anything.');
      return null;
    }
    this.checkClock();
    if (r.status === 'finishing') {
      return (
        '[Floorlead run] The time box is over. Start no new tasks. Wait for running workers, commit ' +
        'work that passed verification, then call finish_run with a short summary.'
      );
    }
    const left = Math.max(0, Math.round((r.endsAt - this.now()) / 60_000));
    return (
      `[Floorlead run] Keep going: the user is away (${left} min left, until ${clock(r.endsAt)}). ` +
      'Continue the plan; when it is done, continue inside the goal’s scope (tests, bugs you found, ' +
      'polish, docs). Do not ask the user; use note_for_user for what only they can decide. When ' +
      'nothing useful in scope is left, call finish_run.'
    );
  }

  /** Why a task may not start right now, or null. */
  assignBlock(): string | null {
    const r = this.run;
    if (!r) return null;
    if (r.status === 'paused') {
      return `The run is paused for the account's usage limit until ${clock(r.resumesAt ?? this.now())}. End your turn; it resumes on its own.`;
    }
    if (r.status === 'finishing')
      return 'The run’s time box is over: start no new tasks. Finish up and call finish_run.';
    return null;
  }

  /** Any agent of the office used a tool: the run is doing something. */
  noteActivity(): void {
    if (this.active) this.toolsSinceTurn++;
  }

  onTaskEnd(ok: boolean, tokens: number, stopped: boolean): void {
    const r = this.run;
    if (!r || !this.active || stopped) return;
    r.tokens += tokens;
    if (ok) {
      r.tasksDone++;
      r.failuresInRow = 0;
      this.lastProgressAt = this.now();
    } else {
      r.tasksFailed++;
      r.failuresInRow++;
    }
    this.save();
    if (r.failuresInRow >= this.deps.settings().maxFailuresInRow) {
      this.end('tripped', `${r.failuresInRow} worker tasks in a row ended without finishing.`);
    }
  }

  onCommit(c: { hash: string; header: string }): void {
    const r = this.run;
    if (!r || !this.active) return;
    r.commits.push({ at: this.now(), hash: c.hash, header: c.header });
    this.lastProgressAt = this.now();
    this.save();
  }

  /** Runs every half minute while a run is active: limits, time box, breakers. */
  tick(): void {
    const r = this.run;
    if (!r || !this.active) return;
    const s = this.deps.settings();
    if (r.status === 'paused') {
      const blocked = this.deps.usage.overHeadroom(this.deps.managerCli(), {
        fiveHour: s.fiveHourHeadroom,
        weekly: s.weeklyHeadroom,
      });
      if (!blocked && this.now() >= (r.resumesAt ?? 0)) this.unpause();
      return;
    }
    const until = this.deps.usage.overHeadroom(this.deps.managerCli(), {
      fiveHour: s.fiveHourHeadroom,
      weekly: s.weeklyHeadroom,
    });
    if (until) return this.pause(until);
    const wasFinishing = r.status === 'finishing';
    this.checkClock();
    if (r.status === 'finishing') {
      if (!wasFinishing && this.deps.isManagerIdle()) this.deps.tellManager(this.continuation() ?? '');
      if (this.now() >= r.endsAt + s.graceMinutes * 60_000) this.end('done', 'The time box is over.');
      return;
    }
    if (this.now() - this.lastProgressAt >= s.noProgressMinutes * 60_000) {
      this.end('tripped', `Nothing passed verification or was committed for ${s.noProgressMinutes} minutes.`);
      return;
    }
    // A manager that went quiet without being told to continue (e.g. it was restarted).
    if (this.deps.isManagerIdle()) {
      const next = this.continuation();
      if (next) this.deps.tellManager(next);
    }
  }

  dispose(): void {
    this.disengage();
  }

  private checkClock(): void {
    const r = this.run;
    if (r && r.status === 'running' && this.now() >= r.endsAt) {
      r.status = 'finishing';
      this.save();
      this.deps.log('Run time is up: finishing');
    }
  }

  private pause(until: number): void {
    const r = this.run as RunInfo;
    r.status = 'paused';
    r.resumesAt = until;
    r.reason = `Paused for the account's usage limit until ${clock(until)}.`;
    this.save();
    this.deps.log('Run paused for the usage limit', `resumes at ${clock(until)}`);
    this.deps.notify('Run paused', r.reason);
  }

  private unpause(): void {
    const r = this.run as RunInfo;
    r.status = 'running';
    delete r.resumesAt;
    delete r.reason;
    this.lastProgressAt = this.now();
    this.idleTurns = 0;
    this.save();
    this.deps.log('Run resumed after the usage limit');
    void this.wakeManager();
  }

  private async wakeManager(): Promise<void> {
    if (!this.deps.isManagerRunning()) {
      await this.deps.startManager();
      this.deps.tellManager(`${this.kickoff()} Already done: ${this.doneSoFar()}. Do not redo it.`);
    } else {
      this.deps.tellManager(
        `[Floorlead run] The usage limit has reset; the run continues. ${this.continuation() ?? ''}`,
      );
    }
  }

  private end(status: 'done' | 'stopped' | 'tripped', reason: string): void {
    const r = this.run;
    if (!r) return;
    r.status = status;
    r.reason = reason;
    r.endedAt = this.now();
    delete r.resumesAt;
    this.disengage();
    this.save();
    this.writeReport();
    if (r.branch) void this.filesFromGit(r);
    const title =
      status === 'done' ? 'Run finished' : status === 'stopped' ? 'Run stopped' : 'Run stopped by a breaker';
    this.deps.log(title, reason);
    this.deps.notify(
      title,
      r.branch
        ? `${reason} ${r.commits.length} commits on ${r.branch}.`
        : `${reason} ${r.files.length} files changed (no git).`,
    );
  }

  /** With git, the files a run changed are what its branch changed, not what the hooks guessed. */
  private async filesFromGit(r: RunInfo): Promise<void> {
    try {
      const git = await this.git();
      if (!git || this.run !== r) return;
      r.files = await git.filesBetween(r.baseBranch, r.branch);
      this.save();
      this.writeReport();
      this.deps.onChange();
    } catch {
      // The guessed list stays.
    }
  }

  /** While a run is active: answer for the user, keep the machine awake, watch the clock. */
  private engage(): void {
    this.deps.setAutoAnswer((a) => this.awayAnswer(a.agentId, a.kind, a.title, a.detail));
    this.deps.keepAwake(true);
    if (this.timer === null) {
      const set = this.deps.setInterval ?? ((fn, ms) => setInterval(fn, ms));
      this.timer = set(() => this.tick(), TICK_MS);
    }
    this.deps.onChange();
  }

  private disengage(): void {
    this.deps.setAutoAnswer(null);
    this.deps.keepAwake(false);
    if (this.timer !== null) {
      const clear = this.deps.clearInterval ?? ((h) => clearInterval(h as ReturnType<typeof setInterval>));
      clear(this.timer);
      this.timer = null;
    }
    this.deps.onChange();
  }

  /** The user is away: hiring and run commits go ahead; anything risky is refused and listed. */
  private awayAnswer(agentId: string, kind: ApprovalKind, title: string, detail?: string): boolean {
    if (kind === 'hire' || kind === 'commit') return true;
    this.noteForUser(
      agentId,
      title,
      detail ? `${detail} (refused while you were away)` : 'Refused while you were away.',
    );
    return false;
  }

  private kickoff(ownPlan = false): string {
    const r = this.run as RunInfo;
    const plan = ownPlan
      ? 'The user approved the plan you proposed: start it now.'
      : r.plan
        ? `Plan: ${oneLine(r.plan)}.`
        : 'Use the plan agreed above, or make one with plan-work; do not wait for approval.';
    return oneLine(
      `[Floorlead run] An autonomous run has started; the user is away until ${clock(r.endsAt)}. ` +
        `Goal: ${r.goal}. ${plan} Rules for this run: never ask the user and never wait for them; ` +
        'decide within the goal, and use note_for_user for anything only they can decide, then move on. ' +
        (r.branch
          ? `You are on branch ${r.branch}: commit each task that passed verification with the commit tool. `
          : 'There is no git here: do not commit; changes stay in the folder, so be careful and verify each task. ') +
        'When the plan is done, keep improving inside the goal’s scope (tests, bugs you found, polish, docs): ' +
        'no new features, no new dependencies, no public interface changes. When nothing useful in scope is ' +
        'left, call finish_run with a short summary.',
    );
  }

  private doneSoFar(): string {
    const r = this.run as RunInfo;
    if (r.commits.length) return r.commits.map((c) => c.header).join('; ');
    if (r.files.length) return `changes to ${r.files.slice(0, 30).join(', ')}`;
    return 'nothing yet';
  }

  /** Files a worker changed in a task (as the hooks saw them), for runs without git. */
  onFilesChanged(paths: string[]): void {
    const r = this.run;
    const ws = this.deps.workspacePath();
    if (!r || !this.active || !ws) return;
    const known = new Set(r.files);
    // The hooks guess paths from commands; only real files in the project make the list.
    for (const p of paths) {
      const rel = repoPath(ws, p);
      if (rel === null || known.has(rel)) continue;
      try {
        if (!statSync(resolve(ws, rel)).isFile()) continue;
      } catch {
        continue;
      }
      known.add(rel);
      r.files.push(rel);
    }
    this.save();
  }

  /** The workspace's repository, or null when it is not one (the run then works without git). */
  private async git(): Promise<Git | null> {
    const ws = this.deps.workspacePath();
    if (!ws) throw new RunError('No workspace is open.');
    const git = new Git({ ...(await this.deps.git()), cwd: ws });
    return (await git.isRepo()) ? git : null;
  }

  private async freeBranchName(git: Git): Promise<string> {
    const d = new Date(this.now());
    const pad = (n: number) => String(n).padStart(2, '0');
    const base = `floorlead/run-${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}`;
    const existing = new Set(
      (await git.run(['branch', '--list', `${base}*`, '--format=%(refname:short)']))
        .split('\n')
        .map((s) => s.trim()),
    );
    let name = base;
    for (let n = 2; existing.has(name); n++) name = `${base}-${n}`;
    return name;
  }

  private get statePath(): string {
    return join(this.deps.dir, 'run.json');
  }

  private save(): void {
    try {
      mkdirSync(this.deps.dir, { recursive: true });
      const tmp = `${this.statePath}.tmp`;
      writeFileSync(tmp, `${JSON.stringify(this.run, null, 2)}\n`, 'utf8');
      renameSync(tmp, this.statePath);
    } catch {
      // A failed checkpoint must not stop the run; the next one tries again.
    }
    this.deps.onChange();
  }

  private load(): void {
    try {
      const saved = JSON.parse(readFileSync(this.statePath, 'utf8')) as RunInfo | null;
      if (!saved || typeof saved.goal !== 'string') return;
      saved.files ??= [];
      this.run = saved;
      if (ACTIVE.has(saved.status)) {
        // Floorlead closed while it was going: it can be resumed from here.
        saved.status = 'interrupted';
        saved.reason = 'Floorlead closed while the run was going.';
        this.save();
      }
    } catch {
      // No run yet.
    }
  }

  private writeReport(): void {
    const r = this.run;
    if (!r) return;
    const lines = [
      `# Run report: ${r.goal}`,
      '',
      `- Status: ${r.status} — ${r.reason ?? ''}`,
      r.branch
        ? `- Branch: \`${r.branch}\` (from \`${r.baseBranch}\`)`
        : '- No git: changes went straight into the folder',
      `- Time: ${new Date(r.startedAt).toLocaleString()} → ${new Date(r.endedAt ?? this.now()).toLocaleString()}`,
      `- Worker tasks: ${r.tasksDone} finished, ${r.tasksFailed} not finished · ${r.tokens.toLocaleString()} tokens`,
      '',
      '## Summary',
      '',
      r.summary || '(The manager left no summary.)',
      '',
      '## Commits',
      '',
      ...(r.commits.length ? r.commits.map((c) => `- \`${c.hash}\` ${c.header}`) : ['None.']),
      '',
      '## Files changed',
      '',
      ...(r.files.length ? r.files.map((f) => `- ${f}`) : ['None seen.']),
      '',
      '## For you',
      '',
      ...(r.forYou.length ? r.forYou.map((f) => `- **${f.what}** (${f.agentId}): ${f.why}`) : ['Nothing.']),
      '',
    ];
    try {
      mkdirSync(dirname(this.statePath), { recursive: true });
      writeFileSync(join(this.deps.dir, 'REPORT.md'), lines.join('\n'), 'utf8');
    } catch {
      // The report is also in the app.
    }
  }
}
