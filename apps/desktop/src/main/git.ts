// The git operations Floorlead itself runs for the user (docs/DESIGN.md §7). Agents never run git
// writes (the guard denies them); they ask the app, and the app runs git here, as the user, with
// the user's own git config (identity, signing, hooks).
import { spawn } from 'node:child_process';
import { isAbsolute, relative, resolve, sep } from 'node:path';

export class GitError extends Error {}

export interface GitDeps {
  /** The git executable (absolute path or a name on PATH). */
  executable: string;
  cwd: string;
  env: Record<string, string>;
}

const MAX_OUTPUT = 4000;

export class Git {
  constructor(private readonly deps: GitDeps) {}

  /** Runs git with `args` (never through a shell); rejects with git's own message on failure. */
  run(args: string[], input?: string, okCodes: readonly number[] = [0]): Promise<string> {
    return new Promise((done, fail) => {
      const child = spawn(this.deps.executable, args, {
        cwd: this.deps.cwd,
        // Never wait for a password prompt in the terminal; no pager.
        env: { ...this.deps.env, GIT_TERMINAL_PROMPT: '0', GIT_PAGER: 'cat', LC_ALL: 'C' },
        stdio: ['pipe', 'pipe', 'pipe'],
        windowsHide: true,
      });
      let out = '';
      let err = '';
      child.stdout.setEncoding('utf8').on('data', (d: string) => (out += d));
      child.stderr.setEncoding('utf8').on('data', (d: string) => (err = (err + d).slice(-MAX_OUTPUT)));
      child.on('error', (e) => fail(new GitError(`git could not start: ${e.message}`)));
      child.on('close', (code) => {
        if (code !== null && okCodes.includes(code)) done(out);
        else fail(new GitError((err || out).trim().slice(-MAX_OUTPUT) || `git exited with code ${code}`));
      });
      child.stdin.on('error', () => undefined);
      child.stdin.end(input ?? '');
    });
  }

  async isRepo(): Promise<boolean> {
    try {
      return (await this.run(['rev-parse', '--is-inside-work-tree'])).trim() === 'true';
    } catch {
      return false;
    }
  }

  async branch(): Promise<string> {
    return (await this.run(['rev-parse', '--abbrev-ref', 'HEAD'])).trim();
  }

  /** Paths (relative to the repo root, forward slashes) with changes in the working tree or index. */
  async changedPaths(): Promise<Set<string>> {
    const raw = await this.run(['status', '--porcelain=v1', '-z', '--untracked-files=all']);
    const paths = new Set<string>();
    const parts = raw.split('\0');
    for (let i = 0; i < parts.length; i++) {
      const entry = parts[i] ?? '';
      if (entry.length < 4) continue;
      const code = entry.slice(0, 2);
      paths.add(entry.slice(3));
      // A rename or copy is followed by its old path, which changes too.
      if (code.includes('R') || code.includes('C')) {
        const from = parts[++i];
        if (from) paths.add(from);
      }
    }
    return paths;
  }

  /** `git diff --stat` of the given paths against HEAD, untracked files listed as new. */
  async diffStat(paths: string[], untracked: Set<string>): Promise<string> {
    const tracked = paths.filter((p) => !untracked.has(p));
    const stat = tracked.length
      ? (await this.run(['diff', '--stat', 'HEAD', '--', ...tracked])).trimEnd()
      : '';
    const added = paths.filter((p) => untracked.has(p)).map((p) => ` ${p} (new file)`);
    return [stat, ...added].filter(Boolean).join('\n');
  }

  async untrackedPaths(): Promise<Set<string>> {
    const raw = await this.run(['ls-files', '--others', '--exclude-standard', '-z']);
    return new Set(raw.split('\0').filter(Boolean));
  }

  /** Changed files with their porcelain status (` M`, `??`, `D `…), repo-relative. */
  async changes(): Promise<Array<{ path: string; status: string }>> {
    const raw = await this.run(['status', '--porcelain=v1', '-z', '--untracked-files=all']);
    const out: Array<{ path: string; status: string }> = [];
    const parts = raw.split('\0');
    for (let i = 0; i < parts.length; i++) {
      const entry = parts[i] ?? '';
      if (entry.length < 4) continue;
      const status = entry.slice(0, 2);
      out.push({ path: entry.slice(3), status });
      if (status.includes('R') || status.includes('C')) i++;
    }
    return out;
  }

  /** The diff of one file against HEAD; for a new file, its whole content as added lines. */
  async diffFile(path: string): Promise<string> {
    const untracked = (await this.untrackedPaths()).has(path);
    // `git diff --no-index` exits 1 when the files differ, which for a new file is always.
    if (untracked) return this.run(['diff', '--no-index', '--', nullDevice(), path], undefined, [0, 1]);
    return this.run(['diff', 'HEAD', '--', path]);
  }

  /** Puts one file back as it is in HEAD; a new file is deleted. */
  async revertFile(path: string): Promise<void> {
    if ((await this.untrackedPaths()).has(path)) {
      await this.run(['clean', '-f', '--', path]);
      return;
    }
    await this.run(['restore', '--source=HEAD', '--staged', '--worktree', '--', path]);
  }

  /** The branch's upstream, or null when it has none. */
  async upstream(): Promise<string | null> {
    try {
      return (await this.run(['rev-parse', '--abbrev-ref', '--symbolic-full-name', '@{u}'])).trim() || null;
    } catch {
      return null;
    }
  }

  /** Files that differ between `base` and `head` since they split (repo-relative). */
  async filesBetween(base: string, head: string): Promise<string[]> {
    const out = await this.run(['diff', '--name-only', '-z', `${base}...${head}`]);
    return out.split('\0').filter(Boolean);
  }

  /** Commits on HEAD that the upstream does not have (all of them without an upstream). */
  async unpushed(): Promise<string[]> {
    const range = (await this.upstream()) ? '@{u}..HEAD' : 'HEAD';
    const log = await this.run(['log', '--format=%h %s', '-n', '50', range]);
    return log.split('\n').filter(Boolean);
  }

  /**
   * Commits exactly `paths` with `message`. Whatever else the user has staged stays staged and
   * out of this commit. Returns the new commit's short hash.
   */
  async commit(message: string, paths: string[]): Promise<string> {
    await this.run(['add', '--', ...paths]);
    // `--only` (the default with paths): only these paths go into the commit.
    await this.run(['commit', '--only', '--file=-', '--', ...paths], message);
    return (await this.run(['rev-parse', '--short', 'HEAD'])).trim();
  }
}

/** The empty file to diff a new file against; git understands it on every OS. */
const nullDevice = () => '/dev/null';

/**
 * Normalises a path the manager named to the repo-relative form git prints, or null when it lies
 * outside `root`.
 */
export function repoPath(root: string, p: string): string | null {
  const rel = relative(root, resolve(root, p));
  if (rel === '' || rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel)) return null;
  return rel.split(sep).join('/');
}
