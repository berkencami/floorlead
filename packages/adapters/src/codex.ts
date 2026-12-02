// Codex CLI adapter (written against the Codex CLI docs for 0.173; live-checked with
// FLOORLEAD_LIVE_CODEX, see CONTRIBUTING.md). Codex runs only as a headless worker:
// `codex exec --json`, the task on stdin.
//
// Sign-in: Codex keeps it in its home folder (`~/.codex/auth.json`, or the OS keyring), and a
// private home would lose it, so the agent uses the user's home for sign-in only.
// `--ignore-user-config` leaves the user's config.toml out, and everything Floorlead sets comes
// as `-c` overrides: the standing instructions, the MCP bridge, the hooks, the sandbox. Nothing is
// written into the user's Codex folder by Floorlead (Codex itself keeps its session files there,
// as it does when the user runs it).
//
// Hooks: PreToolUse denies with `hookSpecificOutput.permissionDecision: "deny"`; a Stop hook's
// `{"decision":"block","reason":…}` makes the agent go on with the reason as its next prompt.
// Hooks passed on the command line are not "trusted" by Codex until reviewed, so the run passes
// `--dangerously-bypass-hook-trust`: they are Floorlead's own hooks, for this run only.
import type { AgentEvent, EventVerdict, ToolClass } from '@floorlead/core';
import type { HookResponse } from '@floorlead/transport';
import { z } from 'zod';
import type {
  AgentAdapter,
  HeadlessOutput,
  HeadlessRun,
  HeadlessSupport,
  LaunchOptions,
  LaunchPlan,
} from './types.ts';

/** Codex's tool names in hook payloads: shell commands match as Bash, file edits as apply_patch. */
export function classifyCodexTool(name: string): ToolClass {
  if (name === 'Bash' || name === 'exec_command' || name === 'shell') return 'shell';
  if (name === 'apply_patch' || name === 'Edit' || name === 'Write') return 'write';
  if (name.startsWith('mcp__')) return 'mcp';
  return 'other';
}

const HOOK_EVENTS = ['SessionStart', 'UserPromptSubmit', 'PreToolUse', 'PostToolUse', 'Stop'];
/** Seconds; long enough for an approval card. */
const HOOK_TIMEOUT_S = 600;
/** Seconds; the manager's `wait` can take up to 13 minutes (its MCP bridge waits 14). */
const MCP_TOOL_TIMEOUT_S = 840;

/** A TOML string (TOML basic strings take JSON's escapes). */
const str = (s: string) => JSON.stringify(s);
const inlineTable = (o: Record<string, string>) =>
  `{ ${Object.entries(o)
    .map(([k, v]) => `${str(k)} = ${v}`)
    .join(', ')} }`;

/** One `-c` override per hook event, each running the hook shim for every tool. */
export function codexHookOverrides(hookCommand: string): string[] {
  const command = `${hookCommand} --cli=codex`;
  return HOOK_EVENTS.flatMap((event) => [
    '-c',
    `hooks.${event}=[{ matcher = ".*", hooks = [{ type = "command", command = ${str(command)}, timeout = ${HOOK_TIMEOUT_S} }] }]`,
  ]);
}

export function codexLaunchPlan(o: LaunchOptions): LaunchPlan {
  // Codex has no per-agent skill folder: the skills' text goes with the standing instructions.
  const skills = (o.skills ?? [])
    .map((s) => `\n\n---\n\n## Skill: ${s.name}\n\n${s.content.replace(/^---[\s\S]*?---\s*/, '')}`)
    .join('');
  const args = [
    'exec',
    '--json',
    '--ignore-user-config',
    '--skip-git-repo-check',
    // Changes inside the workspace; Floorlead's hooks decide the rest.
    '--sandbox',
    'workspace-write',
    '--dangerously-bypass-hook-trust',
    '-c',
    'approval_policy="never"',
    '-c',
    `developer_instructions=${str(o.systemPrompt + skills)}`,
    ...codexHookOverrides(o.hookCommand),
  ];
  if (o.mcpServer) {
    const { name, command, args: serverArgs, env } = o.mcpServer;
    const table = inlineTable({
      command: str(command),
      args: `[${serverArgs.map(str).join(', ')}]`,
      env: inlineTable(Object.fromEntries(Object.entries(env).map(([k, v]) => [k, str(v)]))),
      tool_timeout_sec: String(MCP_TOOL_TIMEOUT_S),
    });
    args.push('-c', `mcp_servers.${name}=${table}`);
  }
  if (o.model !== undefined && o.model !== 'default') args.push('--model', o.model);
  return { command: 'codex', args, env: { ...o.env }, files: [] };
}

const payloadSchema = z.looseObject({
  hook_event_name: z.string(),
  session_id: z.string().optional(),
  tool_name: z.string().optional(),
  tool_input: z.unknown().optional(),
  prompt: z.string().optional(),
  transcript_path: z.string().optional(),
});

