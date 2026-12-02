// The single place that decides whether an agent's tool call may run (docs/DESIGN.md §8, §10).
// The hook server, the manager tools and the UI all go through these functions.
import {
  changedDirectory,
  copySources,
  expandCommands,
  fileWriteReason,
  gitWriteReason,
  outsideReason,
  writeTargets,
} from '../guard/commands.ts';
import { ShellParseError, type ShellDialect, type SimpleCommand } from '../guard/shell.ts';
import { PRODUCT_ID } from '../brand.ts';
import { wastefulReadReason, type ReadGuard } from './readPolicy.ts';

/** How a tool affects the project, independent of the CLI that offers it. */
export type ToolClass = 'write' | 'shell' | 'read' | 'mcp' | 'other';

export interface ToolCall {
  /** The CLI's own tool name, e.g. `Bash`, `Edit`, `mcp__floorlead__hire`. */
  name: string;
  class: ToolClass;
  input: unknown;
}

/** `ask` means the user decides in the app; the agent waits for the answer. */
export type Decision =
  { action: 'allow' } | { action: 'deny'; reason: string } | { action: 'ask'; reason: string };

export type Actor = (
  | { kind: 'manager' }
  | {
      kind: 'worker';
      /** Whether a path the agent names lies inside the workspace (the app resolves paths). */
      isInsideWorkspace: (path: string) => boolean;
      /**
       * Claims a file for this worker's current task (§8 file locks). Returns the id of another
       * worker that holds it, or null when the file is (now) this worker's.
       */
      claim?: (path: string) => string | null;
      /** Files the agent may read but never change (the user's brief). */
      isReadOnly?: (path: string) => boolean;
    }
) & {
  /** Refuses reads that waste tokens (§15); without it, reads are only checked by name. */
  reads?: ReadGuard;
};

const ALLOW: Decision = { action: 'allow' };
const deny = (reason: string): Decision => ({ action: 'deny', reason });

const GIT_REASON = (what: string) =>
  `${what} is not allowed. Floorlead runs git writes itself, according to the user's git policy.`;

