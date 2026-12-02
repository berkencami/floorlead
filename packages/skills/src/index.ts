// Floorlead's built-in skills (docs/DESIGN.md §15). Each lives in skills/<name>/SKILL.md in the
// Agent Skills format; this module says who gets which and hands them to the adapters, which
// install them per agent (never in the user's own CLI config).

/** Who a skill is for. `roles` limits a worker skill to some roles; without it, every worker. */
type Audience = { for: 'manager' } | { for: 'worker'; roles?: readonly string[] };

const AUDIENCE: Record<string, Audience> = {
  'plan-work': { for: 'manager' },
  'delegate-task': { for: 'manager' },
  'check-results': { for: 'manager' },
  'work-lean': { for: 'worker' },
  'finish-task': { for: 'worker' },
  'review-changes': { for: 'worker', roles: ['reviewer'] },
  'follow-design': { for: 'worker', roles: ['designer', 'artist'] },
  'place-assets': { for: 'worker', roles: ['designer'] },
};

export interface Skill {
  name: string;
  description: string;
  /** The whole SKILL.md, frontmatter included. */
  content: string;
  audience: Audience;
}

/** `name` and `description` from a SKILL.md's frontmatter. */
export function parseSkill(text: string): { name: string; description: string } | null {
  const m = /^---\r?\n([\s\S]*?)\r?\n---/.exec(text);
  if (!m) return null;
  const field = (key: string) =>
    new RegExp(`^${key}:\\s*(.+)$`, 'm')
      .exec(m[1] ?? '')?.[1]
      ?.trim()
      .replace(/^(['"])(.*)\1$/, '$2');
  const name = field('name');
  const description = field('description');
  return name && description ? { name, description } : null;
}

declare global {
  // The one Vite feature this package uses, bundling the skill files as text. Vite (the app's
  // bundler) and Vitest implement it; declared here so the package needs no Vite types.
  interface ImportMeta {
    glob<T>(pattern: string, options: { eager: true; query: '?raw'; import: 'default' }): Record<string, T>;
  }
}

const FILES = import.meta.glob<string>('../skills/*/SKILL.md', {
  eager: true,
  query: '?raw',
  import: 'default',
});

function load(): Skill[] {
  return Object.entries(FILES)
    .map(([path, content]) => {
      const dir = path.split('/').at(-2) ?? '';
      const meta = parseSkill(content);
      const audience = AUDIENCE[dir];
      if (!meta || meta.name !== dir || !audience) {
        throw new Error(`Built-in skill ${path}: needs frontmatter with name "${dir}" and an audience.`);
      }
      return { ...meta, content, audience };
    })
    .sort((a, b) => a.name.localeCompare(b.name));
}

export const SKILLS: readonly Skill[] = load();

/** The built-in skills an agent gets. */
export function skillsFor(agent: { kind: 'manager' } | { kind: 'worker'; role: string }): Skill[] {
  return SKILLS.filter((s) =>
    agent.kind === 'manager'
      ? s.audience.for === 'manager'
      : s.audience.for === 'worker' && (!s.audience.roles || s.audience.roles.includes(agent.role)),
  );
}
