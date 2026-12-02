import { describe, expect, it } from 'vitest';
import {
  chooseWorkerCli,
  decideToolUse,
  decideWorkerToolUse,
  defaultSettings,
  managerPrompt,
  workerPrompt,
  type ToolCall,
} from '../src/index.ts';

// Like the app's check: relative paths resolve inside the workspace (/ws).
const inside = (p: string) =>
  !/^([a-z]:)?[\\/]/i.test(p) ? !p.startsWith('..') : p.startsWith('/ws/') || p === '/ws';
const decide = (call: ToolCall) => decideWorkerToolUse(call, inside);
const bash = (command: string): ToolCall => ({ name: 'Bash', class: 'shell', input: { command } });
const edit = (file_path: string): ToolCall => ({ name: 'Edit', class: 'write', input: { file_path } });

describe('worker policy', () => {
  it('allows edits inside the workspace and denies them outside', () => {
    expect(decide(edit('/ws/src/a.ts')).action).toBe('allow');
    expect(decide(edit('/etc/hosts'))).toMatchObject({ action: 'deny', reason: /outside the workspace/ });
    expect(decide({ name: 'Write', class: 'write', input: {} }).action).toBe('deny');
  });

  it.each(['git commit -m x', 'npm test && git push', 'bash -c "git reset --hard"'])(
    'denies git writes: %j',
    (cmd) => expect(decide(bash(cmd))).toMatchObject({ action: 'deny', reason: /git writes/ }),
  );

  it.each(['npm install left-pad', 'pnpm add zod', 'pip install requests', 'curl https://x.dev', 'wget x'])(
    'asks before reaching outside the project: %j',
    (cmd) => expect(decide(bash(cmd)).action).toBe('ask'),
  );

  it.each(['npm test', 'pnpm build', 'rm -rf dist', 'echo hi > out.txt', 'git status', 'git diff'])(
    'allows ordinary work: %j',
    (cmd) => expect(decide(bash(cmd)).action).toBe('allow'),
  );

  it.each([
    'rm -rf /home/me/other-project',
    'rm -rf ~/other-project',
    'echo x > /etc/hosts',
    'cp a.txt ../sibling/a.txt',
    'cd /tmp && rm -rf build',
    'cd .. && touch x',
    'mv src $HOME/backup',
    'del %USERPROFILE%\\notes.txt',
    'bash -c "rm -rf /var/lib/x"',
    'sed -i s/a/b/ /etc/config',
    'tee ~/.bashrc',
  ])('asks before writing outside the workspace: %j', (cmd) => {
    expect(decide(bash(cmd))).toMatchObject({ action: 'ask', reason: /writes outside the workspace/ });
  });

  it.each([
    'rm -rf node_modules dist',
    'cp src/a.ts src/b.ts',
    'mkdir -p /ws/build/out',
    'cd packages/core && rm -rf dist',
    'cd /ws/app && touch x',
    'echo done > /dev/null',
    'cat /etc/hosts',
    'ls ~',
    "sed -i 's/a/b/' src/a.ts",
    'npm test 2>&1 | tee test.log',
  ])('keeps allowing writes inside the workspace and reads anywhere: %j', (cmd) => {
    expect(decide(bash(cmd)).action).toBe('allow');
  });

  it("counts a shell tool's working folder (Gemini dir_path) like a cd", () => {
    const sh = (command: string, dir_path: string): ToolCall => ({
      name: 'run_shell_command',
      class: 'shell',
      input: { command, dir_path },
    });
    expect(decide(sh('rm -rf build', '/home/me/other')).action).toBe('ask');
    expect(decide(sh('rm -rf build', 'packages/core')).action).toBe('allow');
    expect(decide(sh('ls -la', '/home/me/other')).action).toBe('allow');
  });

  it('reads PowerShell command lines with Windows paths intact', () => {
    const ps = (command: string): ToolCall => ({ name: 'PowerShell', class: 'shell', input: { command } });
    expect(decide(ps('Remove-Item -Recurse C:\\Users\\me\\Documents'))).toMatchObject({
      action: 'ask',
      reason: /C:\\Users\\me\\Documents/,
    });
    expect(decide(ps('Remove-Item -Recurse .\\dist')).action).toBe('allow');
    expect(decide(bash('powershell -Command "Remove-Item C:\\Temp\\x"')).action).toBe('ask');
  });

  // From a real run: a designer copying icons out of the brief was asked for approval each time.
  it.each([
    'mkdir -p Tidy/Assets && cd .floorlead/brief/assets && cp add-24.png check-on-24.png ../../../Tidy/Assets/',
    'cp "$SRC/add-24.png" Tidy/Assets/add-24.png',
    'cp a.png "Tidy/Assets/$name"',
    'cd src && cd ../tests && touch x.cs',
    'dotnet new sln -n Tidy',
    'dotnet add Tidy/Tidy.csproj reference Tidy.Core/Tidy.Core.csproj',
  ])('allows project work that only looked like it left the workspace: %j', (cmd) => {
    expect(decide(bash(cmd)).action).toBe('allow');
  });

  it.each([
    'cd src && cp a ../../out/a',
    'cd src && cd .. && cd .. && touch x',
    'cd /tmp && cd ws && touch x',
    'cp a.png "$TEMP/designer1"',
    'dotnet add package Newtonsoft.Json',
    'dotnet new install Some.Templates',
  ])('still asks: %j', (cmd) => {
    expect(decide(bash(cmd)).action).toBe('ask');
  });

  it('reads PowerShell copies with variables', () => {
    const ps = (command: string): ToolCall => ({ name: 'PowerShell', class: 'shell', input: { command } });
    expect(decide(ps('Copy-Item "$src\\add-24.png" "Tidy\\Assets\\add-24.png"')).action).toBe('allow');
    expect(decide(ps('Copy-Item a.png "$env:TEMP\\x.png"')).action).toBe('ask');
  });

  it('denies MCP tools and unparseable commands', () => {
    expect(decide({ name: 'mcp__x__y', class: 'mcp', input: {} }).action).toBe('deny');
    expect(decide(bash('echo "unterminated')).action).toBe('deny');
    expect(decide({ name: 'Bash', class: 'shell', input: {} }).action).toBe('deny');
  });
});

