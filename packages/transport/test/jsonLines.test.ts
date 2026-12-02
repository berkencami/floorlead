import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ipcEndpoint } from '@floorlead/platform';
import { afterEach, describe, expect, it } from 'vitest';
import { listenJsonLines, requestJsonLine, type JsonLineServer } from '../src/index.ts';

let server: JsonLineServer | undefined;
afterEach(async () => {
  await server?.close();
  server = undefined;
});

/** A real endpoint for this OS: a named pipe on Windows, a unix socket elsewhere. */
function endpoint(): string {
  const dir = mkdtempSync(join(tmpdir(), 'fl-ipc-'));
  return ipcEndpoint({ name: `fl-test-${process.pid}-${Date.now()}`, dataDir: dir, tmpDir: tmpdir() });
}

describe('json lines over the local channel', () => {
  it('answers a request', async () => {
    server = await listenJsonLines(endpoint(), (msg) => ({ echo: msg }));
    await expect(requestJsonLine(server.endpoint, { a: 1 })).resolves.toEqual({ echo: { a: 1 } });
  });

  it('serves concurrent requests', async () => {
    server = await listenJsonLines(endpoint(), async (msg) => {
      await new Promise((r) => setTimeout(r, 20));
      return msg;
    });
    const ep = server.endpoint;
    const replies = await Promise.all([1, 2, 3, 4, 5].map((n) => requestJsonLine(ep, n)));
    expect(replies).toEqual([1, 2, 3, 4, 5]);
  });

  it('turns handler errors into an error reply', async () => {
    server = await listenJsonLines(endpoint(), () => {
      throw new Error('boom');
    });
    await expect(requestJsonLine(server.endpoint, {})).resolves.toEqual({ error: 'boom' });
  });

  it('fails when nobody listens', async () => {
    await expect(requestJsonLine(endpoint(), {}, 2000)).rejects.toThrow();
  });

  it('can listen again on the same endpoint after closing', async () => {
    const ep = endpoint();
    server = await listenJsonLines(ep, () => 1);
    await server.close();
    server = await listenJsonLines(ep, () => 2);
    await expect(requestJsonLine(ep, {})).resolves.toBe(2);
  });
});
