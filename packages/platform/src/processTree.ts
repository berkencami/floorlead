// Stopping an agent together with everything it started. On Windows an agent often runs through
// cmd.exe (npm's `claude.cmd`), and killing cmd.exe leaves the agent running.
import { execFile, type ChildProcess } from 'node:child_process';
import { currentOs, type Os } from './os.ts';

/** The command that kills a process tree, or null where a signal to the process is enough. */
export function killTreeCommand(pid: number, os: Os = currentOs()): { file: string; args: string[] } | null {
  if (os !== 'windows') return null;
  return { file: 'taskkill', args: ['/pid', String(pid), '/T', '/F'] };
}

export function killProcessTree(child: ChildProcess): void {
  if (child.pid === undefined || child.exitCode !== null) return;
  const cmd = killTreeCommand(child.pid);
  if (cmd) execFile(cmd.file, cmd.args, { windowsHide: true }, () => undefined);
  else child.kill('SIGTERM');
}