describe('chooseWorkerCli', () => {
  const s = defaultSettings();
  const only =
    (...ids: string[]) =>
    (cli: string) =>
      ids.includes(cli);

  it('uses the role default when it is available', () => {
    expect(chooseWorkerCli(s, 'artist', only('claude', 'codex'))).toEqual({ cli: 'codex', model: 'default' });
  });

  it('falls back when the role default is missing', () => {
    expect(chooseWorkerCli(s, 'artist', only('claude'))).toEqual({
      cli: 'claude',
      model: 'default',
      fallbackFrom: 'codex',
    });
  });

  it('honours a requested CLI and unknown roles', () => {
    expect(chooseWorkerCli(s, 'coder', only('claude', 'gemini'), 'gemini')?.cli).toBe('gemini');
    expect(chooseWorkerCli(s, 'translator', only('claude'))?.cli).toBe('claude');
  });

  it('keeps the role model only for the role CLI', () => {
    const custom = { ...s, roles: { ...s.roles, coder: { cli: 'claude', model: 'opus' } } };
    expect(chooseWorkerCli(custom, 'coder', only('claude'))?.model).toBe('opus');
    expect(chooseWorkerCli(custom, 'coder', only('claude', 'codex'), 'codex')?.model).toBe('default');
  });

  it('returns null when nothing is available', () => {
    expect(chooseWorkerCli(s, 'coder', only())).toBeNull();
  });
});

describe('prompts', () => {
  it('describes the team tools only when hiring is possible', () => {
    const git = s().git;
    expect(managerPrompt({ workspaceName: 'w', git, canHire: true })).toMatch(/`hire`/);
    expect(managerPrompt({ workspaceName: 'w', git, canHire: false })).not.toMatch(/`hire`/);
  });

  it('tells the manager how it may commit, per the git policy', () => {
    const prompt = (commit: 'never' | 'ask' | 'auto') =>
      managerPrompt({ workspaceName: 'w', git: { ...s().git, commit }, canHire: true });
    expect(prompt('never')).toMatch(/Committing is off/);
    expect(prompt('never')).not.toMatch(/`commit`/);
    expect(prompt('ask')).toMatch(/`commit` tool[\s\S]*approves each commit/);
    expect(prompt('auto')).toMatch(/without asking/);
  });

  it('tells a worker who it is and how to report', () => {
    const p = workerPrompt({ workerId: 'coder-1', role: 'coder', workspaceName: 'w' });
    expect(p).toMatch(/coder-1/);
    expect(p).toMatch(/report/);
    expect(p).not.toMatch(/AGENTS\.md/);
  });

  it("points workers at the project's guides, DESIGN.md only for visual work and review", () => {
    const files = ['AGENTS.md', 'DESIGN.md'];
    const coder = workerPrompt({ workerId: 'c', role: 'coder', workspaceName: 'w', projectFiles: files });
    expect(coder).toMatch(/`AGENTS\.md` says how to build and test/);
    expect(coder).not.toMatch(/DESIGN\.md/);
    const designer = workerPrompt({
      workerId: 'd',
      role: 'designer',
      workspaceName: 'w',
      projectFiles: files,
    });
    expect(designer).toMatch(/`DESIGN\.md` says how the product looks/);
  });
});

function s() {
  return defaultSettings();
}

describe('file locks', () => {
  it('lets one worker at a time change a file, through write tools and shell commands', () => {
    const held = new Map<string, string>();
    const actor = (id: string) => ({
      kind: 'worker' as const,
      isInsideWorkspace: inside,
      claim: (p: string) => {
        const holder = held.get(p);
        if (holder && holder !== id) return holder;
        held.set(p, id);
        return null;
      },
    });
    expect(decideToolUse(actor('coder-1'), edit('src/a.ts')).action).toBe('allow');
    expect(decideToolUse(actor('coder-2'), edit('src/a.ts'))).toMatchObject({
      action: 'deny',
      reason: /src\/a\.ts is being changed by coder-1/,
    });
    expect(decideToolUse(actor('coder-2'), bash('echo x > src/a.ts')).action).toBe('deny');
    expect(decideToolUse(actor('coder-2'), bash('cat src/a.ts')).action).toBe('allow');
    expect(decideToolUse(actor('coder-1'), edit('src/a.ts')).action).toBe('allow');
    // A refused call claims nothing.
    expect(decideToolUse(actor('coder-2'), edit('/etc/hosts')).action).toBe('deny');
    expect(held.has('/etc/hosts')).toBe(false);
  });
});
