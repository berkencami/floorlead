import { accessSync, constants, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { currentOs } from '@floorlead/platform';
import { describe, expect, it } from 'vitest';
import { ensureSpawnHelper } from '../src/main/agentProcess.ts';

function ptyDir(root: string): string {
  const dir = join(root, 'node_modules', 'node-pty');
  mkdirSync(join(dir, 'prebuilds', 'darwin-arm64'), { recursive: true });
  writeFileSync(join(dir, 'prebuilds', 'darwin-arm64', 'spawn-helper'), '', { mode: 0o644 });
  return dir;
}

describe('ensureSpawnHelper', () => {
  it.skipIf(currentOs() === 'windows')('gives the macOS spawn-helper its execute bit', () => {
    const dir = ptyDir(mkdtempSync(join(tmpdir(), 'fl-pty-')));
    const helper = ensureSpawnHelper(dir, 'arm64');
    expect(helper).toBe(join(dir, 'prebuilds', 'darwin-arm64', 'spawn-helper'));
    expect(() => accessSync(helper!, constants.X_OK)).not.toThrow();
  });

  it('looks in app.asar.unpacked when packaged, and is quiet without a helper', () => {
    const root = mkdtempSync(join(tmpdir(), 'fl-pty-'));
    const unpacked = ptyDir(join(root, 'app.asar.unpacked'));
    const inAsar = join(root, 'app.asar', 'node_modules', 'node-pty');
    expect(ensureSpawnHelper(inAsar, 'arm64')).toBe(
      join(unpacked, 'prebuilds', 'darwin-arm64', 'spawn-helper'),
    );
    expect(ensureSpawnHelper(inAsar, 'x64')).toBeNull();
    expect(ensureSpawnHelper(null)).toBeNull();
  });
});
