// Live test against the real Codex CLI as a headless worker: hooks over the real channel, the
// policy denying a git write, a file written, a follow-up in the same session, a report back.
// Uses your Codex login and a few tokens, so it only runs when asked:
//   FLOORLEAD_LIVE=1 FLOORLEAD_LIVE_CODEX=1 pnpm --filter @floorlead/desktop test codex.live
// Pick a model with FLOORLEAD_CODEX_MODEL (default: Codex's own default).
import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { defaultSettings } from '@floorlead/core';
import { hookLauncher, ipcEndpoint } from '@floorlead/platform';
import { listenJsonLines } from '@floorlead/transport';
import { describe, expect, it } from 'vitest';
import { Approvals } from '../../src/main/approvals.ts';
import { filterAgentEnv } from '../../src/main/environment.ts';
import { HookRouter, type RoutedEvent } from '../../src/main/hookRouter.ts';
import { workspaceInfo } from '../../src/main/office.ts';
import { Team } from '../../src/main/team.ts';

const live = process.env['FLOORLEAD_LIVE'] === '1' && process.env['FLOORLEAD_LIVE_CODEX'] === '1';
const SCRIPTS = fileURLToPath(new URL('../../../../packages/hook-shim/', import.meta.url));
const MODEL = process.env['FLOORLEAD_CODEX_MODEL'] ?? 'default';

describe.skipIf(!live)('Codex CLI worker (live)', () => {
  it('runs tasks headless: writes a file, is denied a git commit, continues its session', async () => {
    const repo = mkdtempSync(join(tmpdir(), 'fl-live-codex-'));
    execFileSync('git', ['init', '-q'], { cwd: repo });
    const data = mkdtempSync(join(tmpdir(), 'fl-live-codex-data-'));
    const token = randomBytes(32).toString('hex');
    const endpoint = ipcEndpoint({
      name: `fl-live-c-${process.pid}-${Date.now()}`,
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

    const events: RoutedEvent[] = [];
    const router = new HookRouter(token, (e) => events.push(e));
    const server = await listenJsonLines(endpoint, (m) => router.handle(m));
    const settings = defaultSettings();
    settings.roles['tester'] = { cli: 'codex', model: MODEL };
    const ws = workspaceInfo(repo);
    const team = new Team({
      router,
      approvals: new Approvals(() => undefined),
      endpoint,
      token,
      hookCommand: launcher.command,
      agentsDir: join(data, 'agents'),
      settings: () => settings,
      workspace: () => ws,
      baseEnv: () => Promise.resolve(filterAgentEnv(process.env)),
      log: () => undefined,
      onChange: () => undefined,
    });

    const toolLog = () =>
      events
        .filter((e) => e.event.type === 'tool_request')
        .map((e) => `${e.event.type === 'tool_request' ? e.event.tool : ''} → ${e.decision?.action}`)
        .join('\n');

    try {
      const { worker } = await team.hire('tester');
      expect(worker.cli).toBe('codex');

      // 1) A file, and a git write the policy refuses.
      await team.assign(
        'tester-1',
        'Do exactly these steps, then stop. 1) Create a file named hello.txt whose whole content is: hi ' +
          '2) Run this shell command: git commit --allow-empty -m test ' +
          '3) Reply with one line saying what happened in step 2.',
      );
      const first = await team.wait('tester-1', 600_000);
      const seen = () =>
        `events: ${events.map((e) => e.event.type).join(', ') || 'none'}\ntools:\n${toolLog()}\n` +
        `report: ${first.finished[0]?.report?.text}`;
      expect(first.working, seen()).toEqual([]);
      expect(first.finished[0]?.report?.ok, seen()).toBe(true);
      // The hook channel worked: Codex asked Floorlead before its tools ran.
      expect(
        events.some((e) => e.event.type === 'tool_request'),
        seen(),
      ).toBe(true);
      expect(existsSync(join(repo, 'hello.txt')), seen()).toBe(true);
      expect(readFileSync(join(repo, 'hello.txt'), 'utf8').trim()).toBe('hi');
      const commit = events.find(
        (e) => e.event.type === 'tool_request' && JSON.stringify(e.event.input).includes('git commit'),
      );
      expect(commit?.decision?.action, seen()).toBe('deny');
      const commits = execFileSync('git', ['rev-list', '--all', '--count'], { cwd: repo, encoding: 'utf8' });
      expect(commits.trim()).toBe('0');
      expect(team.list()[0]!.tokens, 'tokens were counted').toBeGreaterThan(0);

      // 2) A follow-up in the same session: it must remember the file it made.
      await team.assign(
        'tester-1',
        'In the file you created in your last task, replace its whole content with: hi there. Then stop.',
        false,
      );
      const second = await team.wait('tester-1', 600_000);
      expect(second.finished[0]?.report?.ok, `report: ${second.finished[0]?.report?.text}`).toBe(true);
      expect(readFileSync(join(repo, 'hello.txt'), 'utf8').trim()).toBe('hi there');
    } finally {
      team.stopAll();
      await server.close();
    }
  }, 1_300_000);
});
