import { existsSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { defaultSettings, type Settings } from '@floorlead/core';
import { currentOs } from '@floorlead/platform';
import { describe, expect, it } from 'vitest';
import { Approvals } from '../src/main/approvals.ts';
import { HookRouter } from '../src/main/hookRouter.ts';
import { ManagerTools } from '../src/main/managerTools.ts';
import { workspaceInfo } from '../src/main/office.ts';
import { finishGate, isInside, Team, TeamError, type TeamDeps } from '../src/main/team.ts';
import { UsageMonitor } from '../src/main/usage.ts';

const FAKE = fileURLToPath(new URL('./fixtures/fake-cli.cjs', import.meta.url));

function setup(change: (s: Settings) => void = () => undefined, extra: Partial<TeamDeps> = {}) {
  const settings = defaultSettings();
  change(settings);
  const ws = workspaceInfo(mkdtempSync(join(tmpdir(), 'fl-team-ws-')));
  const router = new HookRouter('t'.repeat(64), () => undefined);
  const approvals = new Approvals(() => undefined);
  const team = new Team({
    router,
    approvals,
    endpoint: 'unused',
    token: 't'.repeat(64),
    hookCommand: 'hook',
    agentsDir: mkdtempSync(join(tmpdir(), 'fl-team-agents-')),
    settings: () => settings,
    workspace: () => ws,
    baseEnv: () => Promise.resolve({ ...(process.env as Record<string, string>) }),
    launcher: () => ({ executable: process.execPath, prefixArgs: [FAKE] }),
    log: () => undefined,
    onChange: () => undefined,
    ...extra,
  });
  return { team, approvals, ws, router, tools: new ManagerTools(team, 'manager') };
}

async function until(check: () => boolean): Promise<void> {
  const end = Date.now() + 5000;
  while (!check()) {
    if (Date.now() > end) throw new Error('timed out');
    await new Promise((r) => setTimeout(r, 10));
  }
}

describe('Team', () => {
  it('hires on the role default, or on a fallback when that CLI is missing', async () => {
    const { team } = setup();
    expect((await team.hire('coder')).worker).toMatchObject({ id: 'coder-1', cli: 'claude', status: 'idle' });
    // The artist runs on its default, Codex.
    expect(await team.hire('artist')).toEqual({
      worker: expect.objectContaining({ id: 'artist-1', cli: 'codex' }),
    });
    expect((await team.hire('coder')).worker.id).toBe('coder-2');
    const roles = await team.roles();
    expect(roles.find((r) => r.role === 'reviewer')).toEqual(expect.objectContaining({ cli: 'gemini' }));
    expect(roles.find((r) => r.role === 'reviewer')?.fallbackFrom).toBeUndefined();

    // Without Codex on this computer, its roles fall back to the next CLI.
    const noCodex = setup(() => undefined, {
      launcher: (a) => (a.id === 'codex' ? null : { executable: process.execPath, prefixArgs: [FAKE] }),
    });
    expect(await noCodex.team.hire('artist')).toMatchObject({
      worker: { id: 'artist-1', cli: 'claude' },
      fallbackFrom: 'codex',
    });
    expect((await noCodex.team.roles()).find((r) => r.role === 'tester')).toMatchObject({
      cli: 'claude',
      fallbackFrom: 'codex',
    });
  });

  it('runs tasks headless in the workspace, keeps the session and returns reports once', async () => {
    const { team, ws } = setup();
    await team.hire('coder');
    expect((await team.assign('coder-1', 'write hello.txt')).status).toBe('working');
    await expect(team.assign('coder-1', 'again')).rejects.toThrow(/still working/);

    const first = await team.wait('coder-1', 10_000);
    expect(first.working).toEqual([]);
    expect(first.finished[0]?.report).toMatchObject({
      ok: true,
      text: expect.stringMatching(/^new .*write hello/),
    });
    expect(existsSync(join(ws.path, 'hello.txt'))).toBe(true);
    expect((await team.wait(undefined, 10)).finished).toEqual([]); // already read

    await team.assign('coder-1', 'follow up');
    const second = await team.wait(undefined, 10_000);
    expect(second.finished[0]?.report?.text).toMatch(/^resumed .*follow up/);
    expect(team.list()[0]).toMatchObject({ tasksDone: 2, costUsd: 0.5 });

    await team.assign('coder-1', 'unrelated', true);
    expect((await team.wait(undefined, 10_000)).finished[0]?.report?.text).toMatch(/^new .*unrelated/);
  });

  it('returns early with who is still working, and dismissing stops the run', async () => {
    const { team } = setup();
    await team.hire('coder');
    await team.assign('coder-1', 'sleep');
    const r = await team.wait(undefined, 300);
    expect(r.working.map((w) => w.id)).toEqual(['coder-1']);
    team.dismiss('coder-1');
    expect(team.list()).toEqual([]);
    expect(() => team.report('coder-1')).toThrow(TeamError);
  });

  it('reports a run that ends without a result', async () => {
    const { team } = setup();
    await team.hire('tester');
    await team.assign('tester-1', 'crash');
    const r = await team.wait('tester-1', 10_000);
    expect(r.finished[0]?.report).toMatchObject({
      ok: false,
      text: expect.stringMatching(/without a report.*boom/s),
    });
  });

  it('enforces the worker limit and the daily budget', async () => {
    const { team } = setup((s) => {
      s.limits.maxWorkers = 1;
      s.limits.dailyBudgetUsd = 0.2;
    });
    await team.hire('coder');
    await expect(team.hire('writer')).rejects.toThrow(/team is full/);
    await team.assign('coder-1', 'one');
    await team.wait('coder-1', 10_000);
    await expect(team.assign('coder-1', 'two')).rejects.toThrow(/budget/);
  });

  it('hires only roles from the catalog, and hires waiting for approval count against the limit', async () => {
    const { team, approvals } = setup((s) => {
      s.limits.maxWorkers = 1;
      s.limits.hiring = 'ask';
    });
    await expect(team.hire('wizard')).rejects.toThrow(/no "wizard" role[\s\S]*coder/);
    const first = team.hire('coder');
    await until(() => approvals.list().length === 1);
    await expect(team.hire('writer')).rejects.toThrow(/team is full/);
    approvals.answer(approvals.list()[0]!.id, true);
    await expect(first).resolves.toMatchObject({ worker: { id: 'coder-1' } });
  });

  it('locks a file to the worker changing it until its task ends', async () => {
    const { team, router } = setup();
    await team.hire('coder');
    await team.hire('coder');
    await team.assign('coder-1', 'sleep');
    await team.assign('coder-2', 'sleep');
    const edit = (agentId: string, file_path: string) =>
      router.handle({
        v: 1,
        token: 't'.repeat(64),
        agentId,
        cli: 'claude',
        payload: { hook_event_name: 'PreToolUse', tool_name: 'Edit', tool_input: { file_path } },
      });
    const decision = (reply: unknown) =>
      JSON.parse((reply as { stdout: string }).stdout).hookSpecificOutput as {
        permissionDecision: string;
        permissionDecisionReason?: string;
      };
    expect(decision(await edit('coder-1', 'src/a.ts')).permissionDecision).toBe('allow');
    expect(decision(await edit('coder-2', 'src/b.ts')).permissionDecision).toBe('allow');
    const blocked = decision(await edit('coder-2', 'src/a.ts'));
    expect(blocked).toMatchObject({ permissionDecision: 'deny' });
    expect(blocked.permissionDecisionReason).toMatch(/being changed by coder-1/);
    team.dismiss('coder-1');
    expect(decision(await edit('coder-2', 'src/a.ts')).permissionDecision).toBe('allow');
    team.dismiss('coder-2');
  });

  it('refuses a call repeated in a row, then the breaker stops the task and tells the manager', async () => {
    const log: string[] = [];
    const { team, router } = setup(() => undefined, {
      log: (_id, kind, text) => log.push(`${kind}: ${text}`),
    });
    await team.hire('coder');
    await team.assign('coder-1', 'sleep');
    const run = () =>
      router.handle({
        v: 1,
        token: 't'.repeat(64),
        agentId: 'coder-1',
        cli: 'claude',
        payload: { hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: 'npm test' } },
      });
    const decision = (reply: unknown) =>
      JSON.parse((reply as { stdout: string }).stdout).hookSpecificOutput as {
        permissionDecision: string;
        permissionDecisionReason?: string;
      };
    expect(decision(await run()).permissionDecision).toBe('allow');
    expect(decision(await run()).permissionDecision).toBe('allow');
    const nudge = decision(await run());
    expect(nudge.permissionDecision).toBe('deny');
    expect(nudge.permissionDecisionReason).toMatch(/same Bash call.*Try a different approach/);
    await run();
    expect(decision(await run()).permissionDecision).toBe('deny');

    const r = await team.wait('coder-1', 10_000);
    expect(r.finished[0]?.report).toMatchObject({ ok: false });
    expect(r.finished[0]?.report?.text).toMatch(
      /circuit breaker stopped this task: .*going round in circles/,
    );
    expect(log).toContain('breaker: Stopped by the circuit breaker');
    expect(log).toContain('breaker: Refused a repeated Bash call');
  });

  it('stops a task whose tool calls keep failing', async () => {
    const { team } = setup();
    await team.hire('coder');
    await team.assign('coder-1', 'fail');
    const r = await team.wait('coder-1', 10_000);
    expect(r.finished[0]?.report?.text).toMatch(/8 tool calls in a row failed/);
    expect(team.list()[0]).toMatchObject({ status: 'idle', tasksDone: 0 });
  });

  it('gives a worker no new task past the token cap', async () => {
    const { team } = setup((s) => (s.limits.workerTokenCap = 300));
    await team.hire('coder');
    await team.assign('coder-1', 'one');
    await team.wait('coder-1', 10_000);
    await expect(team.assign('coder-1', 'two')).rejects.toThrow(
      /used 400 tokens, past the user's cap of 300/,
    );
  });

  it('proposes a run only with a plan that passes the check', async () => {
    const { team } = setup();
    const proposed: string[] = [];
    let active = false;
    const tools = new ManagerTools(team, 'manager', undefined, undefined, {
      active: () => active,
      propose: (goal) => proposed.push(goal),
      noteForUser: () => undefined,
      finish: () => undefined,
    });
    expect(tools.list('manager').map((t) => t.name)).toContain('propose_run');
    const bad = await tools.call('manager', 'propose_run', {
      goal: 'g',
      plan: 'R1 x\nWave 1\n  T1 coder — a · files: a.ts',
    });
    expect(bad).toMatchObject({
      isError: true,
      text: expect.stringMatching(/Fix the plan first[\s\S]*R1 is not covered/),
    });
    const good = await tools.call('manager', 'propose_run', {
      goal: 'g',
      plan: 'R1 x\nWave 1\n  T1 coder — a · files: a.ts · verify: `t` · R1',
    });
    expect(good).toMatchObject({ isError: false, text: expect.stringMatching(/End your turn now/) });
    expect(proposed).toEqual(['g']);
    active = true;
    expect((await tools.call('manager', 'propose_run', { goal: 'g', plan: 'p' })).text).toMatch(
      /already going/,
    );
  });

  it('notes what a "done" report lacks (finish gate)', () => {
    const done = (text: string) => ({ ok: true, text });
    expect(finishGate('coder', done('Result: done\nVerified: `pnpm test` → 12 passed'), 2)).toEqual([]);
    expect(finishGate('coder', done('Result: done'), 0)).toEqual([
      'It said it is done but changed no files.',
      'Its report says nothing about verification.',
    ]);
    expect(finishGate('reviewer', done('Result: APPROVE\nVerified: read the diff'), 0)).toEqual([]);
    expect(finishGate('coder', { ok: false, text: '' }, 0)).toEqual(['It left no report.']);
  });

  it('counts tokens, reports the account usage and stops assigning at the limit', async () => {
    const usage = new UsageMonitor();
    const { team } = setup(() => undefined, { usage });
    await team.hire('coder');
    await team.assign('coder-1', 'one');
    await team.wait('coder-1', 10_000);
    expect(team.list()[0]).toMatchObject({ tokens: 400, tasksDone: 1 });
    expect(usage.snapshot()['claude']).toMatchObject({ status: 'allowed', fiveHour: { utilization: 0.3 } });

    await team.assign('coder-1', 'limit');
    await team.wait('coder-1', 10_000);
    expect(usage.limitedUntil('claude')).toBeGreaterThan(Date.now());
    expect(usage.limitedUntil('gemini')).toBeNull();
    await expect(team.assign('coder-1', 'two')).rejects.toThrow(
      /runs on claude, which is at its usage limit/,
    );
    // Hiring skips a provider at its limit and falls back to the next CLI.
    const next = await team.hire('coder');
    expect(next).toMatchObject({ fallbackFrom: 'claude' });
    expect(next.worker.cli).not.toBe('claude');
  });

  it('asks the user before hiring when the settings say so', async () => {
    const { team, approvals } = setup((s) => {
      s.limits.hiring = 'ask';
    });
    const hiring = team.hire('coder');
    await until(() => approvals.list().length === 1);
    expect(approvals.list()[0]).toMatchObject({ agentId: 'manager', title: 'Hire a coder?' });
    approvals.answer(approvals.list()[0]?.id ?? '', false);
    await expect(hiring).rejects.toThrow(/did not approve/);
  });

  it('follows the CLI override setting', async () => {
    const forbidden = setup((s) => {
      s.limits.modelOverride = 'forbidden';
    });
    await expect(forbidden.team.hire('coder', 'codex')).rejects.toThrow(/does not allow/);
    const allowed = setup((s) => {
      s.limits.modelOverride = 'allowed';
    });
    expect((await allowed.team.hire('coder', 'codex')).worker.cli).toBe('codex');
  });
});

