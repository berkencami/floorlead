// Agent lifecycle events, independent of the CLI that produced them. Adapters translate
// their CLI's hook payloads into these; the rest of Floorlead only sees this shape.
import type { ToolClass } from '../policy/toolPolicy.ts';

export type AgentEvent =
  | { type: 'session_start'; sessionId?: string }
  | { type: 'prompt_submitted'; prompt?: string }
  | { type: 'tool_request'; tool: string; toolClass: ToolClass; input: unknown }
  | { type: 'tool_done'; tool: string; toolClass: ToolClass }
  | { type: 'turn_end'; transcriptPath?: string }
  | { type: 'notification'; message: string }
  | { type: 'unknown'; name: string };

/**
 * What the app answers to an event. Only `tool_request` can be allowed or denied: `allow` skips
 * the CLI's own permission prompt, `none` leaves it to the CLI. Only `turn_end` can be told to
 * `continue`: the agent keeps working, with `reason` as its next instruction (autonomous runs).
 */
export type EventVerdict =
  | { action: 'none' }
  | { action: 'allow' }
  | { action: 'deny'; reason: string }
  | { action: 'continue'; reason: string };