/** The command text of a shell tool call, across CLIs. */
export function shellCommandOf(input: unknown): string | null {
  if (!input || typeof input !== 'object') return null;
  const rec = input as Record<string, unknown>;
  const cmd = rec['command'] ?? rec['cmd'];
  if (typeof cmd === 'string') return cmd;
  if (Array.isArray(cmd) && cmd.every((c) => typeof c === 'string')) {
    return cmd.map((c) => (/[\s"'$`\\|&;<>()]/.test(c) ? `'${c.replace(/'/g, `'\\''`)}'` : c)).join(' ');
  }
  return null;
}

/** The file a write tool targets, across CLIs. */
export function writeTargetOf(input: unknown): string | null {
  if (!input || typeof input !== 'object') return null;
  const rec = input as Record<string, unknown>;
  const p = rec['file_path'] ?? rec['notebook_path'] ?? rec['path'];
  return typeof p === 'string' && p !== '' ? p : null;
}

/** The file lines of a patch in the apply_patch format (Codex): every file it adds, changes, moves or deletes. */
const PATCH_FILE = /^\*\*\* (?:Add File|Update File|Delete File|Move to):\s*(.+?)\s*$/gm;

/**
 * Every file a write tool changes, across CLIs: the target of a single-file write, or each file
 * of a patch. Empty when it cannot be read.
 */
export function writeTargetsOf(input: unknown): string[] {
  const one = writeTargetOf(input);
  if (one) return [one];
  if (!input || typeof input !== 'object') return [];
  const rec = input as Record<string, unknown>;
  const patch = rec['command'] ?? rec['patch'] ?? rec['input'];
  if (typeof patch !== 'string') return [];
  return [...new Set([...patch.matchAll(PATCH_FILE)].map((m) => m[1] as string))];
}

/** The CLI's shell tool decides how the command line is read: PowerShell keeps backslashes. */
const dialectOf = (toolName: string): ShellDialect =>
  /powershell|pwsh/i.test(toolName) ? 'powershell' : 'posix';

function shellCommands(call: ToolCall): SimpleCommand[] | Decision {
  const script = shellCommandOf(call.input);
  if (script === null) return deny('The command could not be read, so it was not run.');
  try {
    return expandCommands(script, 0, dialectOf(call.name));
  } catch (e) {
    if (e instanceof ShellParseError) return deny(`${e.message} Split it into simpler commands.`);
    throw e;
  }
}

function checkGit(commands: SimpleCommand[]): Decision | null {
  for (const cmd of commands) {
    const git = gitWriteReason(cmd.argv);
    if (git) return deny(GIT_REASON(git));
  }
  return null;
}

const MANAGER_MCP_PREFIX = `mcp__${PRODUCT_ID}__`;

/** The Office Manager reads, plans and delegates; it never changes files or git state itself. */
export function decideManagerToolUse(call: ToolCall): Decision {
  switch (call.class) {
    case 'write':
      return deny('The Office Manager does not edit project files. Plan the change and hand it to a worker.');
    case 'shell': {
      const commands = shellCommands(call);
      if (!Array.isArray(commands)) return commands;
      const git = checkGit(commands);
      if (git) return git;
      for (const cmd of commands) {
        const write = fileWriteReason(cmd);
        if (write) return deny(`This command ${write}. The Office Manager does not change project files.`);
      }
      return ALLOW;
    }
    case 'mcp':
      return call.name.startsWith(MANAGER_MCP_PREFIX)
        ? ALLOW
        : deny('Only Floorlead tools are available to the Office Manager.');
    case 'read':
    case 'other':
      return ALLOW;
  }
}

/**
 * A path that starts somewhere we cannot see: home, a variable, a user folder, a network share. A
 * variable later in the path (`Assets\$f`) stays in the folder before it.
 */
const UNKNOWN_PLACE = /^(~|\$|%[^%]+%|\\\\)/;
const ABSOLUTE = /^([a-z]:)?[\\/]/i;

/** `p` as seen from folder `dir` (null: the workspace root), with `.` and `..` worked out. */
export function fromFolder(dir: string | null, p: string): string {
  if (dir === null || ABSOLUTE.test(p) || UNKNOWN_PLACE.test(p)) return p;
  const root = dir.match(ABSOLUTE)?.[0] ?? '';
  const parts: string[] = [];
  for (const seg of `${dir.slice(root.length)}/${p}`.split(/[\\/]+/)) {
    if (seg === '' || seg === '.') continue;
    if (seg === '..' && parts.length > 0 && parts.at(-1) !== '..') parts.pop();
    else parts.push(seg);
  }
  return `${root}${parts.join('/')}` || '.';
}

/**
 * The first path a script would write outside the workspace, or null. Best effort (§8): paths
 * after a `cd` count from that folder; after a `cd` out of the workspace every write counts as
 * outside; paths starting with `~` or a variable too. What a copy only reads is not a write.
 */
function writeOutside(
  commands: SimpleCommand[],
  isInside: (p: string) => boolean,
  startDir: string | null,
): string | null {
  const unknownOrOutside = (p: string) => UNKNOWN_PLACE.test(p) || !isInside(p);
  // Some shell tools take the folder to run in (Gemini: dir_path); it counts like a first `cd`.
  let away: string | null = startDir !== null && unknownOrOutside(startDir) ? startDir : null;
  let cwd: string | null = startDir !== null && away === null ? startDir : null;
  for (const cmd of commands) {
    const dir = changedDirectory(cmd);
    if (dir !== null) {
      // Once away, only an absolute path says where we are again.
      const next = away !== null && !ABSOLUTE.test(dir) ? null : fromFolder(cwd, dir);
      if (next === null || unknownOrOutside(next)) away = dir;
      else [away, cwd] = [null, next];
      continue;
    }
    const sources = new Set(copySources(cmd));
    for (const target of writeTargets(cmd)) {
      if (sources.has(target)) continue;
      if (away !== null) return `${target} after cd ${away}`;
      if (unknownOrOutside(fromFolder(cwd, target))) return target;
    }
  }
  return null;
}

/** The files a call would change: a write tool's target, or a shell command's write targets. */
export function writePathsOf(call: ToolCall): string[] {
  if (call.class === 'write') return writeTargetsOf(call.input);
  if (call.class !== 'shell') return [];
  const commands = shellCommands(call);
  if (!Array.isArray(commands)) return [];
  // Each path as seen from the workspace root, after any `cd`. A copy only reads its sources:
  // copying an asset out of the brief is how it is used.
  const out: string[] = [];
  let cwd: string | null = null;
  for (const cmd of commands) {
    const dir = changedDirectory(cmd);
    if (dir !== null) {
      cwd = fromFolder(cwd, dir);
      continue;
    }
    const sources = new Set(copySources(cmd));
    for (const t of writeTargets(cmd)) if (!sources.has(t)) out.push(fromFolder(cwd, t));
  }
  return out;
}

/** A worker never changes what the user attached (the brief). */
function keepReadOnly(decision: Decision, call: ToolCall, isReadOnly?: (path: string) => boolean): Decision {
  if (decision.action === 'deny' || !isReadOnly) return decision;
  const p = writePathsOf(call).find(isReadOnly);
  return p
    ? deny(
        `${p} is part of the brief the user attached, which nobody changes. Copy it into the project to use it.`,
      )
    : decision;
}

/** A worker may change a file only while no other worker holds it. */
function claimFiles(decision: Decision, call: ToolCall, claim?: (path: string) => string | null): Decision {
  if (decision.action === 'deny' || !claim) return decision;
  for (const p of writePathsOf(call)) {
    const holder = claim(p);
    if (holder) {
      return deny(
        `${p} is being changed by ${holder} right now. Work on another part, or say in your report that you are blocked on it.`,
      );
    }
  }
  return decision;
}

/**
 * Workers change files inside the workspace. They never write git state, never write outside the
 * workspace, and need the user's approval to install packages or download.
 */
export function decideWorkerToolUse(call: ToolCall, isInsideWorkspace: (path: string) => boolean): Decision {
  switch (call.class) {
    case 'write': {
      const targets = writeTargetsOf(call.input);
      if (targets.length === 0) return deny('The file to write could not be read, so the edit was not made.');
      const outside = targets.find((t) => !isInsideWorkspace(t));
      return outside
        ? deny(`${outside} is outside the workspace. Workers only change files inside it.`)
        : ALLOW;
    }
    case 'shell': {
      const commands = shellCommands(call);
      if (!Array.isArray(commands)) return commands;
      const git = checkGit(commands);
      if (git) return git;
      for (const cmd of commands) {
        const outside = outsideReason(cmd);
        if (outside) return { action: 'ask', reason: `This command ${outside}.` };
      }
      const rec = (call.input ?? {}) as Record<string, unknown>;
      const dir = typeof rec['dir_path'] === 'string' && rec['dir_path'] ? rec['dir_path'] : null;
      const escape = writeOutside(commands, isInsideWorkspace, dir);
      if (escape) return { action: 'ask', reason: `This command writes outside the workspace (${escape}).` };
      return ALLOW;
    }
    case 'mcp':
      return deny('Workers have no MCP tools.');
    case 'read':
    case 'other':
      return ALLOW;
  }
}

export function decideToolUse(actor: Actor, call: ToolCall): Decision {
  if (call.class === 'read') {
    const waste = wastefulReadReason(call.name, call.input, actor.reads);
    if (waste) return deny(waste);
  }
  switch (actor.kind) {
    case 'manager':
      return decideManagerToolUse(call);
    case 'worker':
      return claimFiles(
        keepReadOnly(decideWorkerToolUse(call, actor.isInsideWorkspace), call, actor.isReadOnly),
        call,
        actor.claim,
      );
  }
}
