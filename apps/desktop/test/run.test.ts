import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { defaultSettings } from '@floorlead/core';
import { beforeEach, describe, expect, it } from 'vitest';
import { Approvals } from '../src/main/approvals.ts';
import { Git } from '../src/main/git.ts';
import { RunController, type RunDeps } from '../src/main/run.ts';
import { UsageMonitor } from '../src/main/usage.ts';

const env = { ...(process.env as Record<string, string>) };
const MIN = 60_000;

async function repo() {
  const root = mkdtempSync(join(tmpdir(), 'fl-run-'));
  const git = new Git({ executable: 'git', cwd: root, env });
  await git.run(['init', '-q', '-b', 'main']);
  await git.run(['config', 'user.name', 'Test User']);
  await git.run(['config', 'user.email', 'test@example.com']);
  await git.run(['config', 'commit.gpgsign', 'false']);
  writeFileSync(join(root, 'a.txt'), 'a\n');
  await git.run(['add', '.']);
  await git.run(['commit', '-q', '-m', 'chore: start']);
  return { root, git };
}

function setup(root: string, dir = mkdtempSync(join(tmpdir(), 'fl-runstate-'))) {
  let now = new Date(2026, 10, 30, 22, 0).getTime();
  const told: string[] = [];
  const notes: string[] = [];
  const awake: boolean[] = [];
  const approvals = new Approvals(() => undefined);
  const usage = new UsageMonitor(() => now);
  let managerRunning = true;
  let managerIdle = false;
  let ticker: (() => void) | null = null;
  const deps: RunDeps = {
    dir,
    workspacePath: () => root,
    settings: () => defaultSettings().runs,
    managerCli: () => 'claude',
    git: () => Promise.resolve({ executable: 'git', env }),
    usage,
    tellManager: (t) => told.push(t),
    isManagerRunning: () => managerRunning,
    isManagerIdle: () => managerIdle,
    startManager: () => {
      managerRunning = true;
      return Promise.resolve();
    },
    setAutoAnswer: (a) => approvals.setAutoAnswer(a),
    keepAwake: (on) => awake.push(on),
    notify: (title) => notes.push(title),
    log: () => undefined,
    onChange: () => undefined,
    now: () => now,
    setInterval: (fn) => {
      ticker = fn;
      return 1;
    },
    clearInterval: () => {
      ticker = null;
    },
  };
  const run = new RunController(deps);
  return {
    run,
    dir,
    told,
    notes,
    awake,
    approvals,
    usage,
    advance: (ms: number) => {
      now += ms;
      ticker?.();
    },
    now: () => now,
    setIdle: (v: boolean) => (managerIdle = v),
    setManagerRunning: (v: boolean) => (managerRunning = v),
    ticking: () => ticker !== null,
  };
}

