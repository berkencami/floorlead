export type {
  AgentAdapter,
  ConfigFile,
  HeadlessOutput,
  HeadlessRun,
  HeadlessSupport,
  LaunchOptions,
  LaunchPlan,
  McpServer,
  SkillFile,
  TokenUsage,
  LimitWindow,
  AccountLimits,
} from './types.ts';
export {
  claudeAdapter,
  claudeHookSettings,
  claudeLaunchPlan,
  classifyClaudeTool,
  formatClaudeVerdict,
  parseClaudeHook,
  parseClaudeStreamLine,
} from './claude.ts';
export {
  classifyCodexTool,
  codexAdapter,
  codexHookOverrides,
  codexLaunchPlan,
  formatCodexVerdict,
  parseCodexHook,
  parseCodexStreamLine,
} from './codex.ts';
export {
  classifyGeminiTool,
  formatGeminiVerdict,
  geminiAdapter,
  geminiHookCommand,
  geminiLaunchPlan,
  parseGeminiHook,
  parseGeminiStreamLine,
} from './gemini.ts';

import type { AgentAdapter } from './types.ts';
import { claudeAdapter } from './claude.ts';
import { codexAdapter } from './codex.ts';
import { geminiAdapter } from './gemini.ts';

const ADAPTERS: Record<string, AgentAdapter> = {
  claude: claudeAdapter,
  codex: codexAdapter,
  gemini: geminiAdapter,
};

export function getAdapter(id: string): AgentAdapter | undefined {
  return ADAPTERS[id];
}

export function adapterIds(): string[] {
  return Object.keys(ADAPTERS);
}
