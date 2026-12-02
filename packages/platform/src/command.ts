// Finding and starting executables the same way on Windows and macOS.
import { statSync } from 'node:fs';
import { posix, win32 } from 'node:path';
import { currentOs, type Os } from './os.ts';

export interface ResolveOptions {
  /** The PATH value to search. */
  path: string;
  /** Windows PATHEXT; defaults to the usual list. */
  pathExt?: string;
  os?: Os;
  /** Injected for tests. */
  isFile?: (p: string) => boolean;
}

const defaultIsFile = (p: string) => {
  try {
    return statSync(p).isFile();
  } catch {
    return false;
  }
};

/** Absolute path of `name` on PATH, or null. Handles PATHEXT on Windows. */
export function resolveCommand(name: string, o: ResolveOptions): string | null {
  const os = o.os ?? currentOs();
  const isFile = o.isFile ?? defaultIsFile;
  const path = os === 'windows' ? win32 : posix;

  if (path.isAbsolute(name)) return isFile(name) ? name : null;

  const dirs = o.path.split(os === 'windows' ? ';' : ':').filter(Boolean);
  const exts = os === 'windows' ? (o.pathExt ?? '.COM;.EXE;.BAT;.CMD').split(';').filter(Boolean) : [''];
  const hasExt = os === 'windows' && exts.some((e) => name.toLowerCase().endsWith(e.toLowerCase()));

  for (const dir of dirs) {
    const clean = dir.replace(/^"(.*)"$/, '$1');
    for (const ext of hasExt ? [''] : exts) {
      const candidate = path.join(clean, name + ext.toLowerCase());
      if (isFile(candidate)) return candidate;
    }
  }
  return null;
}

export interface SpawnPlan {
  file: string;
  /** A string is a raw Windows command line (node-pty passes it through unchanged). */
  args: string[] | string;
}

/** Quote one argument for a cmd.exe command line. Rejects what cmd cannot carry safely. */
export function quoteForCmd(arg: string): string {
  if (/["\r\n]/.test(arg))
    throw new Error(`Argument cannot be passed through cmd.exe: ${JSON.stringify(arg)}`);
  // Inside quotes cmd still expands %VAR%; double the % so paths survive.
  const escaped = arg.replace(/%/g, '%%');
  return /[\s&|<>^()%!,;=]/.test(arg) || arg === '' ? `"${escaped}"` : escaped;
}

/**
 * How to start a resolved executable. Windows batch files (`claude.cmd` from npm) cannot be
 * started directly by CreateProcess, so they run through cmd.exe.
 */
export function spawnPlan(
  resolved: string,
  args: readonly string[],
  o: { os?: Os; comSpec?: string } = {},
): SpawnPlan {
  const os = o.os ?? currentOs();
  if (os === 'windows' && /\.(cmd|bat)$/i.test(resolved)) {
    const line = [resolved, ...args].map(quoteForCmd).join(' ');
    return { file: o.comSpec ?? 'cmd.exe', args: `/d /s /c "${line}"` };
  }
  return { file: resolved, args: [...args] };
}
