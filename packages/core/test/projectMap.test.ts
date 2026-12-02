import { describe, expect, it } from 'vitest';
import {
  cleanMap,
  defaultSettings,
  looksLikeMap,
  managerPrompt,
  MAP_MAX_CHARS,
  mapForManager,
  mapForWorker,
  mapperTask,
  workerPrompt,
  type ProjectMapInfo,
} from '../src/index.ts';

const MAP = [
  '# Tidy: project map',
  '## Overview',
  'A WPF to-do app on .NET 6.',
  '## Build, test and run',
  '`dotnet build Tidy.sln`, `dotnet test Tidy.sln`.',
  '## Layout',
  '- `Tidy/`: the app. `Tidy.Core/`: tasks and storage. `Tidy.Tests/`: xUnit tests.',
  '## Key parts',
  '- `Tidy.Core/TaskStore.cs`: saves tasks to %LOCALAPPDATA%\\Tidy\\tasks.json.',
].join('\n');

const map = (changed: string[] = []): ProjectMapInfo => ({
  text: MAP,
  at: Date.UTC(2026, 11, 1),
  commit: '3f0d1b8aa11',
  changed,
});

describe('a mapper message as a map', () => {
  it('drops talk and fences around the map, and cuts it to size', () => {
    expect(cleanMap(`Here is the map:\n\n${MAP}\n`)).toBe(MAP);
    expect(cleanMap(`\`\`\`markdown\n${MAP}\n\`\`\``)).toBe(MAP);
    const long = cleanMap(`${MAP}\n${'- a line that goes on\n'.repeat(3000)}`);
    expect(long.length).toBeLessThan(MAP_MAX_CHARS + 100);
    expect(long).toMatch(/cut to size/);
  });

  it('tells a map from an excuse', () => {
    expect(looksLikeMap(MAP)).toBe(true);
    expect(looksLikeMap('I could not read the project: permission denied.')).toBe(false);
  });
});

describe('the map in prompts', () => {
  it('asks the manager to map first when there is no map', () => {
    expect(mapForManager(null)).toMatch(/no map of this project yet[\s\S]*map_project/);
  });

  it('gives the manager the map, its age and what changed since', () => {
    const now = Date.UTC(2026, 11, 3);
    const fresh = mapForManager(map(), now);
    expect(fresh).toMatch(/Made 2 days ago at commit 3f0d1b8\. Nothing has changed since/);
    expect(fresh).toContain('`Tidy.Core/TaskStore.cs`');
    const old = mapForManager(map(['Tidy/MainWindow.xaml', 'Tidy/App.xaml']), now);
    expect(old).toMatch(/2 files changed since:\n- Tidy\/MainWindow\.xaml\n- Tidy\/App\.xaml/);
    expect(old).toMatch(/call `map_project` first/);
    const many = mapForManager(map(Array.from({ length: 45 }, (_, i) => `f${i}.ts`)), now);
    expect(many).toMatch(/…and 5 more/);
  });

  it('gives workers the map, and nothing without one', () => {
    expect(mapForWorker(null)).toBe('');
    expect(mapForWorker(map(['a.ts']))).toMatch(/do not survey the project[\s\S]*a\.ts[\s\S]*# Tidy/);
  });

  it('puts it in the manager prompt only where the office keeps maps', () => {
    const base = { workspaceName: 'tidy', git: defaultSettings().git, canHire: true };
    expect(managerPrompt(base)).not.toContain('## Project map');
    expect(managerPrompt({ ...base, map: null })).toMatch(/## Project map\nThere is no map/);
    expect(managerPrompt({ ...base, map: map() })).toContain('# Tidy: project map');
  });

  it('puts it in a worker prompt, and makes the mapper end with the map', () => {
    const w = { workerId: 'coder-1', role: 'coder', workspaceName: 'tidy', map: map() };
    expect(workerPrompt(w)).toContain('# Tidy: project map');
    expect(workerPrompt(w)).toMatch(/Your final message is your report/);
    const m = workerPrompt({ ...w, workerId: 'mapper-1', role: 'mapper' });
    expect(m).not.toContain('# Tidy: project map');
    expect(m).toMatch(/Your final message is the map/);
  });
});

describe('the mapper task', () => {
  it('maps from scratch, or updates from the changed files', () => {
    const first = mapperTask(null);
    expect(first).toMatch(/^Map this project/);
    expect(first).toMatch(/## Build, test and run[\s\S]*## Pitfalls/);
    expect(first).toMatch(/Change no files/);
    const update = mapperTask(map(['Tidy/MainWindow.xaml']));
    expect(update).toMatch(/^Update the project map/);
    expect(update).toMatch(/- Tidy\/MainWindow\.xaml/);
    expect(update).toMatch(/The current map:\n\n# Tidy: project map/);
  });
});
