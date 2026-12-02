// App settings (docs/DESIGN.md §6, §7). Workspace settings may only narrow these.
import { z } from 'zod';

const cliId = z.string().min(1);

const roleDefault = z.object({
  cli: cliId,
  model: z.string().min(1).default('default'),
});

const gitMode = z.enum(['never', 'ask', 'auto']);

const gitPolicy = z.object({
  commit: gitMode.default('ask'),
  push: gitMode.default('never'),
  protectedBranches: z.array(z.string().min(1)).default(['main', 'master']),
  openPr: z.enum(['never', 'ask']).default('never'),
  commitGranularity: z.enum(['task', 'wave', 'plan']).default('task'),
});

const managerLimits = z.object({
  maxWorkers: z.int().min(1).max(32).default(4),
  hiring: z.enum(['auto', 'ask']).default('auto'),
  modelOverride: z.enum(['forbidden', 'ask', 'allowed']).default('ask'),
  dailyBudgetUsd: z.number().positive().nullable().default(null),
  /** A worker gets no new task once it has used this many tokens (null: no cap). */
  workerTokenCap: z.int().positive().nullable().default(null),
});

/** Autonomous runs (docs/DESIGN.md §16). */
const runSettings = z.object({
  /** Pause below these shares of the account's 5-hour and weekly windows, leaving the user room. */
  fiveHourHeadroom: z.number().min(0.1).max(1).default(0.85),
  weeklyHeadroom: z.number().min(0.1).max(1).default(0.8),
  /** Stop when this many worker tasks in a row end without finishing. */
  maxFailuresInRow: z.int().min(1).max(50).default(4),
  /** Stop when nothing passed or was committed for this long. */
  noProgressMinutes: z
    .int()
    .min(5)
    .max(24 * 60)
    .default(45),
  /** After the time box, how long finishing touches may take before the run is ended. */
  graceMinutes: z.int().min(1).max(120).default(15),
});
export type RunSettings = z.infer<typeof runSettings>;

/** A run that starts by itself at a set time (src/runs/schedule.ts). */
const scheduledRun = z.object({
  id: z.string().min(1).max(64),
  workspace: z.string().min(1),
  goal: z.string().min(1).max(2000),
  time: z.string().regex(/^([01]?\d|2[0-3]):[0-5]\d$/),
  days: z.array(z.int().min(0).max(6)).min(1).max(7),
  hours: z.number().min(0.5).max(12),
  enabled: z.boolean().default(true),
});

/** Token economy (docs/DESIGN.md §15). */
const tokenSettings = z.object({
  /** Files above this size are only read in ranges. */
  wholeReadLimitKb: z.int().min(8).max(10_000).default(96),
  /** A worker task ends after this many agent turns. */
  maxTurnsPerTask: z.int().min(5).max(1000).default(120),
  /** Reads in a row without editing or running anything before a worker is flagged as stuck. */
  stallReads: z.int().min(5).max(500).default(25),
  /** Model for the subagents a worker starts itself (`inherit` keeps the worker's model). */
  workerSubagentModel: z.string().min(1).default('haiku'),
});
export type TokenSettings = z.infer<typeof tokenSettings>;

/** Reading and summing up a project: a mid-size model does it well for less. */
const MAPPER_DEFAULT = { cli: 'claude', model: 'sonnet' };

export const settingsSchema = z.object({
  schemaVersion: z.literal(1).default(1),
  manager: roleDefault.default({ cli: 'claude', model: 'default' }),
  roles: z
    .record(z.string().min(1), roleDefault)
    .default({
      coder: { cli: 'claude', model: 'default' },
      designer: { cli: 'claude', model: 'default' },
      artist: { cli: 'codex', model: 'default' },
      reviewer: { cli: 'gemini', model: 'default' },
      tester: { cli: 'codex', model: 'default' },
      writer: { cli: 'claude', model: 'default' },
    })
    // The app hires a mapper itself (map_project), so settings saved before it existed get it too.
    .transform((roles) => (roles['mapper'] ? roles : { ...roles, mapper: MAPPER_DEFAULT })),
  fallback: z.array(cliId).min(1).default(['claude', 'codex', 'gemini']),
  limits: managerLimits.default(managerLimits.parse({})),
  git: gitPolicy.default(gitPolicy.parse({})),
  runs: runSettings.default(runSettings.parse({})),
  tokens: tokenSettings.default(tokenSettings.parse({})),
  /** Runs that start by themselves at a set time. */
  schedules: z.array(scheduledRun).max(50).default([]),
});

export type Settings = z.infer<typeof settingsSchema>;
export type GitPolicy = Settings['git'];
export type RoleDefault = Settings['manager'];

export const defaultSettings = (): Settings => settingsSchema.parse({});

/** Parse stored settings; missing fields take their defaults, invalid ones are reported. */
export function parseSettings(
  input: unknown,
): { ok: true; settings: Settings } | { ok: false; error: string } {
  const r = settingsSchema.safeParse(input ?? {});
  return r.success ? { ok: true, settings: r.data } : { ok: false, error: z.prettifyError(r.error) };
}