describe('ManagerTools', () => {
  it('runs a hire → assign → wait round in plain text', async () => {
    const { tools } = setup();
    expect(tools.list('manager').map((t) => t.name)).toEqual([
      'list_roles',
      'hire',
      'assign',
      'wait',
      'list_workers',
      'read_report',
      'check_plan',
      'dismiss',
    ]);
    expect(tools.list('coder-1')).toEqual([]);
    expect(
      (await tools.call('manager', 'check_plan', { plan: 'R1 x\nWave 1\n  T1 coder — a · files: a.ts' }))
        .text,
    ).toMatch(/R1 is not covered[\s\S]*T1 has no verify command/);
    // Without a committer (or with commits off) there is no commit tool.
    expect(tools.list('manager').map((t) => t.name)).not.toContain('commit');
    expect(
      (await tools.call('manager', 'commit', { type: 'feat', subject: 'x', files: ['a'] })).isError,
    ).toBe(true);
    expect((await tools.call('manager', 'list_roles', {})).text).toMatch(/- coder: .*Runs on claude/);
    expect(await tools.call('manager', 'hire', { role: 'coder' })).toEqual({
      text: 'Hired coder-1 (coder) on claude.',
      isError: false,
    });
    expect((await tools.call('manager', 'assign', { worker: 'coder-1', task: 'do it' })).text).toMatch(
      /started/,
    );
    const waited = await tools.call('manager', 'wait', { timeout_seconds: 10 });
    expect(waited.text).toMatch(/## coder-1 — finished\nnew .*do it/);
    expect((await tools.call('manager', 'list_workers', {})).text).toMatch(
      /coder-1 \(coder, claude\): idle, \$0\.25/,
    );
  });

  it('turns mistakes into tool errors the model can read', async () => {
    const { tools } = setup();
    expect(await tools.call('manager', 'assign', { worker: 'nobody', task: 'x' })).toMatchObject({
      isError: true,
      text: expect.stringMatching(/no worker "nobody".*Nobody is hired/),
    });
    expect(await tools.call('manager', 'hire', {})).toMatchObject({
      isError: true,
      text: expect.stringMatching(/Invalid arguments/),
    });
    expect(await tools.call('manager', 'explode', {})).toMatchObject({ isError: true });
    expect(await tools.call('coder-1', 'hire', { role: 'coder' })).toMatchObject({ isError: true });
    expect(await tools.call('manager', 'hire', { role: 'Bad Role' })).toMatchObject({ isError: true });
  });
});

describe('isInside', () => {
  const root = join(tmpdir(), 'ws');
  it.each([
    ['src/a.ts', true],
    [join(root, 'b', 'c.ts'), true],
    [root, true],
    ['..foo/x', true],
    ['../other/x', false],
    [join(tmpdir(), 'elsewhere.txt'), false],
  ])('%s → %s', (p, inside) => expect(isInside(root, p)).toBe(inside));

  it('reads Git Bash paths (/c/Users/…) on Windows only', () => {
    const win = 'C:\\Users\\me\\tidy';
    const inside = (p: string, windows: boolean) => isInside(windows ? win : '/home/me/tidy', p, windows);
    if (currentOs() === 'windows') {
      expect(inside('/c/Users/me/tidy/src/a.cs', true)).toBe(true);
      expect(inside('/c/Users/me/other/a.cs', true)).toBe(false);
    }
    expect(inside('/c/Users/me/tidy/a.cs', false)).toBe(false);
  });
});
