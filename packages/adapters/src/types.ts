import type { AgentEvent, EventVerdict, ToolClass } from '@floorlead/core';
import type { HookResponse } from '@floorlead/transport';

/** A file the app writes before launching the agent (paths are absolute). */
export interface ConfigFile {
  path: string;
  content: string;
}

/** Everything needed to start an agent process; the app resolves `command` on PATH. */
export interface LaunchPlan {
  command: string;
  args: string[];
  env: Record<string, string>;
  files: ConfigFile[];
  /** Generated folders emptied before `files` are written, so nothing stale is left behind. */
  cleanDirs?: string[];
}

/** A skill in the Agent Skills format: its SKILL.md, frontmatter included. */
export interface SkillFile {
  name: string;
  content: string;
}

/** A local MCP server (stdio) the agent connects to. `command` is an absolute path. */
export interface McpServer {
  name: string;
  command: string;
  args: string[];
  env: Record<string, string>;
}

export interface LaunchOptions {
  /** Per-agent folder for generated config; never the user's global CLI config. */
  configDir: string;
  /** Command line that runs the hook shim; the adapter appends `--cli=<id>`. */
  hookCommand: string;
  /** Text appended to the CLI's system prompt. */
  systemPrompt: string;
  /** Extra environment for the agent process (endpoint, token, agent id). */
  env: Record<string, string>;
  /** The only MCP server the agent gets; without it, the agent gets none. */
  mcpServer?: McpServer;
  /** CLI-specific model name; omitted or `default` keeps the CLI's default. */
  model?: string;
  /** Skills installed for this agent only, in its config folder. */
  skills?: SkillFile[];
  /** Model for subagents the agent starts itself; omitted or `inherit` keeps the agent's own. */
  subagentModel?: string;
  /** The OS the agent runs on; decides how hook command lines are written. */
  os?: 'windows' | 'macos' | 'linux';
  /**
   * Parts of the user's own CLI settings the agent needs (e.g. Gemini's auth type), copied into
   * the agent's private config. Never secrets.
   */
  baseSettings?: Record<string, unknown>;
}

/** One task for a worker without a terminal. The task text goes to the process's stdin. */
export interface HeadlessRun {
  /** Session to create (first task) or continue (follow-up tasks). */
  sessionId: string;
  resume: boolean;
  /** End the task after this many agent turns. */
  maxTurns?: number;
}

/** Tokens one run used, as the CLI reports them. */
export interface TokenUsage {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
}

/** One usage window of the account (5-hour or weekly); `utilization` is 0..1. */
export interface LimitWindow {
  utilization: number;
  /** Epoch milliseconds. */
  resetsAt: number;
  status: string;
}

/** The account's usage limits, as the CLI last reported them. */
export interface AccountLimits {
  /** `allowed`, `allowed_warning` or `rejected` (the limit is reached). */
  status: string;
  /** When the binding window resets, epoch milliseconds. */
  resetsAt?: number;
  fiveHour?: LimitWindow;
  weekly?: LimitWindow;
}

/** What a headless worker printed, translated from the CLI's output format. */
export type HeadlessOutput =
  | { type: 'session'; sessionId: string }
  /** What the agent says. `delta`: a piece of a message that streams in. */
  | { type: 'text'; text: string; delta?: boolean }
  /** The agent used a tool: whatever it says next is a new message. */
  | { type: 'tool' }
  /** A tool call came back; `failed` when it reported an error (the circuit breaker counts them). */
  | { type: 'toolResult'; failed: boolean }
  | { type: 'limits'; limits: AccountLimits }
  | {
      type: 'result';
      ok: boolean;
      text: string;
      costUsd?: number;
      tokens?: TokenUsage;
      /** The run ended because the account's usage limit was reached. */
      limitReached?: boolean;
    };

export interface HeadlessSupport {
  /** Arguments added to the launch plan's arguments for one task. */
  args(run: HeadlessRun): string[];
  /** One line of the process's stdout → an event, or null to ignore it. */
  parseLine(line: string): HeadlessOutput | null;
}

export interface AgentAdapter {
  id: string;
  displayName: string;
  /** Executable name looked up on PATH. */
  command: string;
  launchPlan(options: LaunchOptions): LaunchPlan;
  /** Hook payload → common event. */
  parseHookEvent(payload: unknown): AgentEvent;
  /** Common verdict → what the shim prints and how it exits. */
  formatVerdict(event: AgentEvent, verdict: EventVerdict): HookResponse;
  classifyTool(name: string): ToolClass;
  /** Present when the CLI can run tasks without a terminal, which workers need. */
  headless?: HeadlessSupport;
}
