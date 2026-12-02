// Skills the user adds (docs/DESIGN.md §10 built-in skills): `<userData>/skills/<name>/SKILL.md`
// for every project, `<workspace>/.floorlead/skills/<name>/SKILL.md` for one. An optional
// `floorlead-for:` line in the frontmatter says who gets it: `manager`, `workers` (the default) or
// role names (`reviewer, tester`). A user skill replaces a built-in one of the same name.
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { parseSkill, skillsFor } from '@floorlead/skills';

export interface SkillFile {
  name: string;
  content: string;
}

type Agent = { kind: 'manager' } | { kind: 'worker'; role: string };

/** Big skills cost every agent that loads them; past this they are left out. */
const MAX_SKILL_BYTES = 24 * 1024;

interface UserSkill extends SkillFile {
  forWhom: { manager: boolean; workers: boolean; roles: Set<string> };
}

function readSkills(dir: string): UserSkill[] {
  let names: string[];
  try {
    names = readdirSync(dir);
  } catch {
    return [];
  }
  const out: UserSkill[] = [];
  for (const name of names) {
    const file = join(dir, name, 'SKILL.md');
    try {
      if (statSync(file).size > MAX_SKILL_BYTES) continue;
      const content = readFileSync(file, 'utf8');
      const meta = parseSkill(content);
      if (!meta || meta.name !== name) continue;
      const line = /^floorlead-for:\s*(.+)$/m.exec(content.split(/\r?\n---/)[0] ?? '')?.[1] ?? 'workers';
      const parts = line
        .split(',')
        .map((p) => p.trim().toLowerCase())
        .filter(Boolean);
      out.push({
        name,
        content,
        forWhom: {
          manager: parts.includes('manager'),
          workers: parts.includes('workers') || parts.includes('all'),
          roles: new Set(parts.filter((p) => !['manager', 'workers', 'all'].includes(p))),
        },
      });
    } catch {
      // Not a readable skill: skip it.
    }
  }
  return out;
}

const gets = (s: UserSkill, agent: Agent) =>
  agent.kind === 'manager' ? s.forWhom.manager : s.forWhom.workers || s.forWhom.roles.has(agent.role);

/** Built-in skills plus the user's, for one agent. Later folders win on a name clash. */
export function skillsForAgent(agent: Agent, dirs: string[]): SkillFile[] {
  const byName = new Map<string, SkillFile>(
    skillsFor(agent).map((s) => [s.name, { name: s.name, content: s.content }]),
  );
  for (const dir of dirs) {
    for (const s of readSkills(dir)) {
      if (gets(s, agent)) byName.set(s.name, { name: s.name, content: s.content });
      else byName.delete(s.name);
    }
  }
  return [...byName.values()];
}
