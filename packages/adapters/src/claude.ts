// Claude Code adapter.
// Hooks: https://docs.anthropic.com/en/docs/claude-code/hooks
import { join } from 'node:path';
import type { AgentEvent, EventVerdict, ToolClass } from '@floorlead/core';
import type { HookResponse } from '@floorlead/transport';
import { z } from 'zod';
import type {
  AccountLimits,
  AgentAdapter,
  LimitWindow,
  HeadlessOutput,
  HeadlessRun,
  HeadlessSupport,
  LaunchOptions,
  LaunchPlan,
} from './types.ts';

const WRITE_TOOLS = new Set(['Edit', 'Write', 'MultiEdit', 'NotebookEdit']);
const SHELL_TOOLS = new Set(['Bash', 'PowerShell']);
const READ_TOOLS = new Set([
  'Read',
  'Glob',
  'Grep',
  'LS',
  'NotebookRead',
  'WebFetch',
  'WebSearch',
  'BashOutput',
]);

export function classifyClaudeTool(name: string): ToolClass {
  if (WRITE_TOOLS.has(name)) return 'write';
  if (SHELL_TOOLS.has(name)) return 'shell';
  if (READ_TOOLS.has(name)) return 'read';
  if (name.startsWith('mcp__')) return 'mcp';
  return 'other';
}

/** Events Floorlead listens to. PreToolUse is the only one that can block. */
const HOOK_EVENTS = [
  'PreToolUse',
  'PostToolUse',
  'UserPromptSubmit',
  'Stop',
  'SessionStart',
  'Notification',
] as const;
const TOOL_EVENTS = new Set<string>(['PreToolUse', 'PostToolUse']);
/** Long enough for the user to answer an approval card (the app gives up after 9 minutes). */
const HOOK_TIMEOUT_S = 600;

export function claudeHookSettings(hookCommand: string): object {
  const entry = (event: string) => ({
    ...(TOOL_EVENTS.has(event) ? { matcher: '*' } : {}),
    hooks: [{ type: 'command', command: hookCommand, timeout: HOOK_TIMEOUT_S }],
  });
  return { hooks: Object.fromEntries(HOOK_EVENTS.map((e) => [e, [entry(e)]])) };
}

const payloadSchema = z.looseObject({
  hook_event_name: z.string(),
  session_id: z.string().optional(),
  tool_name: z.string().optional(),
  tool_input: z.unknown().optional(),
  prompt: z.string().optional(),
  message: z.string().optional(),
  transcript_path: z.string().optional(),
});

