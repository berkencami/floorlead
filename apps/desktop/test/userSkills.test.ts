import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { skillsForAgent } from '../src/main/userSkills.ts';

function skill(dir: string, name: string, extra = '', body = 'Do it well.') {
  mkdirSync(join(dir, name), { recursive: true });
  writeFileSync(
    join(dir, name, 'SKILL.md'),
    `---\nname: ${name}\ndescription: Use when testing ${name}.\n${extra}---\n${body}\n`,
  );
}

const names = (s: { name: string }[]) => s.map((x) => x.name).sort();

describe('user and workspace skills', () => {
  const user = mkdtempSync(join(tmpdir(), 'fl-uskills-'));
  const ws = mkdtempSync(join(tmpdir(), 'fl-wskills-'));
  skill(user, 'house-style'); // every worker
  skill(user, 'standup-notes', 'floorlead-for: manager\n');
  skill(user, 'api-review', 'floorlead-for: reviewer, tester\n');
  skill(user, 'wrong-name-dir'); // fine
  mkdirSync(join(user, 'mismatch'), { recursive: true });
  writeFileSync(join(user, 'mismatch', 'SKILL.md'), '---\nname: other\ndescription: x y z\n---\n');
  skill(user, 'huge', '', 'x'.repeat(30_000));
  // The workspace's own finish-task replaces the built-in one.
  skill(ws, 'finish-task', '', 'Our own way to finish.');

  it('adds them to the built-in skills of the right agents', () => {
    const coder = skillsForAgent({ kind: 'worker', role: 'coder' }, [user, ws]);
    expect(names(coder)).toEqual(['finish-task', 'house-style', 'work-lean', 'wrong-name-dir']);
    expect(coder.find((s) => s.name === 'finish-task')?.content).toMatch(/Our own way to finish/);

    const reviewer = skillsForAgent({ kind: 'worker', role: 'reviewer' }, [user, ws]);
    expect(names(reviewer)).toContain('api-review');
    expect(names(reviewer)).toContain('review-changes');

    const manager = skillsForAgent({ kind: 'manager' }, [user, ws]);
    expect(names(manager)).toEqual(['check-results', 'delegate-task', 'plan-work', 'standup-notes']);
  });

  it('skips skills whose name does not match their folder, and oversized ones', () => {
    const all = names(skillsForAgent({ kind: 'worker', role: 'coder' }, [user]));
    expect(all).not.toContain('other');
    expect(all).not.toContain('mismatch');
    expect(all).not.toContain('huge');
  });

  it('works without any user skill folders', () => {
    expect(names(skillsForAgent({ kind: 'worker', role: 'coder' }, [join(user, 'nope')]))).toEqual([
      'finish-task',
      'work-lean',
    ]);
  });
});
