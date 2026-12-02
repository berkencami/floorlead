import { describe, expect, it } from 'vitest';
import {
  briefForPrompt,
  briefId,
  briefReadReason,
  formatBrief,
  guessKind,
  isInBrief,
  managerPrompt,
  parseBrief,
  safeFileName,
  workerPrompt,
  type BriefItem,
} from '../src/index.ts';

const item = (o: Partial<BriefItem> & Pick<BriefItem, 'id' | 'kind' | 'path'>): BriefItem => ({
  name: o.path.split('/').at(-1)!,
  note: '',
  active: true,
  addedAt: 1,
  bytes: 2048,
  ...o,
});

const gdd = item({
  id: 'gdd',
  kind: 'spec',
  path: '.floorlead/brief/spec/GDD.pdf',
  pages: 12,
  text: '.floorlead/brief/spec/GDD.pdf.md',
  note: 'combat chapter matters',
});
const mock = item({
  id: 'menu',
  kind: 'reference',
  path: '.floorlead/brief/reference/menu.png',
  width: 1920,
  height: 1080,
});
const kit = item({
  id: 'ui-kit',
  kind: 'assets',
  path: '.floorlead/brief/assets/ui-kit',
  files: 42,
  listing: '.floorlead/brief/assets/ui-kit.files.md',
});

describe('brief', () => {
  it('guesses the kind of a dropped file', () => {
    expect(guessKind('GDD.pdf', false)).toBe('spec');
    expect(guessKind('notes.md', false)).toBe('spec');
    expect(guessKind('menu.PNG', false)).toBe('reference');
    expect(guessKind('icons', true)).toBe('assets');
    expect(guessKind('click.wav', false)).toBe('assets');
  });

  it('makes safe names and unique ids', () => {
    expect(safeFileName('Ürün Spec v2 (final).pdf')).toBe('Urun-Spec-v2-final.pdf');
    expect(safeFileName('...')).toBe('file');
    expect(briefId('GDD v3.pdf', new Set())).toBe('gdd-v3');
    expect(briefId('GDD v3.pdf', new Set(['gdd-v3', 'gdd-v3-2']))).toBe('gdd-v3-3');
  });

  it('round-trips the manifest and drops broken items', () => {
    expect(parseBrief(formatBrief([gdd, mock]))).toEqual([gdd, mock]);
    expect(parseBrief('{"version":1,"items":[{"id":"x"}]}')).toEqual([]);
    expect(parseBrief('nope')).toEqual([]);
  });

  it('lists the active items for prompts, by kind', () => {
    const text = briefForPrompt([
      kit,
      mock,
      gdd,
      item({ id: 'old', kind: 'spec', path: 'x.md', active: false }),
    ]);
    expect(text).toContain(
      'Specs (what to build):\n- `.floorlead/brief/spec/GDD.pdf` (gdd; 12 pages; read its text',
    );
    expect(text).toContain('— combat chapter matters');
    expect(text).toContain('(menu; 1920×1080)');
    expect(text).toContain('(ui-kit; 42 files; listing: `.floorlead/brief/assets/ui-kit.files.md`)');
    expect(text).not.toContain('old');
    expect(text.indexOf('Specs')).toBeLessThan(text.indexOf('Assets'));
    expect(briefForPrompt([])).toBe('');
  });

  it('keeps agents out of it and sends them to a PDF’s text', () => {
    expect(isInBrief('.floorlead/brief/spec/GDD.pdf')).toBe(true);
    expect(isInBrief('.floorlead\\brief')).toBe(true);
    expect(isInBrief('.floorlead/memory.md')).toBe(false);
    expect(briefReadReason('.floorlead/brief/spec/GDD.pdf', [gdd])).toMatch(/GDD\.pdf\.md/);
    expect(briefReadReason('.floorlead/brief/reference/menu.png', [gdd, mock])).toBeNull();
  });

  it('goes into the manager’s and the workers’ prompts', () => {
    const git = { commit: 'ask', push: 'never' } as Parameters<typeof managerPrompt>[0]['git'];
    const m = managerPrompt({ workspaceName: 'w', git, canHire: true, brief: [gdd, kit] });
    expect(m).toContain('## The brief');
    expect(m).toContain('a designer task in the first wave');
    expect(m).toContain('(gdd; 12 pages');
    // With nothing attached, the manager still knows where to look.
    expect(managerPrompt({ workspaceName: 'w', git, canHire: true })).toContain('.floorlead/brief/BRIEF.md');
    const w = workerPrompt({ workerId: 'designer-1', role: 'designer', workspaceName: 'w', brief: [kit] });
    expect(w).toContain('These files are read-only');
    expect(workerPrompt({ workerId: 'c', role: 'coder', workspaceName: 'w' })).not.toContain('## The brief');
  });
});
