// Gemini CLI adapter (checked against Gemini CLI 0.62).
// Hooks: BeforeTool can deny (`{"decision":"deny","reason":…}`); AfterAgent with
// `{"decision":"block","reason":…}` makes the agent go on with the reason as its next message.
// Each agent gets its own GEMINI_CLI_HOME (settings, hooks, context, skills), so the user's
// ~/.gemini is never touched. The API key lives in the OS keychain or the environment, which a
// private home does not change; Google sign-in keeps its tokens in the home folder and is not
// carried over.
import { join } from 'node:path';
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

const WRITE_TOOLS = new Set(['write_file', 'replace']);
const SHELL_TOOLS = new Set(['run_shell_command']);
const READ_TOOLS = new Set([
  'read_file',
  'read_many_files',
  'grep_search',
  'glob',
  'list_directory',
  'web_fetch',
  'google_web_search',
  'get_internal_docs',
]);

export function classifyGeminiTool(name: string): ToolClass {
  if (WRITE_TOOLS.has(name)) return 'write';
  if (SHELL_TOOLS.has(name)) return 'shell';
  if (READ_TOOLS.has(name)) return 'read';
  if (name.startsWith('mcp_') || name.includes('__')) return 'mcp';
  return 'other';
}

const HOOK_EVENTS = ['BeforeTool', 'AfterTool', 'BeforeAgent', 'AfterAgent', 'SessionStart', 'Notification'];
const TOOL_EVENTS = new Set(['BeforeTool', 'AfterTool']);
/** Gemini counts hook timeouts in milliseconds; long enough for an approval card. */
const HOOK_TIMEOUT_MS = 600_000;

/**
 * Gemini may strip variables that look like secrets (our channel token among them) from the hook
 * environment, but always adds a hook's own `env`: the channel goes there.
 */
export function geminiHookSettings(
  hookCommand: string,
  env: Record<string, string> = {},
): Record<string, unknown> {
  const entry = (event: string) => ({
    ...(TOOL_EVENTS.has(event) ? { matcher: '.*' } : {}),
    hooks: [
      {
        type: 'command',
        command: hookCommand,
        timeout: HOOK_TIMEOUT_MS,
        ...(Object.keys(env).length ? { env } : {}),
      },
    ],
  });
  return Object.fromEntries(HOOK_EVENTS.map((e) => [e, [entry(e)]]));
}

const payloadSchema = z.looseObject({
  hook_event_name: z.string(),
  session_id: z.string().optional(),
  tool_name: z.string().optional(),
  tool_input: z.unknown().optional(),
  prompt: z.string().optional(),
  message: z.string().optional(),
});

export function parseGeminiHook(payload: unknown): AgentEvent {
  const r = payloadSchema.safeParse(payload);
  if (!r.success) return { type: 'unknown', name: 'invalid' };
  const p = r.data;
  switch (p.hook_event_name) {
    case 'BeforeTool': {
      const tool = p.tool_name ?? '';
      return { type: 'tool_request', tool, toolClass: classifyGeminiTool(tool), input: p.tool_input };
    }
    case 'AfterTool': {
      const tool = p.tool_name ?? '';
      return { type: 'tool_done', tool, toolClass: classifyGeminiTool(tool) };
    }
    case 'BeforeAgent':
      return p.prompt === undefined
        ? { type: 'prompt_submitted' }
        : { type: 'prompt_submitted', prompt: p.prompt };
    case 'AfterAgent':
      return { type: 'turn_end' };
    case 'SessionStart':
      return p.session_id === undefined
        ? { type: 'session_start' }
        : { type: 'session_start', sessionId: p.session_id };
    case 'Notification':
      return { type: 'notification', message: p.message ?? '' };
    default:
      return { type: 'unknown', name: p.hook_event_name };
  }
}

export function formatGeminiVerdict(event: AgentEvent, verdict: EventVerdict): HookResponse {
  const out = (o: object): HookResponse => ({ exitCode: 0, stdout: JSON.stringify(o) });
  if (event.type === 'turn_end' && verdict.action === 'continue') {
    return out({ decision: 'block', reason: verdict.reason });
  }
  if (event.type !== 'tool_request') return { exitCode: 0 };
  if (verdict.action === 'deny') return out({ decision: 'deny', reason: verdict.reason });
  if (verdict.action === 'allow') return out({ decision: 'allow' });
  return { exitCode: 0 };
}

/**
 * Gemini runs hook command lines through PowerShell on Windows, where a quoted program path
 * needs the call operator.
 */
export function geminiHookCommand(hookCommand: string, os: LaunchOptions['os']): string {
  const cmd = `${hookCommand} --cli=gemini`;
  return os === 'windows' && cmd.startsWith('"') ? `& ${cmd}` : cmd;
}

