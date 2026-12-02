// Apps started from Finder or the Dock get a minimal PATH, so `claude` and friends are not
// found. Ask the user's login shell for its PATH once, like a terminal would see it.
import { execFile } from 'node:child_process';

const MARK = '__FLOORLEAD_PATH__';

export function parseLoginShellOutput(out: string): string | null {
  const start = out.indexOf(MARK);
  const end = out.indexOf(MARK, start + MARK.length);
  if (start < 0 || end < 0) return null;
  const value = out.slice(start + MARK.length, end).trim();
  return value || null;
}

export function loginShellPath(shell: string, timeoutMs = 5000): Promise<string | null> {
  return new Promise((resolve) => {
    execFile(
      shell,
      ['-ilc', `printf '${MARK}%s${MARK}' "$PATH"`],
      { timeout: timeoutMs, env: { ...process.env, TERM: 'dumb' } },
      (err, stdout) => resolve(err ? null : parseLoginShellOutput(String(stdout))),
    );
  });
}
