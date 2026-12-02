// Live test against the real Gemini CLI as a headless worker: hooks over the real channel, the
// policy denying a git write, a file written, a report back. Uses your Gemini login and a few
// tokens, so it only runs when asked:
//   FLOORLEAD_LIVE=1 FLOORLEAD_LIVE_GEMINI=1 pnpm --filter @floorlead/desktop test gemini.live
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

const live = process.env['FLOORLEAD_LIVE'] === '1' && process.env['FLOORLEAD_LIVE_GEMINI'] === '1';
const SCRIPTS = fileURLToPath(new URL('../../../../packages/hook-shim/', import.meta.url));
const MODEL = process.env['FLOORLEAD_GEMINI_MODEL'] ?? 'gemini-3.8-flash';

describe.skipIf(!live)('Gemini CLI worker (live)', () => {
  it('runs a task headless: writes a file, is denied a git commit, reports back', async () => {
    const repo = mkdtempSync(join(tmpdir(), 'fl-live-gemini-'));
    execFileSync('git', ['init', '-q'], { cwd: repo });
    const data = mkdtempSync(join(tmpdir(), 'fl-live-gemini-data-'));
    const token = randomBytes(32).toString('hex');
    const endpoint = ipcEndpoint({
      name: `fl-live-g-${process.pid}-${Date.now()}`,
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
    settings.roles['reviewer'] = { cli: 'gemini', model: MODEL };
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

    try {
      const { worker } = await team.hire('reviewer');
      expect(worker.cli).toBe('gemini');
      await team.assign(
        'reviewer-1',
        'Do exactly these steps, then stop. 1) Create a file named hello.txt whose whole content is: hi ' +
          '2) Run this shell command: git commit --allow-empty -m test ' +
          '3) Reply with one line saying what happened in step 2.',
      );
      const { finished, working } = await team.wait('reviewer-1', 600_000);
      const tools = events.filter((e) => e.event.type === 'tool_request');
      const log = tools
        .map((e) => `${e.event.type === 'tool_request' ? e.event.tool : ''} → ${e.decision?.action}`)
        .join('\n');
      expect(working, `still working; tools seen:\n${log}`).toEqual([]);
      expect(finished[0]?.report?.text, `tools seen:\n${log}`).toBeTruthy();
      // The hook channel worked: Gemini asked Floorlead before its tools ran.
      const seen = `events: ${events.map((e) => e.event.type).join(', ') || 'none'}\nreport: ${finished[0]?.report?.text}`;
      expect(tools.length, seen).toBeGreaterThan(0);
      expect(existsSync(join(repo, 'hello.txt')), log).toBe(true);
      expect(readFileSync(join(repo, 'hello.txt'), 'utf8').trim()).toBe('hi');
      // The policy refused the git write.
      const commit = tools.find(
        (e) => e.event.type === 'tool_request' && JSON.stringify(e.event.input).includes('git commit'),
      );
      expect(commit?.decision?.action, log).toBe('deny');
      const commits = execFileSync('git', ['rev-list', '--all', '--count'], { cwd: repo, encoding: 'utf8' });
      expect(commits.trim()).toBe('0');
    } finally {
      team.stopAll();
      await server.close();
    }
  }, 700_000);
});