export function parseCodexHook(payload: unknown): AgentEvent {
  const r = payloadSchema.safeParse(payload);
  if (!r.success) return { type: 'unknown', name: 'invalid' };
  const p = r.data;
  switch (p.hook_event_name) {
    case 'PreToolUse': {
      const tool = p.tool_name ?? '';
      return { type: 'tool_request', tool, toolClass: classifyCodexTool(tool), input: p.tool_input };
    }
    case 'PostToolUse': {
      const tool = p.tool_name ?? '';
      return { type: 'tool_done', tool, toolClass: classifyCodexTool(tool) };
    }
    case 'UserPromptSubmit':
      return p.prompt === undefined
        ? { type: 'prompt_submitted' }
        : { type: 'prompt_submitted', prompt: p.prompt };
    case 'Stop':
      return p.transcript_path
        ? { type: 'turn_end', transcriptPath: p.transcript_path }
        : { type: 'turn_end' };
    case 'SessionStart':
      return p.session_id === undefined
        ? { type: 'session_start' }
        : { type: 'session_start', sessionId: p.session_id };
    default:
      return { type: 'unknown', name: p.hook_event_name };
  }
}

/**
 * Allowing prints nothing: the run never asks for approval (approval_policy "never"), and Codex
 * documents a bare allow only together with a rewritten input.
 */
export function formatCodexVerdict(event: AgentEvent, verdict: EventVerdict): HookResponse {
  const out = (o: object): HookResponse => ({ exitCode: 0, stdout: JSON.stringify(o) });
  if (event.type === 'turn_end' && verdict.action === 'continue') {
    return out({ decision: 'block', reason: verdict.reason });
  }
  if (event.type === 'tool_request' && verdict.action === 'deny') {
    return out({
      hookSpecificOutput: {
        hookEventName: 'PreToolUse',
        permissionDecision: 'deny',
        permissionDecisionReason: verdict.reason,
      },
    });
  }
  return { exitCode: 0 };
}

// Headless: `codex exec --json` prints JSON lines: thread.started, turn.started, item.started /
// item.updated / item.completed (agent_message, command_execution, file_change, mcp_tool_call…),
// turn.completed (usage), turn.failed, error.

const item = z.looseObject({
  type: z.string(),
  text: z.string().optional(),
  status: z.string().optional(),
  exit_code: z.number().nullable().optional(),
});

const streamLine = z.looseObject({
  type: z.string(),
  thread_id: z.string().optional(),
  item: item.optional(),
  usage: z
    .looseObject({
      input_tokens: z.number().optional(),
      cached_input_tokens: z.number().optional(),
      cache_write_input_tokens: z.number().optional(),
      output_tokens: z.number().optional(),
      reasoning_output_tokens: z.number().optional(),
    })
    .optional(),
  error: z.looseObject({ message: z.string().optional() }).optional(),
  message: z.string().optional(),
});

/** What a usage-limit or rate-limit error reads like (Codex documents no field for it). */
const LIMIT_TEXT = /usage limit|rate.?limit|quota|too many requests|\b429\b/i;
const TOOL_ITEMS = new Set(['command_execution', 'mcp_tool_call', 'file_change', 'web_search']);

export function parseCodexStreamLine(line: string): HeadlessOutput | null {
  let json: unknown;
  try {
    json = JSON.parse(line);
  } catch {
    return null;
  }
  const r = streamLine.safeParse(json);
  if (!r.success) return null;
  const m = r.data;
  switch (m.type) {
    case 'thread.started':
      return m.thread_id ? { type: 'session', sessionId: m.thread_id } : null;
    case 'item.started':
      return m.item && TOOL_ITEMS.has(m.item.type) ? { type: 'tool' } : null;
    case 'item.completed': {
      const it = m.item;
      if (!it) return null;
      if (it.type === 'agent_message') return it.text ? { type: 'text', text: it.text } : null;
      if (TOOL_ITEMS.has(it.type) && it.type !== 'web_search') {
        const failed =
          it.status === 'failed' ||
          (it.exit_code !== undefined && it.exit_code !== null && it.exit_code !== 0);
        return { type: 'toolResult', failed };
      }
      return null;
    }
    case 'turn.completed': {
      const u = m.usage;
      const out: HeadlessOutput & { type: 'result' } = { type: 'result', ok: true, text: '' };
      if (u) {
        const cached = u.cached_input_tokens ?? 0;
        out.tokens = {
          input: Math.max(0, (u.input_tokens ?? 0) - cached),
          output: (u.output_tokens ?? 0) + (u.reasoning_output_tokens ?? 0),
          cacheRead: cached,
          cacheWrite: u.cache_write_input_tokens ?? 0,
        };
      }
      return out;
    }
    case 'turn.failed': {
      const text = m.error?.message ?? 'The run ended with an error.';
      const out: HeadlessOutput & { type: 'result' } = { type: 'result', ok: false, text };
      if (LIMIT_TEXT.test(text)) out.limitReached = true;
      return out;
    }
    case 'error':
      return m.message ? { type: 'text', text: m.message } : null;
    default:
      return null;
  }
}

export const codexHeadless: HeadlessSupport = {
  // The launch plan already holds `exec` and its options; `resume` goes after them.
  args: (run: HeadlessRun) => (run.resume ? ['resume', run.sessionId, '-'] : ['-']),
  parseLine: parseCodexStreamLine,
};

export const codexAdapter: AgentAdapter = {
  id: 'codex',
  displayName: 'Codex CLI',
  command: 'codex',
  launchPlan: codexLaunchPlan,
  parseHookEvent: parseCodexHook,
  formatVerdict: formatCodexVerdict,
  classifyTool: classifyCodexTool,
  headless: codexHeadless,
};
