import { describe, expect, it } from 'vitest';
import { parseSkill, SKILLS, skillsFor } from '../src/index.ts';

const names = (s: readonly { name: string }[]) => s.map((x) => x.name).sort();

describe('built-in skills', () => {
  it('loads every skill with its frontmatter', () => {
    expect(names(SKILLS)).toEqual([
      'check-results',
      'delegate-task',
      'finish-task',
      'follow-design',
      'place-assets',
      'plan-work',
      'review-changes',
      'work-lean',
    ]);
    for (const s of SKILLS) {
      expect(s.description.length, s.name).toBeGreaterThan(40);
      expect(s.content.startsWith('---'), s.name).toBe(true);
    }
  });

  it('stays small: skills cost context whenever they are used', () => {
    for (const s of SKILLS) {
      // Agent Skills guidance: names ≤ 64 chars, descriptions ≤ 1024 chars.
      expect(s.name).toMatch(/^[a-z0-9-]{1,64}$/);
      expect(s.description.length, s.name).toBeLessThanOrEqual(1024);
      expect(s.content.split('\n').length, s.name).toBeLessThanOrEqual(60);
    }
  });

  it('gives the manager its skills and each worker the ones for its role', () => {
    expect(names(skillsFor({ kind: 'manager' }))).toEqual(['check-results', 'delegate-task', 'plan-work']);
    expect(names(skillsFor({ kind: 'worker', role: 'coder' }))).toEqual(['finish-task', 'work-lean']);
    expect(names(skillsFor({ kind: 'worker', role: 'reviewer' }))).toEqual([
      'finish-task',
      'review-changes',
      'work-lean',
    ]);
    expect(names(skillsFor({ kind: 'worker', role: 'designer' }))).toEqual([
      'finish-task',
      'follow-design',
      'place-assets',
      'work-lean',
    ]);
  });
});

describe('parseSkill', () => {
  it('reads name and description, quoted or not', () => {
    expect(parseSkill('---\nname: a-b\ndescription: "Does a thing."\n---\n# A')).toEqual({
      name: 'a-b',
      description: 'Does a thing.',
    });
    expect(parseSkill('---\r\nname: x\r\ndescription: y z\r\n---\r\n')).toEqual({
      name: 'x',
      description: 'y z',
    });
  });

  it('rejects files without both fields', () => {
    expect(parseSkill('# no frontmatter')).toBeNull();
    expect(parseSkill('---\nname: x\n---\n')).toBeNull();
  });
});