export function geminiLaunchPlan(o: LaunchOptions): LaunchPlan {
  const home = join(o.configDir, 'gemini-home');
  const dotGemini = join(home, '.gemini');
  const skillsDir = join(dotGemini, 'skills');
  const settings = {
    ...(o.baseSettings ?? {}),
    hooksConfig: { enabled: true },
    hooks: geminiHookSettings(geminiHookCommand(o.hookCommand, o.os), o.env),
    // No MCP servers of the user's: the agent gets exactly what Floorlead gives it.
    mcpServers: {},
    // Read the project's AGENTS.md like its own GEMINI.md (how to build and test).
    context: { fileName: ['GEMINI.md', 'AGENTS.md'] },
  };
  const json = (v: unknown) => `${JSON.stringify(v, null, 2)}\n`;
  const files = [
    { path: join(dotGemini, 'settings.json'), content: json(settings) },
    // Gemini reads the global context file into every session: the standing instructions.
    { path: join(dotGemini, 'GEMINI.md'), content: o.systemPrompt },
    ...(o.skills ?? []).map((s) => ({ path: join(skillsDir, s.name, 'SKILL.md'), content: s.content })),
  ];
  const args: string[] = [];
  if (o.model !== undefined && o.model !== 'default') args.push('--model', o.model);
  return {
    command: 'gemini',
    args,
    env: { ...o.env, GEMINI_CLI_HOME: home },
    files,
    cleanDirs: [skillsDir],
  };
}

// Headless: `gemini -p … --output-format stream-json` reads the task from stdin and prints
// JSON lines: init, message (user / assistant deltas), tool_use, tool_result, error, result.

const streamLine = z.looseObject({
  type: z.string(),
  session_id: z.string().optional(),
  role: z.string().optional(),
  content: z.unknown().optional(),
  delta: z.boolean().optional(),
  status: z.string().optional(),
  error: z.looseObject({ type: z.string().optional(), message: z.string().optional() }).optional(),
  stats: z
    .looseObject({
      input_tokens: z.number().optional(),
      output_tokens: z.number().optional(),
      cached: z.number().optional(),
      input: z.number().optional(),
    })
    .optional(),
});

/** What Gemini says when the account's quota is used up. */
const QUOTA_TEXT = /quota|RESOURCE_EXHAUSTED|rate limit|\b429\b/i;

export function parseGeminiStreamLine(line: string): HeadlessOutput | null {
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
    case 'init':
      return m.session_id ? { type: 'session', sessionId: m.session_id } : null;
    case 'message':
      if (m.role !== 'assistant' || typeof m.content !== 'string' || !m.content) return null;
      return m.delta ? { type: 'text', text: m.content, delta: true } : { type: 'text', text: m.content };
    case 'tool_use':
      return { type: 'tool' };
    case 'tool_result':
      return { type: 'toolResult', failed: m.status !== 'success' };
    case 'result': {
      const ok = m.status === 'success';
      const out: HeadlessOutput & { type: 'result' } = {
        type: 'result',
        ok,
        // The final message arrives as assistant deltas; the app keeps them as the report.
        text: ok ? '' : (m.error?.message ?? 'The run ended with an error.'),
      };
      if (m.stats) {
        const cached = m.stats.cached ?? 0;
        out.tokens = {
          input: m.stats.input ?? Math.max(0, (m.stats.input_tokens ?? 0) - cached),
          output: m.stats.output_tokens ?? 0,
          cacheRead: cached,
          cacheWrite: 0,
        };
      }
      if (!ok && QUOTA_TEXT.test(out.text)) out.limitReached = true;
      return out;
    }
    default:
      return null;
  }
}

export const geminiHeadless: HeadlessSupport = {
  args: (run: HeadlessRun) => [
    // The task comes on stdin; -p switches to headless mode and is appended to it.
    '-p',
    'Do the task given above.',
    '--output-format',
    'stream-json',
    // Floorlead's BeforeTool hook decides; Gemini's own prompts would have nobody to answer.
    '--approval-mode',
    'yolo',
    '--skip-trust',
    ...(run.resume ? ['--resume', run.sessionId] : ['--session-id', run.sessionId]),
  ],
  parseLine: parseGeminiStreamLine,
};

export const geminiAdapter: AgentAdapter = {
  id: 'gemini',
  displayName: 'Gemini CLI',
  command: 'gemini',
  launchPlan: geminiLaunchPlan,
  parseHookEvent: parseGeminiHook,
  formatVerdict: formatGeminiVerdict,
  classifyTool: classifyGeminiTool,
  headless: geminiHeadless,
};
