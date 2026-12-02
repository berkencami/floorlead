import { spawn } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ipcEndpoint } from '@floorlead/platform';
import {
  hookRequestSchema,
  listenJsonLines,
  type HookResponse,
  type JsonLineServer,
} from '@floorlead/transport';
import { afterEach, describe, expect, it } from 'vitest';

const SHIM = fileURLToPath(new URL('../hook-shim.cjs', import.meta.url));

let server: JsonLineServer | undefined;
afterEach(async () => {
  await server?.close();
  server = undefined;
});

function endpoint(): string {
  const dir = mkdtempSync(join(tmpdir(), 'fl-shim-'));
  return ipcEndpoint({ name: `fl-shim-${process.pid}-${Date.now()}`, dataDir: dir, tmpDir: tmpdir() });
}

interface Run {
  code: number | null;
  stdout: string;
  stderr: string;
}

function runShim(payload: unknown, env: Record<string, string>): Promise<Run> {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [SHIM, '--cli=claude'], {
      env: { PATH: process.env['PATH'] ?? '', SystemRoot: process.env['SystemRoot'] ?? '', ...env },
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (d: Buffer) => (stdout += d.toString()));
    child.stderr.on('data', (d: Buffer) => (stderr += d.toString()));
    child.on('close', (code) => resolve({ code, stdout, stderr }));
    child.stdin.end(JSON.stringify(payload));
  });
}

const pre = { hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: 'git push' } };
const stop = { hook_event_name: 'Stop' };

describe('hook shim', () => {
  it('sends a valid protocol message and relays the answer', async () => {
    const seen: unknown[] = [];
    const answer: HookResponse = { exitCode: 0, stdout: '{"decision":"x"}' };
    server = await listenJsonLines(endpoint(), (msg) => {
      seen.push(msg);
      return answer;
    });
    const run = await runShim(pre, {
      FLOORLEAD_HOOK_ENDPOINT: server.endpoint,
      FLOORLEAD_HOOK_TOKEN: 't0ken',
      FLOORLEAD_AGENT_ID: 'manager',
    });
    expect(run).toEqual({ code: 0, stdout: '{"decision":"x"}', stderr: '' });
    const req = hookRequestSchema.parse(seen[0]);
    expect(req).toEqual({ v: 1, token: 't0ken', agentId: 'manager', cli: 'claude', payload: pre });
  });

  it('relays a blocking exit code and stderr', async () => {
    server = await listenJsonLines(endpoint(), () => ({ exitCode: 2, stderr: 'no\n' }));
    const run = await runShim(pre, {
      FLOORLEAD_HOOK_ENDPOINT: server.endpoint,
      FLOORLEAD_HOOK_TOKEN: 't',
      FLOORLEAD_AGENT_ID: 'a',
    });
    expect(run).toEqual({ code: 2, stdout: '', stderr: 'no\n' });
  });

  it('blocks tool requests when Floorlead is unreachable', async () => {
    const run = await runShim(pre, {
      FLOORLEAD_HOOK_ENDPOINT: endpoint(),
      FLOORLEAD_HOOK_TOKEN: 't',
      FLOORLEAD_AGENT_ID: 'a',
    });
    expect(run.code).toBe(2);
    expect(run.stderr).toMatch(/not reachable.*blocked/);
  });

  it('blocks tool requests when not started by Floorlead', async () => {
    const run = await runShim(pre, {});
    expect(run.code).toBe(2);
  });

  it('blocks tool requests on an invalid answer', async () => {
    server = await listenJsonLines(endpoint(), () => ({ error: 'bad token' }));
    const run = await runShim(pre, {
      FLOORLEAD_HOOK_ENDPOINT: server.endpoint,
      FLOORLEAD_HOOK_TOKEN: 't',
      FLOORLEAD_AGENT_ID: 'a',
    });
    expect(run.code).toBe(2);
    expect(run.stderr).toMatch(/bad token/);
  });

  it('lets other events pass when Floorlead is unreachable', async () => {
    const run = await runShim(stop, {
      FLOORLEAD_HOOK_ENDPOINT: endpoint(),
      FLOORLEAD_HOOK_TOKEN: 't',
      FLOORLEAD_AGENT_ID: 'a',
    });
    expect(run).toEqual({ code: 0, stdout: '', stderr: '' });
  });
});
