import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { defaultSettings } from '@floorlead/core';
import { describe, expect, it } from 'vitest';
import { HookRouter } from '../src/main/hookRouter.ts';
import type { ManagerTools } from '../src/main/managerTools.ts';
import { Offices, splitAgentKey } from '../src/main/offices.ts';
import { UsageMonitor } from '../src/main/usage.ts';

const folder = (name: string) => mkdtempSync(join(tmpdir(), `fl-${name}-`));

function setup() {
  const router = new HookRouter('t'.repeat(64), () => undefined);
  const data: Array<[string, string]> = [];
  let changes = 0;
  const offices = new Offices({
    router,
    endpoint: 'unused',
    token: 't'.repeat(64),
    hookCommand: 'hook',
    mcpBridge: { command: 'node', args: [] },
    agentsDir: folder('agents'),
    settings: defaultSettings,
    isPackaged: false,
    onChange: () => changes++,
    onManagerData: (id, d) => data.push([id, d]),
  });
  return { offices, changes: () => changes };
}

describe('splitAgentKey', () => {
  it('splits office agents and rejects anything else', () => {
    expect(splitAgentKey('o1/manager')).toEqual({ officeId: 'o1', agentId: 'manager' });
    expect(splitAgentKey('o12/coder-3')).toEqual({ officeId: 'o12', agentId: 'coder-3' });
    expect(splitAgentKey('manager')).toBeNull();
    expect(splitAgentKey('/manager')).toBeNull();
    expect(splitAgentKey('o1/')).toBeNull();
  });
});

describe('Set up git', () => {
  it('puts a plain folder under git: .gitignore for build output, a first commit as the user', async () => {
    const { offices } = setup();
    const ws = folder('plain');
    writeFileSync(join(ws, 'index.js'), 'console.log(1)\n');
    mkdirSync(join(ws, 'node_modules', 'x'), { recursive: true });
    writeFileSync(join(ws, 'node_modules', 'x', 'big.js'), '//\n');
    const id = offices.open(ws);
    const office = offices.get(id)!;
    expect(office.snapshot().workspace?.isGitRepo).toBe(false);

    const globalConfig = join(folder('gitcfg'), '.gitconfig');
    writeFileSync(
      globalConfig,
      '[user]\n\tname = Set Up\n\temail = setup@example.com\n[commit]\n\tgpgsign = false\n',
    );
    const before = process.env['GIT_CONFIG_GLOBAL'];
    process.env['GIT_CONFIG_GLOBAL'] = globalConfig;
    try {
      await office.initGit();
      await expect(office.initGit()).rejects.toThrow(/already a git repository/);
    } finally {
      if (before === undefined) delete process.env['GIT_CONFIG_GLOBAL'];
      else process.env['GIT_CONFIG_GLOBAL'] = before;
    }
    expect(office.snapshot().workspace?.isGitRepo).toBe(true);
    const git = (...a: string[]) => execFileSync('git', a, { cwd: ws, encoding: 'utf8' }).trim();
    expect(git('log', '--format=%an|%s')).toBe('Set Up|chore: start tracking with git');
    expect(git('ls-files').split('\n').sort()).toEqual(['.gitignore', 'index.js']);
  });
});

describe('Offices', () => {
  it('starts the manager of the office on screen, once switched on, unless the user stopped it', () => {
    const { offices } = setup();
    const a = offices.open(folder('a'));
    const b = offices.open(folder('b'));
    const starts: string[] = [];
    for (const id of [a, b]) {
      const o = offices.get(id)!;
      o.startManager = () => {
        starts.push(id);
        return Promise.resolve();
      };
    }
    expect(starts).toEqual([]); // reopening the last session starts nothing
    offices.enableAutoStart();
    expect(starts).toEqual([b]); // only the office on screen
    offices.select(a);
    expect(starts).toEqual([b, a]);
    offices.stopManager(b);
    offices.select(b);
    expect(starts).toEqual([b, a]); // the user stopped it: it stays stopped
    void offices.startManager(b);
    expect(starts).toEqual([b, a, b]);
  });

  it('opens one office per folder and switches to an open one instead of opening it twice', () => {
    const { offices } = setup();
    const a = folder('a');
    const b = folder('b');
    const idA = offices.open(a);
    const idB = offices.open(b);
    expect(idA).not.toBe(idB);
    expect(offices.activeId).toBe(idB);
    expect(offices.open(a)).toBe(idA);
    expect(offices.activeId).toBe(idA);
    expect(offices.paths()).toEqual([a, b]);
    expect(offices.snapshot().offices.map((o) => [o.id, o.workspace?.path])).toEqual([
      [idA, a],
      [idB, b],
    ]);
  });

  it('closes an office and puts the next tab on screen', () => {
    const { offices } = setup();
    const ids = [folder('a'), folder('b'), folder('c')].map((p) => offices.open(p));
    offices.select(ids[1]!);
    offices.close(ids[1]!);
    expect(offices.activeId).toBe(ids[2]);
    offices.close(ids[2]!);
    expect(offices.activeId).toBe(ids[0]);
    offices.close(ids[0]!);
    expect(offices.activeId).toBeNull();
    expect(offices.snapshot().offices).toEqual([]);
  });

  it('routes agent events and approvals to the office the agent belongs to', async () => {
    const { offices } = setup();
    const a = offices.open(folder('a'));
    const b = offices.open(folder('b'));
    offices.onAgentEvent({ agentId: `${b}/coder-1`, event: { type: 'notification', message: 'hello' } });
    offices.onAgentEvent({ agentId: 'o99/manager', event: { type: 'notification', message: 'lost' } });
    const activity = (id: string) => offices.get(id)!.snapshot().activity;
    expect(activity(a)).toEqual([]);
    expect(activity(b)).toMatchObject([{ agentId: 'coder-1', kind: 'notification', text: 'hello' }]);

    const asked = offices.askUser(
      `${a}/coder-1`,
      { type: 'tool_request', tool: 'Bash', toolClass: 'shell', input: { command: 'npm i' } },
      'installs packages',
    );
    const card = offices.get(a)!.snapshot().approvals[0]!;
    expect(card).toMatchObject({ agentId: 'coder-1' });
    expect(offices.get(b)!.snapshot().approvals).toEqual([]);
    offices.get(a)!.answerApproval(card.id, true);
    await expect(asked).resolves.toBe(true);
    await expect(offices.askUser('o99/coder-1', { type: 'turn_end' }, 'x')).resolves.toBe(false);
  });
});

