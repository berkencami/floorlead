// The plan check (docs/DESIGN.md §9): before the user sees a plan, find what would go wrong.
// Reads the plan format of the plan-work skill:
//
//   Goal: <one line>
//   R1 <requirement> · R2 <requirement>
//   Wave 1
//     T1 coder — <goal> · files: a.ts, b.ts · verify: `pnpm test` · R1
//     T2 tester — <goal> · files: a.test.ts · verify: `pnpm test` · R1
//     T3 designer — <goal> · files: src/assets/ui · verify: `ls src/assets/ui` · brief: ui-kit · R2
//   Wave 2
//     T4 reviewer — review T1+T3 · after: T1, T3

export interface PlanTask {
  id: string;
  role: string;
  /** What the task does: the text after the dash, before the first "·". */
  title: string;
  wave: number;
  files: string[];
  verify: string | null;
  covers: string[];
  /** The brief items it works from (their ids, see brief.ts). */
  brief: string[];
}

export interface PlanCheck {
  tasks: PlanTask[];
  requirements: string[];
  /** Problems in plain words; empty when the plan holds together. */
  issues: string[];
}

const TASK = /^\s*(T\d+)\s+([a-z][\w-]*)\b(.*)$/i;
const WAVE = /^\s*Wave\s+(\d+)/i;
const REQ = /\bR\d+\b/g;
/** Roles whose tasks read and judge; they need no verify command. */
const READERS = new Set(['reviewer', 'researcher']);

const norm = (f: string) => f.trim().replace(/\\/g, '/').replace(/^\.\//, '').replace(/\/+$/, '');
/** Same file, or one is a folder holding the other. */
const overlaps = (a: string, b: string) => a === b || a.startsWith(`${b}/`) || b.startsWith(`${a}/`);

function field(rest: string, name: string): string | null {
  const m = new RegExp(`${name}:\\s*([^·]+)`, 'i').exec(rest);
  return m?.[1]?.trim() ?? null;
}

/** What the plan check needs to know about the project's brief: its active items. */
export interface BriefRef {
  id: string;
  kind: string;
}

export function checkPlan(text: string, brief?: readonly BriefRef[]): PlanCheck {
  const tasks: PlanTask[] = [];
  const requirements = new Set<string>();
  let wave = 1;
  for (const line of text.split(/\r?\n/)) {
    const w = WAVE.exec(line);
    if (w) {
      wave = Number(w[1]);
      continue;
    }
    const t = TASK.exec(line);
    if (!t) {
      for (const r of line.match(REQ) ?? []) requirements.add(r);
      continue;
    }
    const rest = t[3] ?? '';
    const files = (field(rest, 'files') ?? '')
      .split(',')
      .map(norm)
      .filter((f) => f && f !== '-' && f.toLowerCase() !== 'none');
    const verify = field(rest, 'verify')?.replace(/^`|`$/g, '') ?? null;
    const covers = [...new Set(rest.replace(/(files|brief):[^·]+/gi, '').match(REQ) ?? [])];
    const briefIds = (field(rest, 'brief') ?? '')
      .split(',')
      .map((b) => b.trim())
      .filter((b) => b && b !== '-' && b.toLowerCase() !== 'none');
    const title = (rest.split('·')[0] ?? '').replace(/^\s*[—–-]+\s*/, '').trim();
    tasks.push({
      id: t[1] as string,
      role: (t[2] as string).toLowerCase(),
      title,
      wave,
      files,
      verify,
      covers,
      brief: briefIds,
    });
  }

  const issues: string[] = [];
  if (tasks.length === 0) {
    issues.push(
      'No tasks found. Write them as "T1 <role> — <goal> · files: … · verify: `…` · R1", under "Wave 1".',
    );
    return { tasks, requirements: [...requirements], issues };
  }
  const covered = new Set(tasks.flatMap((t) => t.covers));
  for (const r of requirements) if (!covered.has(r)) issues.push(`${r} is not covered by any task.`);
  for (const t of tasks) {
    for (const r of t.covers)
      if (!requirements.has(r)) issues.push(`${t.id} refers to ${r}, which the plan does not define.`);
    if (!t.verify && !READERS.has(t.role)) issues.push(`${t.id} has no verify command.`);
    if (t.files.length === 0 && !READERS.has(t.role)) issues.push(`${t.id} names no files it may change.`);
  }
  const ids = tasks.map((t) => t.id);
  for (const id of new Set(ids))
    if (ids.filter((x) => x === id).length > 1) issues.push(`${id} is used twice.`);
  for (let i = 0; i < tasks.length; i++) {
    for (let j = i + 1; j < tasks.length; j++) {
      const a = tasks[i] as PlanTask;
      const b = tasks[j] as PlanTask;
      if (a.wave !== b.wave) continue;
      const shared = a.files.find((f) => b.files.some((g) => overlaps(f, g)));
      if (shared) {
        issues.push(
          `${a.id} and ${b.id} both change ${shared} in wave ${a.wave}: run them one after another.`,
        );
      }
    }
  }
  if (brief) {
    const known = new Set(brief.map((b) => b.id));
    for (const t of tasks)
      for (const b of t.brief)
        if (!known.has(b)) issues.push(`${t.id} names ${b}, which is not in the brief.`);
    const named = new Set(tasks.flatMap((t) => t.brief));
    for (const b of brief)
      if (b.kind === 'assets' && !named.has(b.id))
        issues.push(
          `The assets ${b.id} are in the brief but no task uses them: have a designer place them (brief: ${b.id}), or the user switches them off.`,
        );
  }
  return { tasks, requirements: [...requirements], issues };
}
