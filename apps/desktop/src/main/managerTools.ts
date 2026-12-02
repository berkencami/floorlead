// The Office Manager's Floorlead tools, served to its CLI through the MCP bridge. Answers are
// plain text written for the model.
import type { BridgeCallResponse, BridgeTool } from '@floorlead/transport';
import { checkPlan, COMMIT_TYPES, type BriefRef, type GitPolicy } from '@floorlead/core';
import { z } from 'zod';
import type { WorkerInfo } from '../shared/api.ts';
import { CommitError, type Committer, type CommitRequest } from './commits.ts';
import { TeamError, type Team } from './team.ts';
import type { ToolHost } from './hookRouter.ts';

const DEFAULT_WAIT_S = 300;
/** Below the bridge's own call timeout (14 minutes). */
const MAX_WAIT_S = 780;

const workerArg = z.object({ worker: z.string().min(1) });

const schemas = {
  list_roles: z.object({}),
  hire: z.object({ role: z.string().min(1), cli: z.string().min(1).optional() }),
  assign: z.object({
    worker: z.string().min(1),
    task: z.string().min(1).max(50_000),
    fresh: z.boolean().optional(),
    task_id: z
      .string()
      .regex(/^T\d+$/i)
      .optional(),
  }),
  wait: z.object({
    worker: z.string().min(1).optional(),
    timeout_seconds: z.number().int().min(1).max(MAX_WAIT_S).optional(),
  }),
  list_workers: z.object({}),
  read_report: workerArg,
  dismiss: workerArg,
  commit: z.object({
    type: z.enum(COMMIT_TYPES),
    scope: z.string().min(1).max(40).optional(),
    subject: z.string().min(1).max(90),
    body: z.string().max(5000).optional(),
    breaking: z.boolean().optional(),
    files: z.array(z.string().min(1)).min(1).max(500),
  }),
  check_plan: z.object({ plan: z.string().min(1).max(50_000) }),
  push: z.object({}),
  open_pr: z.object({ title: z.string().min(1).max(200), body: z.string().max(20_000) }),
  propose_run: z.object({ goal: z.string().min(1).max(2000), plan: z.string().min(1).max(50_000) }),
  note_for_user: z.object({ what: z.string().min(1).max(500), why: z.string().min(1).max(500) }),
  finish_run: z.object({ summary: z.string().min(1).max(5000) }),
  remember: z.object({ note: z.string().min(3).max(2000) }),
  map_project: z.object({}),
} as const;

/** The project's notes, from the manager's side. */
export interface NoteTools {
  /** Adds a note; returns it as stored. */
  add(note: string): string;
}

/** Offered when the office keeps project notes. */
export const REMEMBER_TOOL: BridgeTool = {
  name: 'remember',
  description:
    'Keep a lasting fact about this project for every later session and every worker: a rule, a ' +
    'pitfall, how it is built or tested, what the user prefers. One short note; not a log of what happened.',
  inputSchema: {
    type: 'object',
    properties: { note: { type: 'string', description: 'The fact, in one or two lines.' } },
    required: ['note'],
  },
};

/** The project map, from the manager's side. */
export interface MapTools {
  /** Hires a mapper and gives it the map task; returns its id. */
  start(): Promise<string>;
}

/** Offered when the office keeps project maps. */
export const MAP_TOOL: BridgeTool = {
  name: 'map_project',
  description:
    'Have a mapper read the project and save its map, which you and every worker start from in every ' +
    'later session. With a map already there it updates it from the files changed since. Then call wait.',
  inputSchema: { type: 'object', properties: {} },
};

/** Offered when the user's git policy allows pushing. */
export const PUSH_TOOL: BridgeTool = {
  name: 'push',
  description:
    'Push the current branch (never a protected one, never --force). The user may have to approve. ' +
    'Push only committed, verified work the user asked to share.',
  inputSchema: { type: 'object', properties: {} },
};

/** Offered when the user's git policy allows opening pull requests. */
export const OPEN_PR_TOOL: BridgeTool = {
  name: 'open_pr',
  description: 'Open a GitHub pull request for the pushed current branch. The user approves it first.',
  inputSchema: {
    type: 'object',
    properties: {
      title: {
        type: 'string',
        description: 'A Conventional Commit style title, e.g. "feat(export): add CSV".',
      },
      body: {
        type: 'string',
        description: 'What changed and how it was verified. No tool or model credits.',
      },
    },
    required: ['title', 'body'],
  },
};

