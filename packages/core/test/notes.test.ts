import { describe, expect, it } from 'vitest';
import { cleanNote, formatNotes, notesForPrompt, parseNotes } from '../src/manager/notes.ts';
import { managerPrompt } from '../src/manager/prompt.ts';
import { defaultSettings } from '../src/settings/settings.ts';
import { workerPrompt } from '../src/workers/prompt.ts';

describe('project notes', () => {
  it('reads back what it writes, and only list items', () => {
    const notes = ['Tests run with pnpm test (2026-12-02)', 'No new dependencies (2026-12-02)'];
    expect(parseNotes(formatNotes(notes))).toEqual(notes);
    expect(parseNotes('# Title\nsome text\n* starred\n  - indented  \n')).toEqual(['starred', 'indented']);
    expect(parseNotes(formatNotes([]))).toEqual([]);
  });

  it('keeps a note to one dated line of bounded length', () => {
    const d = new Date('2026-12-02T10:00:00Z');
    expect(cleanNote('  build with\n  pnpm build  ', d)).toBe('build with pnpm build (2026-12-02)');
    expect(cleanNote('x'.repeat(1000), d).length).toBeLessThan(420);
  });

  it('keeps the newest notes when they do not all fit', () => {
    const notes = Array.from({ length: 10 }, (_, i) => `note ${i} ${'.'.repeat(20)}`);
    const text = notesForPrompt(notes, 100);
    expect(text).toContain('note 9');
    expect(text).not.toContain('note 0');
    expect(notesForPrompt([])).toBe('');
  });

  it('puts the notes in the manager and worker prompts', () => {
    const git = defaultSettings().git;
    expect(managerPrompt({ workspaceName: 'w', git, canHire: true, notes: ['Use tabs'] })).toMatch(
      /## Project notes[\s\S]*- Use tabs/,
    );
    const plain = managerPrompt({ workspaceName: 'w', git, canHire: true });
    expect(plain).not.toMatch(/## Project notes/);
    expect(plain).toMatch(/`remember`/);
    expect(
      workerPrompt({ workerId: 'coder-1', role: 'coder', workspaceName: 'w', notes: ['Use tabs'] }),
    ).toMatch(/learned about this project[\s\S]*- Use tabs/);
  });
});
