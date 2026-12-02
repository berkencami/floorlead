import { describe, expect, it } from 'vitest';
import { currentOs, ipcEndpoint, UNIX_SOCKET_MAX_PATH } from '../src/index.ts';

describe('currentOs', () => {
  it('maps Node platforms', () => {
    expect(currentOs('win32')).toBe('windows');
    expect(currentOs('darwin')).toBe('macos');
    expect(currentOs('linux')).toBe('linux');
  });
});

describe('ipcEndpoint', () => {
  const base = {
    name: 'floorlead-ws1',
    dataDir: '/Users/a/Library/Application Support/floorlead',
    tmpDir: '/tmp',
  };

  it('uses a named pipe on Windows', () => {
    expect(ipcEndpoint({ ...base, os: 'windows' })).toBe('\\\\.\\pipe\\floorlead-ws1');
  });

  it('uses the data folder on macOS when it fits sun_path', () => {
    expect(ipcEndpoint({ ...base, os: 'macos' })).toBe(`${base.dataDir}/floorlead-ws1.sock`);
  });

  it('falls back to a stable temp socket when the data folder is too deep', () => {
    const dataDir = `/Users/a/${'deep/'.repeat(30)}floorlead`;
    const a = ipcEndpoint({ ...base, dataDir, os: 'macos' });
    const b = ipcEndpoint({ ...base, dataDir, os: 'macos' });
    expect(a).toMatch(/^\/tmp\/floorlead-ws1-[0-9a-f]{12}\.sock$/);
    expect(a).toBe(b);
    expect(Buffer.byteLength(a)).toBeLessThanOrEqual(UNIX_SOCKET_MAX_PATH);
  });

  it('rejects names that are not safe in a path', () => {
    expect(() => ipcEndpoint({ ...base, name: '../x', os: 'linux' })).toThrow(/Invalid/);
  });
});
