import { describe, expect, it } from 'vitest';
import {
  decideToolUse,
  decideManagerToolUse,
  decideWorkerToolUse,
  shellCommandOf,
  writeTargetsOf,
  type ToolCall,
} from '../src/index.ts';

const bash = (command: string): ToolCall => ({ name: 'Bash', class: 'shell', input: { command } });
const verdict = (call: ToolCall) => decideManagerToolUse(call).action;

describe('manager: git writes are denied', () => {
  it.each([
    'git commit -m "x"',
    'git push origin main',
    'git checkout -b feature',
    'git switch main',
    'git reset --hard HEAD~1',
    'git rebase -i main',
    'git stash',
    'git add .',
    'git clean -fd',
    'git tag v1',
    'git branch -D old',
    'git branch new-feature',
    'git config user.email a@b.c',
    'git remote add origin url',
    'git worktree add ../x',
    'git -C ../other commit -m x',
    'git -c user.name=x commit -m y',
    '/usr/bin/git commit -m x',
    '"C:\\Program Files\\Git\\cmd\\git.exe" push',
    'GIT.EXE push',
    'GIT_AUTHOR_NAME=x git commit -m y',
    'sudo -u bob git push',
    'env -i FOO=1 git push',
    'timeout 30 git fetch',
    'ls && git commit -m x',
    'echo $(git commit -m x)',
    'bash -c "git push"',
    "sh -lc 'cd repo && git commit -m x'",
    'pwsh -Command "git push"',
    'powershell.exe -c git reset --hard',
    'cmd /c git commit -m x',
    'eval "git push"',
    'xargs -n1 git rm',
  ])('denies %j', (cmd) => {
    const d = decideManagerToolUse(bash(cmd));
    expect(d.action).toBe('deny');
    if (d.action === 'deny') expect(d.reason).toMatch(/git writes/);
  });
});

describe('manager: read-only git and shell are allowed', () => {
  it.each([
    'git status',
    'git log --oneline -20',
    'git diff HEAD~1 -- src',
    'git show HEAD:package.json',
    'git branch',
    'git branch -a --list',
    'git branch --show-current',
    'git tag --list',
    'git tag',
    'git config --get user.email',
    'git config user.email',
    'git config list',
    'git remote -v',
    'git stash list',
    'git worktree list',
    'git -C ../other status',
    'git blame src/a.ts',
    'git grep -n TODO',
    'ls -la && cat README.md | head -20',
    'grep -rn "git push" docs',
    'echo "git commit is how you save" > /dev/null',
    'npm test 2>&1',
    'pnpm run build 2>/dev/null',
    'rg TODO src >$null',
    'find . -name "*.ts" -not -path "./node_modules/*"',
    "cat <<'EOF'\ngit push --force\nEOF",
    'Get-ChildItem -Recurse | Select-String "TODO"',
    'curl -s https://example.com',
    'tar -tzf archive.tgz',
    'prettier --check .',
    'npm ls',
  ])('allows %j', (cmd) => {
    expect(verdict(bash(cmd))).toBe('allow');
  });
});

describe('manager: shell file writes are denied', () => {
  it.each([
    'echo hi > notes.txt',
    'cat a >> b',
    'ls &> out.log',
    'rm -rf dist',
    'mv a b',
    'cp a b',
    'mkdir x',
    'touch x',
    'tee out.txt < in.txt',
    'sed -i "s/a/b/" file',
    'sed -i.bak s/a/b/ file',
    "perl -pi -e 's/a/b/' file",
    'awk -i inplace "{print}" file',
    'npm install lodash',
    'pnpm add -D vitest',
    'pip install requests',
    'curl -o file.zip https://x',
    'wget -O f https://x',
    'tar -xzf a.tgz',
    'unzip a.zip',
    'prettier --write .',
    'npx prettier --write src',
    'eslint --fix .',
    'black .',
    'Set-Content -Path a.txt -Value x',
    'Remove-Item -Recurse dist',
    'New-Item -ItemType File x',
    'Out-File -FilePath x',
    'del /q file.txt',
    'bash -c "echo x > y"',
    'echo $(rm -rf x)',
  ])('denies %j', (cmd) => {
    const d = decideManagerToolUse(bash(cmd));
    expect(d.action).toBe('deny');
    if (d.action === 'deny') expect(d.reason).toMatch(/does not change project files/);
  });
});

