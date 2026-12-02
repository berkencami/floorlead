// One agent CLI running in a pseudo-terminal.
import { accessSync, chmodSync, constants, existsSync } from 'node:fs';
import { dirname, join, sep } from 'node:path';
import { currentOs, spawnPlan } from '@floorlead/platform';
import { spawn, type IPty } from 'node-pty';

const MAX_BUFFER_CHARS = 512 * 1024;

let helperChecked = false;

/**
 * node-pty starts processes on macOS through a small `spawn-helper` program. Its prebuilt copy
 * arrives without the execute bit (the package tarball drops it), and every spawn then fails with
 * "posix_spawnp failed". Give it the bit once, before the first terminal.
 */
export function ensureSpawnHelper(
  ptyDir: string | null = nodePtyDir(),
  arch: string = process.arch,
): string | null {
  if (!ptyDir) return null;
  // Packaged, the native files live next to the archive, in app.asar.unpacked.
  const dir = ptyDir.replace(`app.asar${sep}`, `app.asar.unpacked${sep}`);
  for (const helper of [
    join(dir, 'prebuilds', `darwin-${arch}`, 'spawn-helper'),
    join(dir, 'build', 'Release', 'spawn-helper'),
  ]) {
    if (!existsSync(helper)) continue;
    try {
      accessSync(helper, constants.X_OK);
    } catch {
      try {
        chmodSync(helper, 0o755);
      } catch {
        // Read-only install: the spawn error that follows says what went wrong.
      }
    }
    return helper;
  }
  return null;
}

function nodePtyDir(): string | null {
  try {
    // The main bundle is CommonJS and loads node-pty from node_modules.
    return dirname(dirname(require.resolve('node-pty')));
  } catch {
    return null;
  }
}

export interface AgentProcessOptions {
  /** Absolute path of the executable, already resolved on PATH. */
  executable: string;
  args: string[];
  cwd: string;
  env: Record<string, string>;
  cols?: number;
  rows?: number;
}

export class AgentProcess {
  private readonly pty: IPty;
  private buffer = '';
  private exited = false;

  constructor(
    o: AgentProcessOptions,
    private readonly onData: (data: string) => void,
    private readonly onExit: (exitCode: number | null) => void,
  ) {
    if (!helperChecked && currentOs() === 'macos') {
      helperChecked = true;
      ensureSpawnHelper();
    }
    const plan = spawnPlan(o.executable, o.args, o.env['ComSpec'] ? { comSpec: o.env['ComSpec'] } : {});
    this.pty = spawn(plan.file, plan.args, {
      name: 'xterm-256color',
      cols: o.cols ?? 100,
      rows: o.rows ?? 30,
      cwd: o.cwd,
      env: o.env,
    });
    this.pty.onData((data) => {
      this.buffer = (this.buffer + data).slice(-MAX_BUFFER_CHARS);
      this.onData(data);
    });
    this.pty.onExit(({ exitCode }) => {
      this.exited = true;
      this.onExit(exitCode);
    });
  }

  get output(): string {
    return this.buffer;
  }

  write(data: string): void {
    if (!this.exited) this.pty.write(data);
  }

  resize(cols: number, rows: number): void {
    if (this.exited) return;
    try {
      this.pty.resize(Math.max(2, Math.floor(cols)), Math.max(1, Math.floor(rows)));
    } catch {
      // The process may have exited between the check and the call.
    }
  }

  kill(): void {
    if (this.exited) return;
    try {
      this.pty.kill();
    } catch {
      // Already gone.
    }
  }
}
