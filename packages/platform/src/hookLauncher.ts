// Agent CLIs run hooks with a minimal environment where `node` is often missing. Floorlead
// ships a tiny launcher that runs the hook shim on the app's own runtime instead.
import { posix, win32 } from 'node:path';
import { currentOs, type Os } from './os.ts';

export interface HookLauncherOptions {
  /** Folder for the launcher and the shim, e.g. `<userData>/bin`. */
  binDir: string;
  /** The Electron (or Node) executable that runs the shim. */
  runtimePath: string;
  /** Contents of hook-shim.cjs. */
  shimSource: string;
  os?: Os;
}

export interface HookLauncher {
  files: { path: string; content: string; mode?: number }[];
  /** The command line to put into a CLI's hook config. */
  command: string;
}

export function hookLauncher(o: HookLauncherOptions): HookLauncher {
  const os = o.os ?? currentOs();
  if (os === 'windows') {
    const launcher = win32.join(o.binDir, 'floorlead-node.cmd');
    const shim = win32.join(o.binDir, 'hook-shim.cjs');
    const content = ['@echo off', 'setlocal', 'set ELECTRON_RUN_AS_NODE=1', `"${o.runtimePath}" %*`, ''].join(
      '\r\n',
    );
    // Forward slashes work in both cmd.exe and the bash some CLIs use on Windows.
    const fwd = (p: string) => p.replace(/\\/g, '/');
    return {
      files: [
        { path: launcher, content },
        { path: shim, content: o.shimSource },
      ],
      command: `"${fwd(launcher)}" "${fwd(shim)}"`,
    };
  }

  const launcher = posix.join(o.binDir, 'floorlead-node');
  const shim = posix.join(o.binDir, 'hook-shim.cjs');
  const sq = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;
  return {
    files: [
      {
        path: launcher,
        content: `#!/bin/sh\nELECTRON_RUN_AS_NODE=1 exec ${sq(o.runtimePath)} "$@"\n`,
        mode: 0o755,
      },
      { path: shim, content: o.shimSource },
    ],
    command: `${sq(launcher)} ${sq(shim)}`,
  };
}