describe('manager: other tools', () => {
  it('denies edit tools', () => {
    expect(verdict({ name: 'Edit', class: 'write', input: { file_path: 'a.ts' } })).toBe('deny');
  });

  it('allows reading and Floorlead MCP tools, denies other MCP servers', () => {
    expect(verdict({ name: 'Read', class: 'read', input: { file_path: 'a.ts' } })).toBe('allow');
    expect(verdict({ name: 'mcp__floorlead__hire', class: 'mcp', input: {} })).toBe('allow');
    expect(verdict({ name: 'mcp__filesystem__write_file', class: 'mcp', input: {} })).toBe('deny');
  });

  it('denies shell commands it cannot read or parse', () => {
    expect(verdict({ name: 'Bash', class: 'shell', input: {} })).toBe('deny');
    expect(verdict(bash("echo 'oops"))).toBe('deny');
  });

  it('reads argv-style commands (Codex)', () => {
    expect(shellCommandOf({ command: ['bash', '-lc', 'git push'] })).toBe("bash -lc 'git push'");
    expect(verdict({ name: 'shell', class: 'shell', input: { command: ['bash', '-lc', 'git push'] } })).toBe(
      'deny',
    );
    expect(verdict({ name: 'shell', class: 'shell', input: { command: ['git', 'status'] } })).toBe('allow');
  });
});

describe('apply_patch (Codex)', () => {
  const patch = [
    '*** Begin Patch',
    '*** Update File: src/a.ts',
    '@@',
    '-old',
    '+new',
    '*** Add File: src/b.ts',
    '+hello',
    '*** End Patch',
  ].join('\n');

  it('reads every file a patch changes', () => {
    expect(writeTargetsOf({ command: patch })).toEqual(['src/a.ts', 'src/b.ts']);
    expect(writeTargetsOf({ file_path: 'x.ts' })).toEqual(['x.ts']);
    expect(writeTargetsOf({ command: 'nothing here' })).toEqual([]);
  });

  it('lets a worker patch files inside the workspace, not outside', () => {
    const inside = (p: string) => !p.startsWith('/etc');
    const call = (command: string) => ({ name: 'apply_patch', class: 'write' as const, input: { command } });
    expect(decideWorkerToolUse(call(patch), inside)).toEqual({ action: 'allow' });
    const out = decideWorkerToolUse(
      call('*** Begin Patch\n*** Add File: /etc/hosts\n+x\n*** End Patch'),
      inside,
    );
    expect(out.action).toBe('deny');
  });
});

describe('the brief is read-only for workers', () => {
  const worker = {
    kind: 'worker' as const,
    isInsideWorkspace: () => true,
    isReadOnly: (p: string) => p.replace(/\\/g, '/').includes('.floorlead/brief/'),
  };
  it('denies edits and shell writes inside it, and allows copying out of it', () => {
    expect(
      decideToolUse(worker, {
        name: 'Edit',
        class: 'write',
        input: { file_path: '.floorlead/brief/spec/gdd.md' },
      }),
    ).toMatchObject({ action: 'deny' });
    expect(
      decideToolUse(worker, {
        name: 'Bash',
        class: 'shell',
        input: { command: 'rm -rf .floorlead/brief/assets/kit' },
      }),
    ).toMatchObject({ action: 'deny' });
    expect(
      decideToolUse(worker, {
        name: 'Bash',
        class: 'shell',
        input: { command: 'cp -r .floorlead/brief/assets/kit src/assets/ui' },
      }),
    ).toEqual({ action: 'allow' });
  });

  it('follows a cd into it', () => {
    const sh = (command: string) =>
      decideToolUse(worker, { name: 'Bash', class: 'shell', input: { command } });
    expect(sh('cd .floorlead/brief/assets && rm -rf kit')).toMatchObject({ action: 'deny' });
    expect(sh('cd .floorlead/brief/assets && cp a.png ../../../src/a.png')).toEqual({ action: 'allow' });
  });
});