/** The run tools' side of an office's autonomous run. */
export interface RunTools {
  active(): boolean;
  /** Puts the plan on a card for the user, who starts the run or asks for changes. */
  propose(goal: string, plan: string): void;
  noteForUser(what: string, why: string): void;
  finish(summary: string): void;
}

/** Only offered while an autonomous run is going. */
export const RUN_TOOLS: BridgeTool[] = [
  {
    name: 'propose_run',
    description:
      'When the plan is agreed in the conversation and the questions are answered: put it on a card for ' +
      'the user. They start it as a run (the team then works until it is done, without asking them ' +
      'anything) or ask for changes; you hear their answer in your next message. End your turn after it.',
    inputSchema: {
      type: 'object',
      properties: {
        goal: { type: 'string', description: 'The goal in one or two lines.' },
        plan: { type: 'string', description: 'The plan in the plan-work format (it must pass check_plan).' },
      },
      required: ['goal', 'plan'],
    },
  },
  {
    name: 'note_for_user',
    description:
      'During a run the user is away: put something only they can decide (scope, a new dependency, ' +
      'a design choice, a refused action) on their list, then carry on with other work.',
    inputSchema: {
      type: 'object',
      properties: {
        what: { type: 'string', description: 'The decision or action, in one line.' },
        why: { type: 'string', description: 'Why it matters and what you did instead.' },
      },
      required: ['what', 'why'],
    },
  },
  {
    name: 'finish_run',
    description:
      'End the autonomous run when the goal and the useful work inside its scope are done, or when ' +
      'told the time is up. The summary is the first thing the user reads when they come back.',
    inputSchema: {
      type: 'object',
      properties: {
        summary: {
          type: 'string',
          description: 'Per requirement: done or not, how it was verified; then what is left. Short.',
        },
      },
      required: ['summary'],
    },
  },
];

type ToolName = keyof typeof schemas;

const workerProp = { type: 'string', description: 'Worker id, e.g. "coder-1".' };

export const MANAGER_TOOLS: BridgeTool[] = [
  {
    name: 'list_roles',
    description: 'List the roles you can hire, what each is for and the CLI it would run on.',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'hire',
    description:
      'Hire a worker for a role. Returns its id. It runs on the role default CLI unless you name ' +
      'another one, which may need the user to approve.',
    inputSchema: {
      type: 'object',
      properties: {
        role: { type: 'string', description: 'A role from list_roles, e.g. "coder".' },
        cli: { type: 'string', description: 'Optional CLI id, e.g. "claude". Leave out to use the default.' },
      },
      required: ['role'],
    },
  },
  {
    name: 'assign',
    description:
      'Give an idle worker one task and return at once. Each task starts in a fresh session (small and ' +
      'cheap); pass fresh: false only for a direct follow-up to its last task. Use wait to get its report.',
    inputSchema: {
      type: 'object',
      properties: {
        worker: workerProp,
        task: {
          type: 'string',
          description: 'The goal, the files involved, how to verify the result, and when it is done.',
        },
        fresh: {
          type: 'boolean',
          description: 'false: continue the session of its last task (a direct follow-up). Default true.',
        },
        task_id: {
          type: 'string',
          description: 'The plan task this is, e.g. "T3", so the user\'s task board follows it.',
        },
      },
      required: ['worker', 'task'],
    },
  },
  {
    name: 'wait',
    description:
      'Wait until a worker (or, without one, every working worker) finishes, then return the ' +
      'reports you have not read yet. Returns early with who is still working when time is up.',
    inputSchema: {
      type: 'object',
      properties: {
        worker: workerProp,
        timeout_seconds: {
          type: 'integer',
          minimum: 1,
          maximum: MAX_WAIT_S,
          description: `How long to wait. Default ${DEFAULT_WAIT_S}.`,
        },
      },
    },
  },
  {
    name: 'list_workers',
    description: 'List the workers with their role, CLI, status and latest task.',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'read_report',
    description: "Read a worker's latest report in full.",
    inputSchema: { type: 'object', properties: { worker: workerProp }, required: ['worker'] },
  },
  {
    name: 'check_plan',
    description:
      'Check a plan before you show it to the user: every requirement covered, a verify command per ' +
      'task, no two tasks in one wave changing the same files. Use the plan-work format.',
    inputSchema: {
      type: 'object',
      properties: { plan: { type: 'string', description: 'The plan text, in the plan-work format.' } },
      required: ['plan'],
    },
  },
  {
    name: 'dismiss',
    description: 'Stop a worker and remove it from the team. A task it is working on is cancelled.',
    inputSchema: { type: 'object', properties: { worker: workerProp }, required: ['worker'] },
  },
];