describe('RunController', () => {
  let r: Awaited<ReturnType<typeof repo>>;
  beforeEach(async () => {
    r = await repo();
  });

  it('starts on a new branch, briefs the manager and answers for the away user', async () => {
    const s = setup(r.root);
    await s.run.start({ goal: 'Add CSV export', plan: 'T1 coder: export\nT2 tester: tests', minutes: 120 });

    const info = s.run.info()!;
    expect(info).toMatchObject({ status: 'running', baseBranch: 'main', goal: 'Add CSV export' });
    expect(info.branch).toBe('floorlead/run-20261130-2200');
    expect((await r.git.branch()).trim()).toBe(info.branch);
    expect(s.told[0]).toMatch(
      /autonomous run has started[\s\S]*Goal: Add CSV export[\s\S]*T1 coder: export \/ T2/,
    );
    expect(s.told[0]).not.toMatch(/\n/);
    expect(s.awake).toEqual([true]);
    expect(s.ticking()).toBe(true);

    // Away: hiring goes ahead, risky actions are refused and listed.
    await expect(s.approvals.request('manager', 'Hire a coder?', undefined, 'hire')).resolves.toBe(true);
    await expect(
      s.approvals.request('coder-1', 'coder-1 wants to run Bash', 'npm i x', 'tool'),
    ).resolves.toBe(false);
    expect(s.run.info()!.forYou).toMatchObject([{ agentId: 'coder-1', what: 'coder-1 wants to run Bash' }]);
    expect(s.approvals.list()).toEqual([]);
  });

  it('runs without git too: in place, no branch, listing the files the workers changed', async () => {
    const plain = mkdtempSync(join(tmpdir(), 'fl-run-plain-'));
    const s = setup(plain);
    await s.run.start({ goal: 'g', plan: '', minutes: 60 });
    expect(s.run.info()).toMatchObject({ status: 'running', branch: '', baseBranch: '', files: [] });
    expect(s.told[0]).toMatch(/There is no git here: do not commit/);
    mkdirSync(join(plain, 'src'));
    writeFileSync(join(plain, 'src', 'a.ts'), '');
    writeFileSync(join(plain, 'src', 'b.ts'), '');
    // The hooks guess paths from commands; only real files in the project count.
    s.run.onFilesChanged(['src/a.ts', 'new', 'SilentlyContinue', '$Data/*', join(plain, 'src', 'b.ts')]);
    s.run.onFilesChanged(['src/a.ts', '../elsewhere.txt', 'src']);
    s.run.finish('done');
    expect(s.run.info()!.files).toEqual(['src/a.ts', 'src/b.ts']);
    expect(readFileSync(join(s.dir, 'REPORT.md'), 'utf8')).toMatch(
      /No git[\s\S]*## Files changed\n\n- src\/a\.ts\n- src\/b\.ts/,
    );
  });

  it('lists what the run branch changed when it ends', async () => {
    const r = await repo();
    const s = setup(r.root);
    await s.run.start({ goal: 'g', plan: '', minutes: 60 });
    mkdirSync(join(r.root, 'src'));
    writeFileSync(join(r.root, 'src', 'x.ts'), 'x\n');
    await r.git.run(['add', '.']);
    await r.git.run(['commit', '-q', '-m', 'feat: x']);
    s.run.onFilesChanged(['new', 'src/x.ts']);
    s.run.finish('done');
    await expect.poll(() => s.run.info()!.files, { timeout: 20_000 }).toEqual(['src/x.ts']);
    expect(readFileSync(join(s.dir, 'REPORT.md'), 'utf8')).toMatch(/## Files changed\n\n- src\/x\.ts\n\n/);
  });

  it('needs the manager to be started by the user first', async () => {
    const s = setup(r.root);
    s.setManagerRunning(false);
    await expect(s.run.start({ goal: 'g', plan: '', minutes: 60 })).rejects.toThrow(
      /Start the manager first/,
    );
    expect(s.run.info()).toBeNull();
  });

  it('refuses to start on a dirty working tree, or twice', async () => {
    writeFileSync(join(r.root, 'a.txt'), 'changed\n');
    await expect(setup(r.root).run.start({ goal: 'g', plan: '', minutes: 60 })).rejects.toThrow(
      /uncommitted/,
    );
    await r.git.run(['checkout', '--', 'a.txt']);
    const s = setup(r.root);
    await s.run.start({ goal: 'g', plan: '', minutes: 60 });
    await expect(s.run.start({ goal: 'g', plan: '', minutes: 60 })).rejects.toThrow(/already/);
    // Same minute again: the branch name gets a suffix.
    await r.git.run(['switch', 'main']);
    const s2 = setup(r.root);
    await s2.run.start({ goal: 'g', plan: '', minutes: 60 });
    expect(s2.run.info()!.branch).toBe('floorlead/run-20261130-2200-2');
  });

  it('keeps the manager going at each turn end, and finishes when it calls finish_run', async () => {
    const s = setup(r.root);
    await s.run.start({ goal: 'g', plan: '', minutes: 60 });
    s.run.noteActivity();
    expect(s.run.continuation()).toMatch(/Keep going: the user is away \(60 min left/);
    s.run.onCommit({ hash: 'abc1234', header: 'feat: one' });
    s.run.onTaskEnd(true, 1200, false);
    s.run.finish('R1 done, verified with pnpm test.');

    const info = s.run.info()!;
    expect(info).toMatchObject({
      status: 'done',
      tasksDone: 1,
      tokens: 1200,
      summary: 'R1 done, verified with pnpm test.',
    });
    expect(info.commits).toMatchObject([{ hash: 'abc1234', header: 'feat: one' }]);
    expect(s.run.continuation()).toBeNull();
    expect(s.awake).toEqual([true, false]);
    expect(s.ticking()).toBe(false);
    expect(s.notes).toEqual(['Run finished']);
    expect(readFileSync(join(s.dir, 'REPORT.md'), 'utf8')).toMatch(/abc1234[\s\S]*feat: one/);
  });

  it('stops when the manager keeps ending turns without doing anything', async () => {
    const s = setup(r.root);
    await s.run.start({ goal: 'g', plan: '', minutes: 60 });
    expect(s.run.continuation()).not.toBeNull();
    expect(s.run.continuation()).not.toBeNull();
    expect(s.run.continuation()).toBeNull();
    expect(s.run.info()).toMatchObject({
      status: 'tripped',
      reason: expect.stringMatching(/without doing anything/),
    });
  });

  it('trips after too many unfinished tasks in a row', async () => {
    const s = setup(r.root);
    await s.run.start({ goal: 'g', plan: '', minutes: 60 });
    for (let i = 0; i < 3; i++) s.run.onTaskEnd(false, 10, false);
    s.run.onTaskEnd(false, 10, true); // stopped by the user: does not count
    expect(s.run.info()!.status).toBe('running');
    s.run.onTaskEnd(false, 10, false);
    expect(s.run.info()).toMatchObject({ status: 'tripped', failuresInRow: 4 });
  });

  it('pauses below the usage limit and resumes on its own after the reset', async () => {
    const s = setup(r.root);
    await s.run.start({ goal: 'g', plan: '', minutes: 600 });
    const reset = s.now() + 60 * MIN;
    s.usage.update('claude', {
      status: 'allowed_warning',
      fiveHour: { utilization: 0.9, resetsAt: reset, status: 'allowed_warning' },
    });
    s.advance(MIN);
    expect(s.run.info()).toMatchObject({ status: 'paused', resumesAt: reset });
    expect(s.run.assignBlock()).toMatch(/paused for the account's usage limit/);
    expect(s.run.continuation()).toBeNull();
    expect(s.notes).toEqual(['Run paused']);

    s.usage.update('claude', {
      status: 'allowed',
      fiveHour: { utilization: 0.01, resetsAt: reset + 300 * MIN, status: 'allowed' },
    });
    s.advance(60 * MIN);
    expect(s.run.info()!.status).toBe('running');
    expect(s.run.assignBlock()).toBeNull();
    expect(s.told.at(-1)).toMatch(/usage limit has reset/);
  });

  it('winds down when the time box is over, then ends after the grace period', async () => {
    const s = setup(r.root);
    await s.run.start({ goal: 'g', plan: '', minutes: 30 });
    s.run.onTaskEnd(true, 1, false);
    s.setIdle(true);
    s.advance(31 * MIN);
    expect(s.run.info()!.status).toBe('finishing');
    expect(s.told.at(-1)).toMatch(/time box is over/);
    expect(s.run.assignBlock()).toMatch(/start no new tasks/);
    s.advance(15 * MIN);
    expect(s.run.info()).toMatchObject({ status: 'done', reason: 'The time box is over.' });
  });

  it('trips when nothing passes for too long', async () => {
    const s = setup(r.root);
    await s.run.start({ goal: 'g', plan: '', minutes: 600 });
    s.advance(46 * MIN);
    expect(s.run.info()).toMatchObject({ status: 'tripped', reason: expect.stringMatching(/45 minutes/) });
  });

  it('comes back as interrupted after a restart and resumes on its branch', async () => {
    const s = setup(r.root);
    await s.run.start({ goal: 'g', plan: '', minutes: 120 });
    s.run.onCommit({ hash: 'abc1234', header: 'feat: one' });
    const branch = s.run.info()!.branch;
    s.run.dispose();
    await r.git.run(['switch', 'main']);

    const again = setup(r.root, s.dir);
    expect(again.run.info()).toMatchObject({ status: 'interrupted', branch });
    expect(again.run.active).toBe(false);
    again.setManagerRunning(false);
    await again.run.resume();
    expect(again.run.info()!.status).toBe('running');
    expect((await r.git.branch()).trim()).toBe(branch);
    expect(again.told[0]).toMatch(/Already done: feat: one\. Do not redo it\./);
  });

  it('starts from the plan the manager proposed, with a short kickoff', async () => {
    const s = setup(r.root);
    s.run.propose('CSV export', 'Wave 1\n  T1 coder — x · files: a.ts · verify: `t`');
    expect(s.run.proposed()).toMatchObject({ goal: 'CSV export' });
    expect(s.notes).toEqual(['A plan is ready']);
    await s.run.acceptProposal(12 * 60);
    expect(s.run.proposed()).toBeNull();
    expect(s.run.info()).toMatchObject({ status: 'running', goal: 'CSV export' });
    expect(s.told[0]).toMatch(/approved the plan you proposed: start it now/);
    expect(s.told[0]).not.toMatch(/T1 coder/); // the manager wrote it; no need to send it back
    expect(() => s.run.propose('another', 'p')).toThrow(/already going/);
  });

  it('sends the plan back with the user’s note when they want changes', () => {
    const s = setup(r.root);
    s.run.propose('CSV export', 'plan');
    s.run.declineProposal('Use semicolons,\nnot commas.');
    expect(s.run.proposed()).toBeNull();
    expect(s.run.info()).toBeNull();
    expect(s.told[0]).toMatch(
      /wants changes to the plan\. They said: Use semicolons, \/ not commas\. Revise/,
    );
  });

  it('keeps a finished run’s report when it is closed, to open it again', async () => {
    const s = setup(r.root);
    await s.run.start({ goal: 'g', plan: '', minutes: 60 });
    s.run.stop();
    expect(s.run.info()).toMatchObject({ status: 'stopped' });
    s.run.closeReport();
    expect(s.run.info()).toMatchObject({ status: 'stopped', reportClosed: true });
    // Also after a restart.
    expect(setup(r.root, s.dir).run.info()).toMatchObject({ reportClosed: true });
    s.run.reopenReport();
    expect(s.run.info()?.reportClosed).toBeUndefined();
  });
});
