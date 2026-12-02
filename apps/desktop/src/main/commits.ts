// Commits the manager asks for, under the user's git policy (docs/DESIGN.md §7): the message is a
// Conventional Commit without AI attribution, only the files named go in, the user approves when
// the policy says "ask", and every attempt is written to the audit log.
import { appendFileSync, mkdirSync, realpathSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { formatCommitMessage, type CommitMessage, type GitPolicy } from '@floorlead/core';
import type { Approvals } from './approvals.ts';
import { Git, GitError, repoPath, type GitDeps } from './git.ts';

export interface CommitRequest extends CommitMessage {
  /** Paths relative to the workspace (or absolute inside it). */
  files: string[];
}

export interface CommitterDeps {
  workspacePath: () => string | null;
  policy: () => GitPolicy;
  approvals: Approvals;
  /** Who asks, as shown on approval cards and in the audit log. */
  requester: string;
  /** Finds git and the environment to run it in (the user's login PATH). */
  git: () => Promise<Omit<GitDeps, 'cwd'>>;
  auditLog: string;
  log: (text: string, detail?: string) => void;
  /** During a run: commits must land on this branch, or they are refused. */
  requiredBranch?: () => string | null;
  onCommit?: (c: { hash: string; branch: string; header: string }) => void;
}

/** `release/*` style branch patterns. */
export function globMatch(pattern: string, name: string): boolean {
  const re = new RegExp(
    `^${pattern
      .replace(/[.+^${}()|[\]\\]/g, '\\$&')
      .replace(/\*/g, '.*')
      .replace(/\?/g, '.')}$`,
  );
  return re.test(name);
}

/** A refusal the manager should hear in plain words. */
export class CommitError extends Error {}

export class Committer {
  constructor(private readonly deps: CommitterDeps) {}

  async commit(req: CommitRequest): Promise<{ hash: string; branch: string; header: string }> {
    const ws = this.deps.workspacePath();
    if (!ws) throw new CommitError('No workspace is open.');
    const policy = this.deps.policy();
    if (policy.commit === 'never') {
      throw new CommitError('The user does not allow commits from Floorlead. Leave the changes for them.');
    }

    let message: string;
    try {
      const msg: CommitMessage = { type: req.type, subject: req.subject };
      if (req.scope) msg.scope = req.scope;
      if (req.breaking) msg.breaking = true;
      if (req.body) msg.body = req.body;
      message = formatCommitMessage(msg);
    } catch (e) {
      throw new CommitError(`The commit message is not valid: ${(e as Error).message}`);
    }
    const header = message.split('\n')[0] ?? message;

    const gitDeps = await this.deps.git();
    const probe = new Git({ ...gitDeps, cwd: ws });
    if (!(await probe.isRepo())) throw new CommitError('The workspace is not a git repository.');
    const root = (await probe.run(['rev-parse', '--show-toplevel'])).trim();
    const git = new Git({ ...gitDeps, cwd: root });

    if (req.files.length === 0) throw new CommitError('Name the files to commit.');
    const changed = await git.changedPaths();
    const paths: string[] = [];
    // git reports the real path of the repository (macOS: /private/var/… for /var/…); compare like
    // with like. A deleted file has no real path of its own, so the workspace prefix is swapped.
    const wsReal = realpathSync.native(ws);
    for (const f of req.files) {
      const inWorkspace = resolve(ws, f);
      const rel = repoPath(ws, inWorkspace);
      if (rel === null) throw new CommitError(`${f} is outside the workspace.`);
      const p = repoPath(realpathSync.native(root), resolve(wsReal, rel));
      if (p === null) throw new CommitError(`${f} is outside the repository.`);
      if (!changed.has(p)) throw new CommitError(`${f} has no changes to commit.`);
      if (!paths.includes(p)) paths.push(p);
    }

    const branch = await git.branch();
    const required = this.deps.requiredBranch?.();
    if (required && branch !== required) {
      throw new CommitError(
        `The run works on ${required}, but ${branch} is checked out. Nothing was committed.`,
      );
    }
    if (policy.commit === 'ask') {
      const stat = await git.diffStat(paths, await git.untrackedPaths());
      const ok = await this.deps.approvals.request(
        this.deps.requester,
        `Commit on ${branch}: ${header}`,
        `${message}\n\n${stat}`,
        'commit',
      );
      if (!ok) {
        this.audit({ action: 'commit', result: 'declined', branch, header, files: paths });
        throw new CommitError('The user did not approve this commit. The changes stay in the working tree.');
      }
    }

    try {
      const hash = await git.commit(message, paths);
      this.audit({ action: 'commit', result: 'done', branch, header, files: paths, hash });
      this.deps.log(`Committed ${hash} on ${branch}`, header);
      this.deps.onCommit?.({ hash, branch, header });
      return { hash, branch, header };
    } catch (e) {
      const why = e instanceof GitError ? e.message : String(e);
      this.audit({ action: 'commit', result: 'failed', branch, header, files: paths, error: why });
      throw new CommitError(`git commit failed: ${why}`);
    }
  }

  /**
   * Pushes the current branch to its remote (`origin` when it has no upstream yet). Never a
   * protected branch, never during a run, never with --force.
   */
  async push(isRunActive: boolean): Promise<{ branch: string; commits: number }> {
    const policy = this.deps.policy();
    if (policy.push === 'never') throw new CommitError('The user does not allow pushing from Floorlead.');
    if (isRunActive) throw new CommitError('Runs never push; the user reviews the run branch first.');
    const git = await this.repoGit();
    const branch = await git.branch();
    if (branch === 'HEAD')
      throw new CommitError('No branch is checked out (detached HEAD); nothing to push.');
    if (policy.protectedBranches.some((p) => globMatch(p, branch))) {
      throw new CommitError(`${branch} is a protected branch; Floorlead never pushes to it.`);
    }
    const commits = await git.unpushed();
    if (commits.length === 0) throw new CommitError(`${branch} has nothing to push.`);
    const upstream = await git.upstream();
    if (policy.push === 'ask') {
      const ok = await this.deps.approvals.request(
        this.deps.requester,
        `Push ${branch}${upstream ? ` to ${upstream}` : ' to origin (new branch)'}`,
        commits.join('\n'),
        'push',
      );
      if (!ok) {
        this.audit({ action: 'push', result: 'declined', branch });
        throw new CommitError('The user did not approve the push.');
      }
    }
    try {
      await git.run(upstream ? ['push'] : ['push', '--set-upstream', 'origin', branch]);
      this.audit({ action: 'push', result: 'done', branch, commits: commits.length });
      this.deps.log(`Pushed ${branch}`, `${commits.length} commit${commits.length === 1 ? '' : 's'}`);
      return { branch, commits: commits.length };
    } catch (e) {
      const why = e instanceof GitError ? e.message : String(e);
      this.audit({ action: 'push', result: 'failed', branch, error: why });
      throw new CommitError(`git push failed: ${why}`);
    }
  }

  /** Opens a pull request for the current (pushed) branch with the GitHub CLI, after the user agrees. */
  async openPr(title: string, body: string, gh: string | null): Promise<string> {
    const policy = this.deps.policy();
    if (policy.openPr === 'never')
      throw new CommitError('The user does not allow opening pull requests from Floorlead.');
    if (!gh) throw new CommitError('The GitHub CLI (gh) is not installed, so no pull request can be opened.');
    const git = await this.repoGit();
    const branch = await git.branch();
    if (!(await git.upstream())) throw new CommitError(`${branch} is not pushed yet. Push it first.`);
    const ok = await this.deps.approvals.request(
      this.deps.requester,
      `Open a pull request from ${branch}: ${title}`,
      body,
      'push',
    );
    if (!ok) throw new CommitError('The user did not approve opening the pull request.');
    const ws = this.deps.workspacePath() as string;
    const ghRun = new Git({ ...(await this.deps.git()), executable: gh, cwd: ws });
    try {
      const url = (
        await ghRun.run(['pr', 'create', '--head', branch, '--title', title, '--body-file', '-'], body)
      ).trim();
      this.audit({ action: 'open_pr', result: 'done', branch, url });
      this.deps.log('Opened a pull request', url);
      return url;
    } catch (e) {
      const why = e instanceof GitError ? e.message : String(e);
      this.audit({ action: 'open_pr', result: 'failed', branch, error: why });
      throw new CommitError(`gh pr create failed: ${why}`);
    }
  }

  private async repoGit(): Promise<Git> {
    const ws = this.deps.workspacePath();
    if (!ws) throw new CommitError('No workspace is open.');
    const gitDeps = await this.deps.git();
    const probe = new Git({ ...gitDeps, cwd: ws });
    if (!(await probe.isRepo())) throw new CommitError('The workspace is not a git repository.');
    return new Git({ ...gitDeps, cwd: (await probe.run(['rev-parse', '--show-toplevel'])).trim() });
  }

  private audit(entry: Record<string, unknown>): void {
    try {
      mkdirSync(dirname(this.deps.auditLog), { recursive: true });
      const line = {
        at: new Date().toISOString(),
        by: this.deps.requester,
        policy: this.deps.policy().commit,
        ...entry,
      };
      appendFileSync(this.deps.auditLog, `${JSON.stringify(line)}\n`, 'utf8');
    } catch {
      // The audit log must never break a commit; the activity list still shows it.
    }
  }
}
