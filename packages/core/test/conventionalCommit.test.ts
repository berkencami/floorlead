import { describe, expect, it } from 'vitest';
import { formatCommitMessage, parseCommitMessage } from '../src/index.ts';

describe('parseCommitMessage', () => {
  it.each([
    'feat: add CSV export',
    'fix(reports): handle empty rows',
    'chore(deps)!: drop Node 20',
    'docs: explain git policy\n\nLonger body\nover two lines.',
  ])('accepts %j', (text) => {
    expect(parseCommitMessage(text).ok).toBe(true);
  });

  it('parses every part', () => {
    expect(parseCommitMessage('feat(api)!: rename endpoint\r\n\r\nBody.')).toEqual({
      ok: true,
      message: { type: 'feat', scope: 'api', breaking: true, subject: 'rename endpoint', body: 'Body.' },
    });
  });

  it.each([
    ['Add CSV export', /type\(scope\)/],
    ['feature: add CSV export', /Unknown type/],
    ['feat:add CSV export', /type\(scope\)/],
    ['feat: add CSV export.', /period/],
    ['feat: add\nbody without blank line', /blank line/],
    [`feat: ${'x'.repeat(100)}`, /longer than/],
  ])('rejects %j', (text, error) => {
    const r = parseCommitMessage(text);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toMatch(error);
  });

  it.each(['Co-Authored-By: Claude <noreply@anthropic.com>', 'Generated-by: codex'])(
    'rejects agent attribution %j',
    (trailer) => {
      const r = parseCommitMessage(`feat: add export\n\nDetails.\n\n${trailer}`);
      expect(r).toEqual({ ok: false, error: 'Commits must not credit an agent or model.' });
    },
  );
});

describe('formatCommitMessage', () => {
  it('formats header and body', () => {
    expect(formatCommitMessage({ type: 'fix', scope: 'ui', subject: 'align header', body: 'Why.' })).toBe(
      'fix(ui): align header\n\nWhy.',
    );
  });

  it('throws on an invalid message', () => {
    expect(() => formatCommitMessage({ type: 'feat', subject: 'ends with a period.' })).toThrow(/period/);
  });
});