/** Only offered when the user's git policy allows commits. */
export const COMMIT_TOOL: BridgeTool = {
  name: 'commit',
  description:
    'Commit finished, verified work as the user, with a Conventional Commit message. Only the files ' +
    'you list go in. Depending on the user’s git policy the user approves it first. Nothing is pushed.',
  inputSchema: {
    type: 'object',
    properties: {
      type: { type: 'string', enum: [...COMMIT_TYPES] },
      scope: { type: 'string', description: 'Optional area, e.g. "export".' },
      subject: { type: 'string', description: 'Imperative, lower case, no period, e.g. "add CSV export".' },
      body: { type: 'string', description: 'Optional: why, in a few lines. No co-author or tool credits.' },
      breaking: { type: 'boolean' },
      files: {
        type: 'array',
        items: { type: 'string' },
        description: 'Paths relative to the workspace. Only changed files; nothing else is committed.',
      },
    },
    required: ['type', 'subject', 'files'],
  },
};

const ok = (text: string): BridgeCallResponse => ({ text, isError: false });
const fail = (text: string): BridgeCallResponse => ({ text, isError: true });

function line(w: WorkerInfo): string {
  const cost = w.costUsd > 0 ? `, $${w.costUsd.toFixed(2)}` : '';
  const task = w.task
    ? ` — ${w.status === 'working' ? 'working on' : 'last task'}: ${clip(w.task, 120)}`
    : '';
  return `- ${w.id} (${w.role}, ${w.cli}): ${w.status}${cost}${task}`;
}

function reportText(w: WorkerInfo): string {
  if (!w.report) return `## ${w.id}\nNo report yet.`;
  return `## ${w.id} — ${w.report.ok ? 'finished' : 'did not finish'}\n${w.report.text || '(empty report)'}`;
}

const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

export class ManagerTools implements ToolHost {
  constructor(
    private readonly team: Team,
    private readonly managerId: string,
    private readonly committer?: Committer,
    private readonly gitPolicy?: () => GitPolicy,
    private readonly runs?: RunTools,
    /** Finds the GitHub CLI; null when it is not installed. */
    private readonly gh?: () => Promise<string | null>,
    private readonly notes?: NoteTools,
    /** The brief's active items, which plans may name. */
    private readonly brief?: () => BriefRef[],
    private readonly map?: MapTools,
  ) {}

  /** Runs commit their verified work on the run branch, whatever the everyday policy says. */
  private canCommit(): boolean {
    return (
      this.committer !== undefined && (this.gitPolicy?.().commit !== 'never' || this.runs?.active() === true)
    );
  }

  list(agentId: string): BridgeTool[] {
    if (agentId !== this.managerId) return [];
    return [
      ...MANAGER_TOOLS,
      // With runs available it is always listed (a run commits even when the everyday policy says
      // never); whether a call may go ahead is checked when it is made.
      ...(this.canCommit() || (this.committer && this.runs) ? [COMMIT_TOOL] : []),
      ...(this.committer && this.gitPolicy?.().push !== 'never' ? [PUSH_TOOL] : []),
      ...(this.committer && this.gitPolicy?.().openPr !== 'never' ? [OPEN_PR_TOOL] : []),
      // Listed whenever a run could be going: the CLI reads the tool list once per session.
      ...(this.runs ? RUN_TOOLS : []),
      ...(this.notes ? [REMEMBER_TOOL] : []),
      ...(this.map ? [MAP_TOOL] : []),
    ];
  }

  async call(agentId: string, name: string, args: Record<string, unknown>): Promise<BridgeCallResponse> {
    if (agentId !== this.managerId) return fail('Only the Office Manager has these tools.');
    if (!(name in schemas)) return fail(`Unknown tool ${name}.`);
    const tool = name as ToolName;
    const parsed = schemas[tool].safeParse(args);
    if (!parsed.success) return fail(`Invalid arguments for ${name}: ${z.prettifyError(parsed.error)}`);
    try {
      return await this.run(tool, parsed.data as Record<string, unknown>);
    } catch (e) {
      if (e instanceof TeamError || e instanceof CommitError) return fail(e.message);
      throw e;
    }
  }

