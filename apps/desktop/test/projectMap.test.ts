import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { defaultSettings } from '@floorlead/core';
import { describe, expect, it } from 'vitest';
import { HookRouter } from '../src/main/hookRouter.ts';
import type { ManagerTools } from '../src/main/managerTools.ts';
import { Offices } from '../src/main/offices.ts';
import { ProjectMapStore } from '../src/main/projectMap.ts';

const folder = (name: string) => mkdtempSync(join(tmpdir(), `fl-${name}-`));
const env = { ...(process.env as Record<string, string>) };
const MAP =
  '# Shop: project map\n## Overview\nA shop.\n## Build, test and run\n`npm test`\n## Layout\n- `src/`\n';

function repo(): string {
  const root = folder('maprepo');
  const git = (...a: string[]) => execFileSync('git', a, { cwd: root, stdio: 'pipe' });
  git('init', '-q', '-b', 'main');
  git('config', 'user.name', 'T');
  git('config', 'user.email', 't@example.com');
  git('config', 'commit.gpgsign', 'false');
  writeFileSync(join(root, 'a.ts'), 'a\n');
  git('add', '.');
  git('commit', '-q', '-m', 'chore: start');
  return root;
}

const store = (dir: string, root: () => string | null) =>
  new ProjectMapStore({ dir, root, git: () => Promise.resolve({ executable: 'git', env }), now: () => 1000 });

describe('ProjectMapStore', () => {
  it('keeps the map out of the project, and lists what changed since it was made', async () => {
    const root = repo();
    const dir = folder('maps');
    const s = store(dir, () => root);
    expect(await s.refresh()).toBeNull();
    expect(s.current()).toBeNull();

    const saved = await s.save(`Here it is:\n${MAP}`);
    expect(saved).toMatchObject({ text: `${MAP}`, at: 1000, changed: [] });
    expect(saved.commit).toMatch(/^[0-9a-f]{40}$/);
    expect(existsSync(join(root, '.floorlead'))).toBe(false);

    writeFileSync(join(root, 'a.ts'), 'changed\n');
    writeFileSync(join(root, 'b.ts'), 'new\n');
    expect([...((await s.refresh())?.changed ?? [])].sort()).toEqual(['a.ts', 'b.ts']);
    expect(s.current()?.changed).toHaveLength(2);
  });

  it('finds a git project by its first commit, wherever the folder is', async () => {
    const root = repo();
    const dir = folder('maps');
    await store(dir, () => root).save(MAP);
    const moved = join(folder('moved'), 'shop');
    cpSync(root, moved, { recursive: true });
    expect((await store(dir, () => moved).refresh())?.text).toBe(MAP);
  });

  it('works without git, by path, and keeps the user edits', async () => {
    const plain = folder('plain');
    const s = store(folder('maps'), () => plain);
    const saved = await s.save(MAP);
    expect(saved).toMatchObject({ commit: '', changed: [] });
    const edited = await s.edit(`${MAP}## Pitfalls\n- none\n`);
    expect(edited.text).toMatch(/## Pitfalls/);
    expect(store(folder('maps'), () => null).current()).toBeNull();
  });

  it('says so when the commit it describes is gone', async () => {
    const root = repo();
    const dir = folder('maps');
    const s = store(dir, () => root);
    await s.save(MAP);
    const [key] = execFileSync('git', ['rev-list', '--max-parents=0', 'HEAD'], { cwd: root })
      .toString()
      .split('\n');
    const file = join(dir, `git-${key!.slice(0, 16)}`, 'map.json');
    const m = JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>;
    writeFileSync(file, JSON.stringify({ ...m, commit: 'f'.repeat(40) }));
    expect((await s.refresh())?.changed[0]).toMatch(/no longer in this repository/);
  });
});

describe('mapping a project from the office', () => {
  it('hires a mapper, saves its map, and lets it go when the user started it', async () => {
    const fake = fileURLToPath(new URL('./fixtures/fake-cli.cjs', import.meta.url));
    const offices = new Offices({
      router: new HookRouter('t'.repeat(64), () => undefined),
      endpoint: 'unused',
      token: 't'.repeat(64),
      hookCommand: 'hook',
      mcpBridge: { command: 'node', args: [] },
      agentsDir: folder('agents'),
      mapsDir: folder('maps'),
      settings: defaultSettings,
      isPackaged: false,
      workerLauncher: () => ({ executable: process.execPath, prefixArgs: [fake] }),
      onChange: () => undefined,
      onManagerData: () => undefined,
    });
    const office = offices.get(offices.open(repo()))!;
    await office.map!.refresh();
    expect(office.snapshot().projectMap).toEqual({ exists: false, mapping: false, changed: 0, lines: 0 });

    // The manager has the tool.
    const tools = (office as unknown as { tools: ManagerTools }).tools;
    expect(tools.list(office.agentKey('manager')).map((t) => t.name)).toContain('map_project');

    // The fake CLI echoes its task back; the task holds the map's headings, so it reads as a map.
    const id = await office.mapProject(true);
    expect(id).toBe('mapper-1');
    expect(office.snapshot().projectMap?.mapping).toBe(true);
    await expect(office.mapProject(true)).rejects.toThrow(/already mapping/);
    await office.team.wait(id, 10_000);
    // Saving runs a few git commands, which are slow on CI's Windows machines.
    await expect.poll(() => office.snapshot().projectMap?.exists, { timeout: 20_000 }).toBe(true);
    expect(office.snapshot().projectMap).toMatchObject({ mapping: false, changed: 0 });
    expect(await office.mapText()).toMatch(/^# <project name>: project map/);
    expect(office.team.list().some((w) => w.id === id)).toBe(false);
    office.team.stopAll();
  }, 60_000);
});