export function parseClaudeHook(payload: unknown): AgentEvent {
  const r = payloadSchema.safeParse(payload);
  if (!r.success) return { type: 'unknown', name: 'invalid' };
  const p = r.data;
  switch (p.hook_event_name) {
    case 'PreToolUse': {
      const tool = p.tool_name ?? '';
      return { type: 'tool_request', tool, toolClass: classifyClaudeTool(tool), input: p.tool_input };
    }
    case 'PostToolUse': {
      const tool = p.tool_name ?? '';
      return { type: 'tool_done', tool, toolClass: classifyClaudeTool(tool) };
    }
    case 'UserPromptSubmit':
      return p.prompt === undefined
        ? { type: 'prompt_submitted' }
        : { type: 'prompt_submitted', prompt: p.prompt };
    case 'Stop':
      // The transcript has the turn's token use (the manager's terminal shows no other numbers).
      return p.transcript_path
        ? { type: 'turn_end', transcriptPath: p.transcript_path }
        : { type: 'turn_end' };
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

export function formatClaudeVerdict(event: AgentEvent, verdict: EventVerdict): HookResponse {
  if (event.type === 'turn_end' && verdict.action === 'continue') {
    // A Stop hook that blocks keeps Claude working; the reason is its next instruction.
    return { exitCode: 0, stdout: JSON.stringify({ decision: 'block', reason: verdict.reason }) };
  }
  if (event.type !== 'tool_request' || verdict.action === 'none' || verdict.action === 'continue') {
    return { exitCode: 0 };
  }
  const output = {
    hookSpecificOutput: {
      hookEventName: 'PreToolUse',
      permissionDecision: verdict.action,
      ...(verdict.action === 'deny' ? { permissionDecisionReason: verdict.reason } : {}),
    },
  };
  return { exitCode: 0, stdout: JSON.stringify(output) };
}

/** Claude Code's MCP tool timeout; manager tools such as `wait` block for minutes. */
const MCP_TOOL_TIMEOUT_MS = 15 * 60 * 1000;

export function claudeLaunchPlan(o: LaunchOptions): LaunchPlan {
  const settingsPath = join(o.configDir, 'claude-settings.json');
  const promptPath = join(o.configDir, 'system-prompt.md');
  const mcpPath = join(o.configDir, 'mcp.json');
  const args = ['--settings', settingsPath, '--append-system-prompt-file', promptPath, '--strict-mcp-config'];
  const env = { ...o.env };
  const json = (v: unknown) => `${JSON.stringify(v, null, 2)}\n`;
  const files = [
    { path: settingsPath, content: json(claudeHookSettings(`${o.hookCommand} --cli=claude`)) },
    { path: promptPath, content: o.systemPrompt },
  ];
  if (o.mcpServer) {
    const { name, command, args: serverArgs, env: serverEnv } = o.mcpServer;
    const config = { mcpServers: { [name]: { type: 'stdio', command, args: serverArgs, env: serverEnv } } };
    files.push({ path: mcpPath, content: json(config) });
    args.push('--mcp-config', mcpPath);
    env['MCP_TOOL_TIMEOUT'] = String(MCP_TOOL_TIMEOUT_MS);
  }
  if (o.model !== undefined && o.model !== 'default') args.push('--model', o.model);
  if (o.subagentModel !== undefined && o.subagentModel !== 'inherit') {
    env['CLAUDE_CODE_SUBAGENT_MODEL'] = o.subagentModel;
  }

  // Skills ship as a plugin loaded for this session only; they show up as `floorlead:<name>`.
  const pluginDir = join(o.configDir, 'plugin');
  const cleanDirs: string[] = [];
  if (o.skills?.length) {
    files.push({
      path: join(pluginDir, '.claude-plugin', 'plugin.json'),
      content: json({
        name: PLUGIN_NAME,
        description: 'Floorlead built-in skills',
        version: '0.0.0',
        license: 'MIT',
      }),
    });
    for (const s of o.skills)
      files.push({ path: join(pluginDir, 'skills', s.name, 'SKILL.md'), content: s.content });
    args.push('--plugin-dir', pluginDir);
  }
  cleanDirs.push(pluginDir);
  return { command: 'claude', args, env, files, cleanDirs };
}

const PLUGIN_NAME = 'floorlead';

// Headless mode: `claude -p` reads the task from stdin and prints stream-json events.
// https://docs.anthropic.com/en/docs/claude-code/sdk/sdk-headless

const streamLine = z.looseObject({
  type: z.string(),
  subtype: z.string().optional(),
  session_id: z.string().optional(),
  message: z
    .looseObject({
      content: z.array(
        z.looseObject({ type: z.string(), text: z.string().optional(), is_error: z.boolean().optional() }),
      ),
    })
    .optional(),
  result: z.string().optional(),
  is_error: z.boolean().optional(),
  total_cost_usd: z.number().optional(),
  usage: z
    .looseObject({
      input_tokens: z.number().optional(),
      output_tokens: z.number().optional(),
      cache_read_input_tokens: z.number().optional(),
      cache_creation_input_tokens: z.number().optional(),
    })
    .optional(),
  rate_limit_info: z
    .looseObject({
      status: z.string(),
      resetsAt: z.number().optional(),
      unifiedWindows: z
        .record(
          z.string(),
          z.looseObject({ utilization: z.number(), resetsAt: z.number(), status: z.string() }),
        )
        .optional(),
    })
    .optional(),
});

/** What Claude Code prints when the account's limit is reached (several wordings over versions). */
const LIMIT_TEXT = /usage limit|limit reached|hit your (session |weekly |usage )?limit|rate.limit/i;

const seconds = (s: number) => (s < 1e12 ? s * 1000 : s);

function parseLimits(info: NonNullable<z.infer<typeof streamLine>['rate_limit_info']>): AccountLimits {
  const window = (key: string): LimitWindow | undefined => {
    const w = info.unifiedWindows?.[key];
    return w && { utilization: w.utilization, resetsAt: seconds(w.resetsAt), status: w.status };
  };
  const limits: AccountLimits = { status: info.status };
  if (info.resetsAt !== undefined) limits.resetsAt = seconds(info.resetsAt);
  const fiveHour = window('five_hour');
  const weekly = window('seven_day');
  if (fiveHour) limits.fiveHour = fiveHour;
  if (weekly) limits.weekly = weekly;
  return limits;
}

export function parseClaudeStreamLine(line: string): HeadlessOutput | null {
  let json: unknown;
  try {
    json = JSON.parse(line);
  } catch {
    return null;
  }
  const r = streamLine.safeParse(json);
  if (!r.success) return null;
  const m = r.data;
  if (m.type === 'system' && m.subtype === 'init' && m.session_id) {
    return { type: 'session', sessionId: m.session_id };
  }
  if (m.type === 'assistant' && m.message) {
    const text = m.message.content
      .filter((c) => c.type === 'text' && c.text)
      .map((c) => c.text)
      .join('\n')
      .trim();
    return text ? { type: 'text', text } : null;
  }
  // Tool results come back as a user message; one line may carry several.
  if (m.type === 'user' && m.message) {
    const results = m.message.content.filter((c) => c.type === 'tool_result');
    return results.length ? { type: 'toolResult', failed: results.some((c) => c.is_error === true) } : null;
  }
  if (m.type === 'rate_limit_event' && m.rate_limit_info) {
    return { type: 'limits', limits: parseLimits(m.rate_limit_info) };
  }
  if (m.type === 'result') {
    const ok = m.subtype === 'success' && m.is_error !== true;
    const text = m.result ?? (ok ? '' : `The run ended with ${m.subtype ?? 'an error'}.`);
    const out: HeadlessOutput & { type: 'result' } = { type: 'result', ok, text };
    if (m.total_cost_usd !== undefined) out.costUsd = m.total_cost_usd;
    if (m.usage) {
      out.tokens = {
        input: m.usage.input_tokens ?? 0,
        output: m.usage.output_tokens ?? 0,
        cacheRead: m.usage.cache_read_input_tokens ?? 0,
        cacheWrite: m.usage.cache_creation_input_tokens ?? 0,
      };
    }
    if (!ok && LIMIT_TEXT.test(text)) out.limitReached = true;
    return out;
  }
  return null;
}

export const claudeHeadless: HeadlessSupport = {
  args: (run: HeadlessRun) => [
    '-p',
    '--output-format',
    'stream-json',
    '--verbose',
    run.resume ? '--resume' : '--session-id',
    run.sessionId,
    ...(run.maxTurns !== undefined ? ['--max-turns', String(run.maxTurns)] : []),
  ],
  parseLine: parseClaudeStreamLine,
};

export const claudeAdapter: AgentAdapter = {
  id: 'claude',
  displayName: 'Claude Code',
  command: 'claude',
  launchPlan: claudeLaunchPlan,
  parseHookEvent: parseClaudeHook,
  formatVerdict: formatClaudeVerdict,
  classifyTool: classifyClaudeTool,
  headless: claudeHeadless,
};
