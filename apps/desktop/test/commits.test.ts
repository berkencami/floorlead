import { mkdirSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { defaultSettings, type GitPolicy } from '@floorlead/core';
import { beforeEach, describe, expect, it } from 'vitest';
import { Approvals } from '../src/main/approvals.ts';
import { CommitError, Committer, globMatch, type CommitRequest } from '../src/main/commits.ts';
import { Git, repoPath } from '../src/main/git.ts';

const env = { ...(process.env as Record<string, string>) };

async function repo() {
  const root = mkdtempSync(join(tmpdir(), 'fl-git-'));
  const git = new Git({ executable: 'git', cwd: root, env });
  await git.run(['init', '-q', '-b', 'main']);
  await git.run(['config', 'user.name', 'Test User']);
  await git.run(['config', 'user.email', 'test@example.com']);
  await git.run(['config', 'commit.gpgsign', 'false']);
  writeFileSync(join(root, 'a.txt'), 'a\n');
  writeFileSync(join(root, 'b.txt'), 'b\n');
  await git.run(['add', '.']);
  await git.run(['commit', '-q', '-m', 'chore: start']);
  return { root, git };
}

function committer(root: string, policy: Partial<GitPolicy> = {}) {
  const cards: Array<{ id: string; title: string; detail?: string; kind?: string }> = [];
  const approvals = new Approvals(() => undefined);
  const logged: string[] = [];
  const audit = join(mkdtempSync(join(tmpdir(), 'fl-audit-')), 'audit.log');
  const c = new Committer({
    workspacePath: () => root,
    policy: () => ({ ...defaultSettings().git, commit: 'auto', ...policy }),
    approvals,
    requester: 'manager',
    git: () => Promise.resolve({ executable: 'git', env }),
    auditLog: audit,
    log: (t) => logged.push(t),
  });
  const pending = () => {
    cards.splice(0, cards.length, ...approvals.list());
    return cards;
  };
  return { c, approvals, pending, logged, audit };
}

const req = (over: Partial<CommitRequest> = {}): CommitRequest => ({
  type: 'feat',
  subject: 'change a',
  files: ['a.txt'],
  ...over,
});

describe('Committer', () => {
  let r: Awaited<ReturnType<typeof repo>>;
  beforeEach(async () => {
    r = await repo();
  });

  it('commits only the named files, as the user, and leaves the rest alone', async () => {
    writeFileSync(join(r.root, 'a.txt'), 'a2\n');
    writeFileSync(join(r.root, 'b.txt'), 'b2\n');
    writeFileSync(join(r.root, 'staged.txt'), 's\n');
    await r.git.run(['add', 'staged.txt']); // the user's own staged work
    const { c, logged, audit } = committer(r.root);

    const res = await c.commit(req({ scope: 'core', body: 'Why it changed.' }));
    expect(res).toMatchObject({ branch: 'main', header: 'feat(core): change a' });
    expect((await r.git.run(['log', '-1', '--format=%an <%ae>%n%B'])).trim()).toBe(
      'Test User <test@example.com>\nfeat(core): change a\n\nWhy it changed.',
    );
    expect((await r.git.run(['show', '--name-only', '--format=', 'HEAD'])).trim()).toBe('a.txt');
    const status = await r.git.run(['status', '--porcelain']);
    expect(status).toMatch(/^ M b\.txt$/m);
    expect(status).toMatch(/^A {2}staged\.txt$/m);
    expect(logged[0]).toMatch(/^Committed [0-9a-f]+ on main$/);
    expect(JSON.parse(readFileSync(audit, 'utf8').trim())).toMatchObject({
      result: 'done',
      files: ['a.txt'],
    });
  });

  it('commits new files and paths from a workspace inside the repository', async () => {
    mkdirSync(join(r.root, 'app', 'src'), { recursive: true });
    writeFileSync(join(r.root, 'app', 'src', 'new.ts'), 'export {};\n');
    const { c } = committer(join(r.root, 'app'));
    await c.commit(req({ files: ['src/new.ts'] }));
    expect((await r.git.run(['show', '--name-only', '--format=', 'HEAD'])).trim()).toBe('app/src/new.ts');
  });

  it('commits from a workspace reached through a link (macOS /var → /private/var)', async () => {
    const link = join(mkdtempSync(join(tmpdir(), 'fl-link-')), 'ws');
    symlinkSync(r.root, link, 'junction');
    writeFileSync(join(r.root, 'a.txt'), 'a2\n');
    const { c } = committer(link);
    await c.commit(req());
    expect((await r.git.run(['log', '-1', '--format=%s'])).trim()).toBe('feat: change a');
  });

  it('asks the user when the policy says so, and commits nothing when they decline', async () => {
    writeFileSync(join(r.root, 'a.txt'), 'a2\n');
    const { c, approvals, pending, audit } = committer(r.root, { commit: 'ask' });

    const declined = c.commit(req());
    await until(() => pending().length === 1);
    expect(pending()[0]).toMatchObject({ title: 'Commit on main: feat: change a' });
    expect(pending()[0]?.detail).toMatch(/a\.txt/);
    approvals.answer(pending()[0]!.id, false);
    await expect(declined).rejects.toThrow(/did not approve/);
    expect((await r.git.run(['log', '--format=%s'])).trim()).toBe('chore: start');
    expect(readFileSync(audit, 'utf8')).toMatch(/"result":"declined"/);

    const approved = c.commit(req());
    await until(() => pending().length === 1);
    approvals.answer(pending()[0]!.id, true);
    await approved;
    expect((await r.git.run(['log', '-1', '--format=%s'])).trim()).toBe('feat: change a');
  });

  it('refuses when commits are off, the message is not valid, or a file has no changes', async () => {
    writeFileSync(join(r.root, 'a.txt'), 'a2\n');
    await expect(committer(r.root, { commit: 'never' }).c.commit(req())).rejects.toThrow(/does not allow/);
    const { c } = committer(r.root);
    await expect(c.commit(req({ subject: 'ends with a period.' }))).rejects.toThrow(CommitError);
    await expect(c.commit(req({ body: 'Co-Authored-By: Claude <x@y.z>' }))).rejects.toThrow(/credit/);
    await expect(c.commit(req({ files: ['b.txt'] }))).rejects.toThrow(/no changes/);
    await expect(c.commit(req({ files: ['../outside.txt'] }))).rejects.toThrow(/outside the workspace/);
    await expect(c.commit(req({ files: [] }))).rejects.toThrow(/Name the files/);
    expect((await r.git.run(['log', '--format=%s'])).trim()).toBe('chore: start');
  });

  it('says so when the workspace is not a git repository', async () => {
    const plain = mkdtempSync(join(tmpdir(), 'fl-plain-'));
    writeFileSync(join(plain, 'a.txt'), 'a\n');
    await expect(committer(plain).c.commit(req())).rejects.toThrow(/not a git repository/);
  });
});

describe('pushing', () => {
  let r: Awaited<ReturnType<typeof repo>>;
  beforeEach(async () => {
    r = await repo();
    const bare = mkdtempSync(join(tmpdir(), 'fl-origin-'));
    await new Git({ executable: 'git', cwd: bare, env }).run(['init', '-q', '--bare']);
    await r.git.run(['remote', 'add', 'origin', bare]);
    await r.git.run(['switch', '-q', '-c', 'feature/x']);
    writeFileSync(join(r.root, 'a.txt'), 'a2\n');
    await r.git.run(['commit', '-q', '-am', 'feat: change a']);
  });

  it('refuses when pushing is off, on a protected branch and during a run', async () => {
    await expect(committer(r.root).c.push(false)).rejects.toThrow(/does not allow pushing/);
    const { c } = committer(r.root, { push: 'auto' });
    await expect(c.push(true)).rejects.toThrow(/Runs never push/);
    await r.git.run(['switch', '-q', 'main']);
    await expect(c.push(false)).rejects.toThrow(/main is a protected branch/);
    await r.git.run(['switch', '-q', '-c', 'release/1.0']);
    await expect(
      committer(r.root, { push: 'auto', protectedBranches: ['release/*'] }).c.push(false),
    ).rejects.toThrow(/protected/);
  });

  it('asks, then pushes a new branch with its upstream, and says when there is nothing to push', async () => {
    const { c, approvals, pending, audit } = committer(r.root, { push: 'ask' });
    const pushed = c.push(false);
    await until(() => pending().length === 1);
    expect(pending()[0]).toMatchObject({ title: 'Push feature/x to origin (new branch)', kind: 'push' });
    expect(pending()[0]?.detail).toMatch(/feat: change a/);
    approvals.answer(pending()[0]!.id, true);
    await expect(pushed).resolves.toEqual({ branch: 'feature/x', commits: 2 });
    expect((await r.git.upstream())?.trim()).toBe('origin/feature/x');
    expect(readFileSync(audit, 'utf8')).toMatch(/"action":"push","result":"done"/);
    await expect(committer(r.root, { push: 'auto' }).c.push(false)).rejects.toThrow(/nothing to push/);
  });
});

describe('reviewing changes', () => {
  it('lists, diffs and reverts changed and new files', async () => {
    const { root, git } = await repo();
    writeFileSync(join(root, 'a.txt'), 'a\nmore\n');
    writeFileSync(join(root, 'new.txt'), 'hello\n');
    expect(await git.changes()).toEqual([
      { path: 'a.txt', status: ' M' },
      { path: 'new.txt', status: '??' },
    ]);
    expect(await git.diffFile('a.txt')).toMatch(/^\+more$/m);
    expect(await git.diffFile('new.txt')).toMatch(/^\+hello$/m);
    await git.revertFile('a.txt');
    await git.revertFile('new.txt');
    expect(await git.changes()).toEqual([]);
    // Line endings follow the user's git config (core.autocrlf on Windows).
    expect(readFileSync(join(root, 'a.txt'), 'utf8').replace(/\r\n/g, '\n')).toBe('a\n');
  });
});

describe('globMatch', () => {
  it('matches branch patterns', () => {
    expect(globMatch('release/*', 'release/1.0')).toBe(true);
    expect(globMatch('main', 'main')).toBe(true);
    expect(globMatch('main', 'maintenance')).toBe(false);
    expect(globMatch('release/*', 'feature/release')).toBe(false);
  });
});

describe('repoPath', () => {
  it('maps paths to the repo-relative form git prints', () => {
    const root = join(tmpdir(), 'r');
    expect(repoPath(root, 'src/a.ts')).toBe('src/a.ts');
    expect(repoPath(root, join(root, 'src', 'a.ts'))).toBe('src/a.ts');
    expect(repoPath(root, '../x')).toBeNull();
    expect(repoPath(root, '.')).toBeNull();
  });
});

async function until(check: () => boolean): Promise<void> {
  const end = Date.now() + 5000;
  while (!check()) {
    if (Date.now() > end) throw new Error('timed out');
    await new Promise((res) => setTimeout(res, 10));
  }
}
