import { describe, expect, it } from 'vitest';
import { checkPlan } from '../src/index.ts';

const good = `Goal: CSV export on the reports page
R1 export button downloads CSV · R2 quotes and commas are escaped
Wave 1
  T1 coder — CSV writer · files: src/export/csv.ts, src/reports/Page.tsx · verify: \`pnpm test csv\` · R1 R2
  T2 tester — tests for the writer · files: src/export/csv.test.ts · verify: \`pnpm test\` · R2
Wave 2
  T3 reviewer — review T1+T2 · after: T1, T2`;

describe('checkPlan', () => {
  it('reads tasks, waves, files, verify commands and requirements', () => {
    const r = checkPlan(good);
    expect(r.issues).toEqual([]);
    expect(r.requirements).toEqual(['R1', 'R2']);
    expect(r.tasks).toEqual([
      {
        id: 'T1',
        role: 'coder',
        title: 'CSV writer',
        wave: 1,
        files: ['src/export/csv.ts', 'src/reports/Page.tsx'],
        verify: 'pnpm test csv',
        covers: ['R1', 'R2'],
        brief: [],
      },
      {
        id: 'T2',
        role: 'tester',
        title: 'tests for the writer',
        wave: 1,
        files: ['src/export/csv.test.ts'],
        verify: 'pnpm test',
        covers: ['R2'],
        brief: [],
      },
      {
        id: 'T3',
        role: 'reviewer',
        title: 'review T1+T2',
        wave: 2,
        files: [],
        verify: null,
        covers: [],
        brief: [],
      },
    ]);
  });

  it('finds uncovered requirements, missing verify commands and shared files in a wave', () => {
    const r = checkPlan(`R1 a · R2 b · R3 c
Wave 1
  T1 coder — x · files: src/a.ts · verify: \`t\` · R1
  T2 coder — y · files: src/ · R2
  T3 coder — z · files: lib/z.ts · verify: \`t\` · R9`);
    expect(r.issues).toEqual([
      'R3 is not covered by any task.',
      'T2 has no verify command.',
      'T3 refers to R9, which the plan does not define.',
      'T1 and T2 both change src/a.ts in wave 1: run them one after another.',
    ]);
  });

  it('says how to write tasks when it cannot read any', () => {
    expect(checkPlan('Just do the export.').issues[0]).toMatch(/No tasks found/);
  });
});

describe('task titles', () => {
  it('reads the goal between the dash and the first field', () => {
    const { tasks } = checkPlan(
      'R1 export\nWave 1\n  T1 coder — add CSV export · files: src/a.ts · verify: `pnpm test` · R1\n  T2 reviewer - review T1 · after: T1',
    );
    expect(tasks.map((t) => t.title)).toEqual(['add CSV export', 'review T1']);
  });
});

describe('checkPlan with a brief', () => {
  const plan = [
    'Goal: menu from the GDD',
    'R1 main menu',
    'Wave 1',
    '  T1 designer — place the UI kit · files: src/assets/ui · verify: `ls src/assets/ui` · brief: ui-kit · R1',
    'Wave 2',
    '  T2 coder — build the menu · files: src/menu.ts · verify: `pnpm test` · brief: gdd, menu-mock, logo · R1',
  ].join('\n');

  it('reads the items each task works from', () => {
    const r = checkPlan(plan);
    expect(r.tasks.map((t) => t.brief)).toEqual([['ui-kit'], ['gdd', 'menu-mock', 'logo']]);
    expect(r.tasks[1]!.covers).toEqual(['R1']);
  });

  it('flags items the brief does not have, and assets no task places', () => {
    const r = checkPlan(plan, [
      { id: 'gdd', kind: 'spec' },
      { id: 'menu-mock', kind: 'reference' },
      { id: 'ui-kit', kind: 'assets' },
      { id: 'sfx', kind: 'assets' },
    ]);
    expect(r.issues).toEqual([
      'T2 names logo, which is not in the brief.',
      'The assets sfx are in the brief but no task uses them: have a designer place them (brief: sfx), or the user switches them off.',
    ]);
  });
});