  private async run(tool: ToolName, a: Record<string, unknown>): Promise<BridgeCallResponse> {
    const str = (k: string) => a[k] as string;
    const opt = (k: string) => a[k] as string | undefined;
    switch (tool) {
      case 'list_roles': {
        const roles = await this.team.roles();
        return ok(
          roles
            .map((r) => {
              const cli = r.cli
                ? `${r.cli}${r.fallbackFrom ? ` (default ${r.fallbackFrom} is not installed)` : ''}`
                : 'no CLI available';
              return `- ${r.role}: ${r.description} Runs on ${cli}.`;
            })
            .join('\n'),
        );
      }
      case 'hire': {
        const { worker, fallbackFrom } = await this.team.hire(str('role'), opt('cli'));
        const note = fallbackFrom ? ` ${fallbackFrom} is not installed, so it runs on ${worker.cli}.` : '';
        return ok(`Hired ${worker.id} (${worker.role}) on ${worker.cli}.${note}`);
      }
      case 'assign': {
        // A fresh session per task by default (docs/DESIGN.md §15): small contexts, no context rot.
        const w = await this.team.assign(str('worker'), str('task'), a['fresh'] !== false, opt('task_id'));
        return ok(`${w.id} started the task. Call wait to get its report.`);
      }
      case 'wait': {
        const seconds = (a['timeout_seconds'] as number | undefined) ?? DEFAULT_WAIT_S;
        const { finished, working } = await this.team.wait(opt('worker'), seconds * 1000);
        const parts = finished.map(reportText);
        if (working.length) parts.push(`Still working:\n${working.map(line).join('\n')}\nCall wait again.`);
        if (!parts.length) parts.push('Nobody is working and there are no new reports.');
        return ok(parts.join('\n\n'));
      }
      case 'list_workers': {
        const all = this.team.list();
        const spent = this.team.spentToday();
        const footer = spent > 0 ? `\nSpent today: $${spent.toFixed(2)}.` : '';
        return ok(all.length ? `${all.map(line).join('\n')}${footer}` : 'Nobody is hired yet.');
      }
      case 'read_report':
        return ok(reportText(this.team.report(str('worker'))));
      case 'dismiss':
        this.team.dismiss(str('worker'));
        return ok(`Dismissed ${str('worker')}.`);
      case 'commit': {
        if (!this.committer || !this.canCommit()) {
          return fail('The user does not allow commits from Floorlead. Leave the changes for them.');
        }
        const { hash, branch, header } = await this.committer.commit(a as unknown as CommitRequest);
        return ok(`Committed ${hash} on ${branch}: ${header}. Not pushed.`);
      }
      case 'check_plan': {
        const { tasks, issues } = checkPlan(str('plan'), this.brief?.());
        if (issues.length === 0) {
          const waves = new Set(tasks.map((t) => t.wave)).size;
          return ok(
            `The plan holds together: ${tasks.length} tasks in ${waves} wave${waves === 1 ? '' : 's'}.`,
          );
        }
        return ok(`Fix these before you show the plan:\n${issues.map((i) => `- ${i}`).join('\n')}`);
      }
      case 'push': {
        if (!this.committer) return fail('Pushing is not available.');
        const { branch, commits } = await this.committer.push(this.runs?.active() ?? false);
        return ok(`Pushed ${branch} (${commits} commit${commits === 1 ? '' : 's'}).`);
      }
      case 'open_pr': {
        if (!this.committer) return fail('Pull requests are not available.');
        const url = await this.committer.openPr(str('title'), str('body'), (await this.gh?.()) ?? null);
        return ok(`Opened ${url}`);
      }
      case 'propose_run': {
        if (!this.runs) return fail('Runs are not available here.');
        if (this.runs.active()) return fail('A run is already going.');
        const { issues } = checkPlan(str('plan'), this.brief?.());
        if (issues.length) {
          return fail(`Fix the plan first:\n${issues.map((i) => `- ${i}`).join('\n')}`);
        }
        this.runs.propose(str('goal'), str('plan'));
        return ok(
          'The plan is on a card in the app. End your turn now. When the user starts the run you will be told ' +
            'to begin; if they want changes, you will get their note.',
        );
      }
      case 'note_for_user':
        if (!this.runs?.active()) return fail('No run is going; ask the user directly.');
        this.runs.noteForUser(str('what'), str('why'));
        return ok('Noted for the user. Carry on with other work.');
      case 'finish_run':
        if (!this.runs?.active()) return fail('No run is going.');
        this.runs.finish(str('summary'));
        return ok('The run is finished. The user will read your summary when they are back.');
      case 'remember': {
        if (!this.notes) return fail('Project notes are not available here.');
        const stored = this.notes.add(str('note'));
        return ok(`Noted: ${stored}`);
      }
      case 'map_project': {
        if (!this.map) return fail('Project maps are not available here.');
        const id = await this.map.start();
        return ok(
          `${id} is reading the project. Call wait for it: the map is saved by itself when it finishes, ` +
            `and later sessions start from it. Then dismiss ${id}.`,
        );
      }
    }
  }
}