describe('the task board', () => {
  it('shows the proposed plan and follows its tasks as workers take and finish them', async () => {
    const fake = fileURLToPath(new URL('./fixtures/fake-cli.cjs', import.meta.url));
    const offices = new Offices({
      router: new HookRouter('t'.repeat(64), () => undefined),
      endpoint: 'unused',
      token: 't'.repeat(64),
      hookCommand: 'hook',
      mcpBridge: { command: 'node', args: [] },
      agentsDir: folder('agents'),
      settings: defaultSettings,
      isPackaged: false,
      runsDir: folder('runs'),
      usage: new UsageMonitor(),
      workerLauncher: () => ({ executable: process.execPath, prefixArgs: [fake] }),
      onChange: () => undefined,
      onManagerData: () => undefined,
    });
    const office = offices.get(offices.open(folder('board')))!;
    expect(office.snapshot().board).toBeNull();

    const tools = (office as unknown as { tools: ManagerTools }).tools;
    const plan =
      'R1 export\nWave 1\n  T1 coder — add the CSV writer · files: a.ts · verify: `t` · R1\n' +
      '  T2 tester — test it · files: a.test.ts · verify: `t` · R1';
    const proposed = await tools.call(office.agentKey('manager'), 'propose_run', {
      goal: 'CSV export',
      plan,
    });
    expect(proposed.isError).toBe(false);
    expect(office.snapshot().board).toEqual({
      goal: 'CSV export',
      tasks: [
        { id: 'T1', role: 'coder', title: 'add the CSV writer', wave: 1, status: 'todo' },
        { id: 'T2', role: 'tester', title: 'test it', wave: 1, status: 'todo' },
      ],
    });

    await office.team.hire('coder');
    await office.team.assign('coder-1', 'one', true, 't1');
    expect(office.snapshot().board?.tasks[0]).toMatchObject({ status: 'doing', worker: 'coder-1' });
    await office.team.wait('coder-1', 10_000);
    expect(office.snapshot().board?.tasks[0]).toMatchObject({ status: 'done', worker: 'coder-1' });
    expect(office.snapshot().board?.tasks[1]).toMatchObject({ status: 'todo' });
    office.team.stopAll();
  });
});

describe('scheduled runs', () => {
  it('opens the project at the time, and the plan the manager proposes starts by itself', async () => {
    const ws = folder('nightly');
    const settings = defaultSettings();
    settings.manager = { cli: 'no-such-cli', model: 'default' }; // no real manager in a test
    settings.schedules = [
      { id: 's1', workspace: ws, goal: 'Triage issues', time: '02:00', days: [1], hours: 2, enabled: true },
    ];
    const offices = new Offices({
      router: new HookRouter('t'.repeat(64), () => undefined),
      endpoint: 'unused',
      token: 't'.repeat(64),
      hookCommand: 'hook',
      mcpBridge: { command: 'node', args: [] },
      agentsDir: folder('agents'),
      settings: () => settings,
      isPackaged: false,
      runsDir: folder('runs'),
      usage: new UsageMonitor(),
      onChange: () => undefined,
      onManagerData: () => undefined,
    });
    const monday2am = new Date(2026, 10, 30, 2, 5);
    offices.checkSchedules(new Date(2026, 10, 30, 1, 0));
    expect(offices.paths()).toEqual([]);
    offices.checkSchedules(monday2am);
    expect(offices.paths()).toHaveLength(1);
    const office = offices.get(offices.snapshot().offices[0]!.id)!;
    await new Promise((r) => setTimeout(r, 50));
    expect(office.snapshot().activity.map((a) => a.text)).toContain('Scheduled run (02:00): planning');

    const tools = (office as unknown as { tools: ManagerTools }).tools;
    const plan = 'R1 triage\nWave 1\n  T1 coder — triage · files: a.ts · verify: `t` · R1';
    await tools.call(office.agentKey('manager'), 'propose_run', { goal: 'Triage issues', plan });
    await new Promise((r) => setTimeout(r, 200));
    // Nobody pressed Start: the plan was started at once. (It needs a running manager to go on,
    // which a test does not have; the app's manager is running by then.)
    const log = office.snapshot().activity.map((a) => `${a.text} ${a.detail ?? ''}`);
    expect(log.at(-1)).toMatch(/^The scheduled run did not start .*Start the manager first/);

    // Once a day: the same morning does not fire it again.
    offices.checkSchedules(new Date(2026, 10, 30, 2, 10));
    expect(office.snapshot().activity.filter((a) => a.text.startsWith('Scheduled run')).length).toBe(1);
    office.team.stopAll();
  });
});
