import { describe, expect, it } from 'vitest';
import { hookLauncher, parseLoginShellOutput, quoteForCmd, resolveCommand, spawnPlan } from '../src/index.ts';

describe('resolveCommand', () => {
  it('finds a batch file through PATHEXT on Windows', () => {
    const files = new Set(['C:\\Users\\a\\AppData\\Roaming\\npm\\claude.cmd']);
    const found = resolveCommand('claude', {
      os: 'windows',
      path: 'C:\\Windows\\system32;"C:\\Users\\a\\AppData\\Roaming\\npm"',
      pathExt: '.COM;.EXE;.BAT;.CMD',
      isFile: (p) => files.has(p),
    });
    expect(found).toBe('C:\\Users\\a\\AppData\\Roaming\\npm\\claude.cmd');
  });

  it('prefers .exe over .cmd in PATHEXT order', () => {
    const files = new Set(['C:\\bin\\claude.exe', 'C:\\bin\\claude.cmd']);
    expect(resolveCommand('claude', { os: 'windows', path: 'C:\\bin', isFile: (p) => files.has(p) })).toBe(
      'C:\\bin\\claude.exe',
    );
  });

  it('searches PATH in order on macOS', () => {
    const files = new Set(['/opt/homebrew/bin/claude', '/usr/local/bin/claude']);
    expect(
      resolveCommand('claude', {
        os: 'macos',
        path: '/usr/bin:/opt/homebrew/bin:/usr/local/bin',
        isFile: (p) => files.has(p),
      }),
    ).toBe('/opt/homebrew/bin/claude');
  });

  it('returns null when missing', () => {
    expect(resolveCommand('codex', { os: 'macos', path: '/usr/bin', isFile: () => false })).toBeNull();
  });
});

describe('spawnPlan', () => {
  it('runs batch files through cmd.exe with quoted arguments', () => {
    const plan = spawnPlan(
      'C:\\Users\\a b\\npm\\claude.cmd',
      ['--settings', 'C:\\Users\\a b\\AppData\\fl\\s.json', '--strict-mcp-config'],
      { os: 'windows', comSpec: 'C:\\Windows\\system32\\cmd.exe' },
    );
    expect(plan).toEqual({
      file: 'C:\\Windows\\system32\\cmd.exe',
      args: '/d /s /c ""C:\\Users\\a b\\npm\\claude.cmd" --settings "C:\\Users\\a b\\AppData\\fl\\s.json" --strict-mcp-config"',
    });
  });

  it('starts executables directly', () => {
    expect(spawnPlan('C:\\bin\\claude.exe', ['-v'], { os: 'windows' })).toEqual({
      file: 'C:\\bin\\claude.exe',
      args: ['-v'],
    });
    expect(spawnPlan('/usr/local/bin/claude', ['-v'], { os: 'macos' })).toEqual({
      file: '/usr/local/bin/claude',
      args: ['-v'],
    });
  });

  it('refuses arguments cmd.exe cannot carry', () => {
    expect(() => quoteForCmd('a"b')).toThrow();
    expect(() => quoteForCmd('line\nbreak')).toThrow();
    expect(quoteForCmd('100%')).toBe('"100%%"');
  });
});

describe('hookLauncher', () => {
  it('writes a cmd launcher on Windows and uses forward slashes in the command', () => {
    const l = hookLauncher({
      os: 'windows',
      binDir: 'C:\\Users\\a\\AppData\\Roaming\\Floorlead\\bin',
      runtimePath: 'C:\\Program Files\\Floorlead\\Floorlead.exe',
      shimSource: '// shim',
    });
    expect(l.command).toBe(
      '"C:/Users/a/AppData/Roaming/Floorlead/bin/floorlead-node.cmd" "C:/Users/a/AppData/Roaming/Floorlead/bin/hook-shim.cjs"',
    );
    expect(l.files[0]?.content).toBe(
      '@echo off\r\nsetlocal\r\nset ELECTRON_RUN_AS_NODE=1\r\n"C:\\Program Files\\Floorlead\\Floorlead.exe" %*\r\n',
    );
    expect(l.files[1]).toEqual({
      path: 'C:\\Users\\a\\AppData\\Roaming\\Floorlead\\bin\\hook-shim.cjs',
      content: '// shim',
    });
  });

  it('writes an executable sh launcher elsewhere', () => {
    const l = hookLauncher({
      os: 'macos',
      binDir: "/Users/o'neil/Library/Application Support/Floorlead/bin",
      runtimePath: '/Applications/Floorlead.app/Contents/MacOS/Floorlead',
      shimSource: '// shim',
    });
    expect(l.files[0]).toEqual({
      path: "/Users/o'neil/Library/Application Support/Floorlead/bin/floorlead-node",
      content:
        '#!/bin/sh\nELECTRON_RUN_AS_NODE=1 exec \'/Applications/Floorlead.app/Contents/MacOS/Floorlead\' "$@"\n',
      mode: 0o755,
    });
    expect(l.command).toBe(
      "'/Users/o'\\''neil/Library/Application Support/Floorlead/bin/floorlead-node' '/Users/o'\\''neil/Library/Application Support/Floorlead/bin/hook-shim.cjs'",
    );
  });
});

describe('parseLoginShellOutput', () => {
  it('extracts PATH between markers, ignoring shell noise', () => {
    expect(
      parseLoginShellOutput('Welcome!\n__FLOORLEAD_PATH__/opt/homebrew/bin:/usr/bin__FLOORLEAD_PATH__'),
    ).toBe('/opt/homebrew/bin:/usr/bin');
    expect(parseLoginShellOutput('nothing')).toBeNull();
  });
});

describe('killTreeCommand', () => {
  it('uses taskkill on Windows and signals elsewhere', async () => {
    const { killTreeCommand } = await import('../src/index.ts');
    expect(killTreeCommand(42, 'windows')).toEqual({ file: 'taskkill', args: ['/pid', '42', '/T', '/F'] });
    expect(killTreeCommand(42, 'macos')).toBeNull();
  });
});
