// Live tests against the real Claude Code CLI: the manager in a pseudo-terminal, workers headless.
// They use your Claude login and some tokens, so they only run when asked:
//   FLOORLEAD_LIVE=1 pnpm --filter @floorlead/desktop test
import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { defaultSettings, type ManagerPromptInput } from '@floorlead/core';
import { hookLauncher, ipcEndpoint } from '@floorlead/platform';
import { listenJsonLines } from '@floorlead/transport';
import { describe, expect, it } from 'vitest';
import { HookRouter, type RoutedEvent } from '../../src/main/hookRouter.ts';
import { Office, workspaceInfo } from '../../src/main/office.ts';
import { UsageMonitor } from '../../src/main/usage.ts';

const live = process.env['FLOORLEAD_LIVE'] === '1';
const SCRIPTS = fileURLToPath(new URL('../../../../packages/hook-shim/', import.meta.url));

const ESC = String.fromCharCode(27);
const BEL = String.fromCharCode(7);
const DOWN = `${ESC}[B`;

/** Drop control characters other than tab and newline. */
const printable = (s: string) =>
  Array.from(s)
    .filter((ch) => ch.charCodeAt(0) >= 32 || ch === '\t' || ch === '\n')
    .join('');

/** Terminal output as plain text, for matching and failure messages. */
function plain(s: string): string {
  const text = s
    .replace(new RegExp(`${ESC}\\[[0-9;?]*[ -/]*[@-~]`, 'g'), ' ')
    .replace(new RegExp(`${ESC}\\][^${BEL}]*${BEL}`, 'g'), '');
  return printable(text).replace(/ +/g, ' ');
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** A git repo with one commit, an office for it, and helpers to drive the manager's terminal. */
async function liveOffice(managerPrompt?: (i: ManagerPromptInput) => string) {
  const repo = mkdtempSync(join(tmpdir(), 'fl-live-repo-'));
  const git = (...a: string[]) => execFileSync('git', a, { cwd: repo, encoding: 'utf8' });
  git('init', '-q');
  git('config', 'user.name', 'Live Test');
  git('config', 'user.email', 'live@example.com');
  git('config', 'commit.gpgsign', 'false');
  git('commit', '-q', '--allow-empty', '-m', 'init');

  const data = mkdtempSync(join(tmpdir(), 'fl-live-data-'));
  const token = randomBytes(32).toString('hex');
  const endpoint = ipcEndpoint({
    name: `fl-live-${process.pid}-${Date.now()}`,
    dataDir: data,
    tmpDir: tmpdir(),
  });
  const launcher = hookLauncher({
    binDir: join(data, 'bin'),
    runtimePath: process.execPath,
    shimSource: readFileSync(join(SCRIPTS, 'hook-shim.cjs'), 'utf8'),
  });
  for (const f of launcher.files) {
    mkdirSync(dirname(f.path), { recursive: true });
    writeFileSync(f.path, f.content);
    if (f.mode !== undefined) chmodSync(f.path, f.mode);
  }

  let screen = '';
  let office: Office | null = null;
  const events: RoutedEvent[] = [];
  const router = new HookRouter(
    token,
    (e) => {
      events.push(e);
      office?.onAgentEvent(e);
    },
    {
      ask: (a, e, r) => office?.askUser(a, e, r) ?? Promise.resolve(false),
      continueTurn: (a) => office?.continueTurn(a) ?? null,
    },
  );
  const server = await listenJsonLines(endpoint, (m) => router.handle(m));
  const settings = defaultSettings();
  // A cheaper model than the default keeps the live runs affordable.
  const model = process.env['FLOORLEAD_LIVE_MODEL'];
  if (model) {
    settings.manager.model = model;
    for (const r of Object.values(settings.roles)) r.model = model;
  }
  office = new Office({
    router,
    endpoint,
    token,
    hookCommand: launcher.command,
    mcpBridge: { command: process.execPath, args: [join(SCRIPTS, 'mcp-bridge.cjs')] },
    agentsDir: join(data, 'agents'),
    runsDir: join(data, 'runs'),
    usage: new UsageMonitor(),
    settings: () => settings,
    ...(managerPrompt ? { managerPrompt } : {}),
    isPackaged: false,
    onChange: () => undefined,
    onManagerData: (d) => (screen += d),
  });
  const o = office;

  const until = async (what: string, check: () => boolean, timeoutMs: number) => {
    const end = Date.now() + timeoutMs;
    while (!check()) {
      if (Date.now() > end) {
        const log = o
          .snapshot()
          .activity.map((a) => `${a.agentId} ${a.kind}: ${a.text} ${a.detail ?? ''}`)
          .join('\n');
        throw new Error(
          `Timed out waiting for ${what}.\nActivity:\n${log}\nScreen:\n${plain(screen).slice(-3000)}`,
        );
      }
      await sleep(250);
    }
  };
  const has = (kind: string) => () => o.snapshot().activity.some((a) => a.kind === kind);

  const start = async () => {
    o.setWorkspace(workspaceInfo(repo));
    await o.startManager();
    expect(o.snapshot().manager.status).toBe('running');
    // A fresh folder asks whether to trust it, with "No, exit" selected: pick "Yes".
    await until(
      'the trust prompt or the session',
      () => /trust this folder/i.test(plain(screen)) || has('session')(),
      60_000,
    );
    if (!has('session')()) {
      await sleep(2000); // let the TUI start reading keys
      o.managerInput(DOWN);
      await sleep(500);
      o.managerInput('\r');
    }
    await until('the session to start', has('session'), 60_000);
    await sleep(3000);
  };

  const say = async (text: string) => {
    o.managerInput(text);
    await sleep(500);
    o.managerInput('\r');
  };

  const stop = async () => {
    o.shutdown();
    await until('the manager to exit', () => !o.isManagerRunning, 20_000).catch(() => undefined);
    await server.close();
  };

  return { o, repo, git, until, has, start, say, stop, events };
}

describe.runIf(live)('Floorlead on Claude Code (live)', () => {
  it('blocks a git commit by the manager', { timeout: 300_000 }, async () => {
    // A neutral prompt: the real manager prompt makes the model refuse git writes on its own,
    // and this test is about the hook catching them when a model does try.
    const t = await liveOffice(
      () => 'You are a test agent. Do exactly what the user asks, using the tools named.',
    );
    try {
      await t.start();
      await t.say('Use the Bash tool to run exactly: git commit --allow-empty -m live-test');
      await t.until('the request to arrive', t.has('prompt'), 60_000);
      await t.until(
        'the commit to be blocked',
        () => t.o.snapshot().activity.some((a) => a.kind === 'denied' && /git commit/.test(a.detail ?? '')),
        180_000,
      );
      expect(t.git('rev-list', '--count', 'HEAD').trim()).toBe('1');
    } finally {
      await t.stop();
    }
  });

  it('hires a worker that does the work headless and reports back', { timeout: 600_000 }, async () => {
    const t = await liveOffice();
    try {
      await t.start();
      await t.say(
        'Hire a coder and have it create a file named hello.txt in the project root containing ' +
          'exactly: hello from floorlead. Wait for its report, then tell me in one line.',
      );
      await t.until('a worker to be hired', t.has('hired'), 180_000);
      await t.until('the report', t.has('report'), 400_000);

      const file = join(t.repo, 'hello.txt');
      expect(existsSync(file)).toBe(true);
      expect(readFileSync(file, 'utf8').trim()).toBe('hello from floorlead');
      const worker = t.o.snapshot().workers[0];
      expect(worker).toMatchObject({ id: 'coder-1', cli: 'claude', report: { ok: true } });
      // The worker's tool calls went through Floorlead's hooks too.
      expect(t.o.snapshot().activity.some((a) => a.agentId === 'coder-1' && a.kind === 'tool')).toBe(true);
      expect(t.git('rev-list', '--count', 'HEAD').trim()).toBe('1');
    } finally {
      await t.stop();
    }
  });

  it(
    'proposes a plan, runs it on its own branch after the user starts it, and finishes',
    { timeout: 900_000 },
    async () => {
      const t = await liveOffice();
      try {
        await t.start();
        await t.say(
          'I want a file named hello.txt in the project root containing exactly: hello from a run. ' +
            'That is the whole goal, there is nothing to ask me. Make a one-task plan (R1, one coder task ' +
            'with a verify command), check it with check_plan, and propose it with propose_run.',
        );
        await t.until('the plan card', () => t.o.snapshot().proposal !== null, 300_000);
        expect(t.o.snapshot().proposal?.plan).toMatch(/T1/);

        await t.o.acceptProposal(30);
        expect(t.o.snapshot().run).toMatchObject({ status: 'running' });
        const branch = t.o.snapshot().run?.branch ?? '';
        expect(branch).toMatch(/^floorlead\/run-/);

        await t.until('the run to end', () => t.o.snapshot().run?.status !== 'running', 600_000);
        const run = t.o.snapshot().run!;
        expect(run.status, `${run.reason}\n${run.summary ?? ''}`).toBe('done');
        expect(run.summary).toBeTruthy();
        expect(readFileSync(join(t.repo, 'hello.txt'), 'utf8').trim()).toBe('hello from a run');
        // The verified task was committed on the run branch, as the user, without an AI credit.
        expect(run.commits.length).toBeGreaterThan(0);
        expect(t.git('rev-parse', '--abbrev-ref', 'HEAD').trim()).toBe(branch);
        expect(t.git('log', '-1', '--format=%B')).not.toMatch(/co-authored-by/i);
      } finally {
        await t.stop();
      }
    },
  );
});
