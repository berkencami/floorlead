import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ipcEndpoint } from '@floorlead/platform';
import { bridgeRequestSchema, listenJsonLines, type JsonLineServer } from '@floorlead/transport';
import { afterEach, describe, expect, it } from 'vitest';

const BRIDGE = fileURLToPath(new URL('../mcp-bridge.cjs', import.meta.url));

let server: JsonLineServer | undefined;
let child: ChildProcessWithoutNullStreams | undefined;
afterEach(async () => {
  child?.kill();
  child = undefined;
  await server?.close();
  server = undefined;
});

function endpoint(): string {
  const dir = mkdtempSync(join(tmpdir(), 'fl-bridge-'));
  return ipcEndpoint({ name: `fl-bridge-${process.pid}-${Date.now()}`, dataDir: dir, tmpDir: tmpdir() });
}

/** Starts the bridge and returns a JSON-RPC client for it. */
function startBridge(ep: string) {
  const proc = spawn(process.execPath, [BRIDGE], {
    env: {
      PATH: process.env['PATH'] ?? '',
      SystemRoot: process.env['SystemRoot'] ?? '',
      FLOORLEAD_HOOK_ENDPOINT: ep,
      FLOORLEAD_HOOK_TOKEN: 'tok',
      FLOORLEAD_AGENT_ID: 'manager',
    },
  });
  child = proc;
  const waiting = new Map<number, (m: Record<string, unknown>) => void>();
  let buf = '';
  proc.stdout.setEncoding('utf8');
  proc.stdout.on('data', (d: string) => {
    buf += d;
    let nl;
    while ((nl = buf.indexOf('\n')) >= 0) {
      const msg = JSON.parse(buf.slice(0, nl)) as Record<string, unknown>;
      buf = buf.slice(nl + 1);
      waiting.get(msg['id'] as number)?.(msg);
    }
  });
  let nextId = 1;
  return {
    call(method: string, params?: unknown): Promise<Record<string, unknown>> {
      const id = nextId++;
      return new Promise((resolve) => {
        waiting.set(id, resolve);
        proc.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
      });
    },
    notify(method: string) {
      proc.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', method })}\n`);
    },
  };
}

describe('MCP bridge', () => {
  it('answers the handshake, lists the app tools and forwards calls', async () => {
    const seen: unknown[] = [];
    const ep = endpoint();
    server = await listenJsonLines(ep, (raw) => {
      const req = bridgeRequestSchema.parse(raw);
      seen.push(req);
      if (req.kind === 'tools/list') {
        return { tools: [{ name: 'hire', description: 'Hire.', inputSchema: { type: 'object' } }] };
      }
      return { text: `hired ${String(req.arguments['role'])}`, isError: false };
    });
    const rpc = startBridge(ep);

    const init = await rpc.call('initialize', { protocolVersion: '2025-06-18', capabilities: {} });
    expect(init['result']).toMatchObject({
      protocolVersion: '2025-06-18',
      capabilities: { tools: {} },
      serverInfo: { name: 'floorlead' },
    });
    rpc.notify('notifications/initialized');

    expect((await rpc.call('tools/list'))['result']).toEqual({
      tools: [{ name: 'hire', description: 'Hire.', inputSchema: { type: 'object' } }],
    });
    expect((await rpc.call('tools/call', { name: 'hire', arguments: { role: 'coder' } }))['result']).toEqual({
      content: [{ type: 'text', text: 'hired coder' }],
      isError: false,
    });
    expect(seen).toEqual([
      { v: 1, token: 'tok', agentId: 'manager', kind: 'tools/list' },
      {
        v: 1,
        token: 'tok',
        agentId: 'manager',
        kind: 'tools/call',
        name: 'hire',
        arguments: { role: 'coder' },
      },
    ]);
    expect((await rpc.call('resources/list'))['error']).toMatchObject({ code: -32601 });
    expect((await rpc.call('ping'))['result']).toEqual({});
  });

  it('reports an unreachable app as a tool error, not a crash', async () => {
    const rpc = startBridge(endpoint());
    const res = await rpc.call('tools/call', { name: 'hire', arguments: {} });
    expect(res['result']).toMatchObject({ isError: true });
    expect(JSON.stringify(res['result'])).toMatch(/not reachable/);
  });

  it('relays app errors such as a bad token', async () => {
    const ep = endpoint();
    server = await listenJsonLines(ep, () => ({ error: 'invalid token' }));
    const rpc = startBridge(ep);
    expect((await rpc.call('tools/list'))['error']).toMatchObject({ message: 'invalid token' });
  });
});
