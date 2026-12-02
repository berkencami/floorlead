import { mkdtempSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { ProjectNotes } from '../src/main/projectNotes.ts';
import { ManagerTools } from '../src/main/managerTools.ts';
import type { Team } from '../src/main/team.ts';

const day = new Date('2026-12-02T09:00:00Z');

describe('ProjectNotes', () => {
  it('keeps notes in .floorlead/memory.md, dated, without repeats', () => {
    const root = mkdtempSync(join(tmpdir(), 'fl-notes-'));
    const notes = new ProjectNotes(() => root);
    expect(notes.list()).toEqual([]);
    expect(notes.add('Tests run with  pnpm test', day)).toBe('Tests run with pnpm test (2026-12-02)');
    notes.add('Tests run with pnpm test', new Date('2026-12-03T09:00:00Z'));
    notes.add('No new dependencies', day);
    expect(notes.list()).toEqual([
      'Tests run with pnpm test (2026-12-02)',
      'No new dependencies (2026-12-02)',
    ]);
    expect(readFileSync(join(root, '.floorlead', 'memory.md'), 'utf8')).toMatch(/^# Project notes/);
    notes.remove(0);
    expect(notes.list()).toEqual(['No new dependencies (2026-12-02)']);
  });

  it('reads notes the user wrote by hand', () => {
    const root = mkdtempSync(join(tmpdir(), 'fl-notes-'));
    mkdirSync(join(root, '.floorlead'));
    writeFileSync(join(root, '.floorlead', 'memory.md'), '# Mine\n\n- Use tabs\n- Never touch vendor/\n');
    expect(new ProjectNotes(() => root).list()).toEqual(['Use tabs', 'Never touch vendor/']);
    expect(new ProjectNotes(() => null).list()).toEqual([]);
  });
});

describe('the remember tool', () => {
  it('is offered with notes and stores what the manager says', async () => {
    const kept: string[] = [];
    const tools = new ManagerTools({} as Team, 'manager', undefined, undefined, undefined, undefined, {
      add: (n) => {
        kept.push(n);
        return `${n} (2026-12-02)`;
      },
    });
    expect(tools.list('manager').map((t) => t.name)).toContain('remember');
    const r = await tools.call('manager', 'remember', { note: 'Build with pnpm build' });
    expect(r).toEqual({ text: 'Noted: Build with pnpm build (2026-12-02)', isError: false });
    expect(kept).toEqual(['Build with pnpm build']);
    expect(new ManagerTools({} as Team, 'manager').list('manager').map((t) => t.name)).not.toContain(
      'remember',
    );
  });
});
