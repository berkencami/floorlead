import { appendFileSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { TERMINAL_LIMIT_TEXT, TranscriptMeter } from '../src/main/transcriptMeter.ts';

// Shaped like Claude Code's transcript lines (trimmed).
const assistant = (id: string, usage: Record<string, number>) =>
  `${JSON.stringify({ type: 'assistant', message: { id, role: 'assistant', usage } })}\n`;
const user = `${JSON.stringify({ type: 'user', message: { role: 'user', content: 'hi' } })}\n`;

describe('TranscriptMeter', () => {
  it('adds up token use, once per message, reading only what was appended', () => {
    const file = join(mkdtempSync(join(tmpdir(), 'fl-tr-')), 'session.jsonl');
    const u = {
      input_tokens: 2,
      output_tokens: 10,
      cache_read_input_tokens: 100,
      cache_creation_input_tokens: 50,
    };
    writeFileSync(file, user + assistant('m1', u) + assistant('m1', u)); // one message on two lines
    const meter = new TranscriptMeter();
    expect(meter.update(file)).toBe(162);

    const half = assistant('m2', { input_tokens: 1, output_tokens: 1 });
    appendFileSync(file, half.slice(0, 20)); // a line still being written
    expect(meter.update(file)).toBe(162);
    appendFileSync(file, half.slice(20));
    expect(meter.update(file)).toBe(164);
    expect(meter.update(file)).toBe(164);
  });

  it('keeps counting across sessions and ignores what it cannot read', () => {
    const dir = mkdtempSync(join(tmpdir(), 'fl-tr-'));
    const a = join(dir, 'a.jsonl');
    const b = join(dir, 'b.jsonl');
    writeFileSync(a, assistant('x', { output_tokens: 5 }));
    writeFileSync(b, `not json\n${assistant('y', { output_tokens: 7 })}`);
    const meter = new TranscriptMeter();
    meter.update(a);
    expect(meter.update(b)).toBe(12);
    expect(meter.update(join(dir, 'missing.jsonl'))).toBe(12);
  });
});

describe('TERMINAL_LIMIT_TEXT', () => {
  it('spots the usage-limit messages Claude Code prints', () => {
    expect(TERMINAL_LIMIT_TEXT.test("You've hit your session limit · resets 6pm")).toBe(true);
    expect(TERMINAL_LIMIT_TEXT.test('Claude usage limit reached. Your limit will reset at 7pm')).toBe(true);
    expect(TERMINAL_LIMIT_TEXT.test('Reading the rate limiter code in src/limits.ts')).toBe(false);
  });
});
