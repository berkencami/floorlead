// The message the hook shim sends for every CLI hook event, and the answer it relays.
// packages/hook-shim/hook-shim.cjs implements the client side without dependencies;
// test/hookShim.test.ts keeps the two in sync.
import { z } from 'zod';

export const HOOK_PROTOCOL_VERSION = 1;

/** Environment variables Floorlead sets for an agent process; the shim reads them. */
export const HOOK_ENV = {
  endpoint: 'FLOORLEAD_HOOK_ENDPOINT',
  token: 'FLOORLEAD_HOOK_TOKEN',
  agentId: 'FLOORLEAD_AGENT_ID',
} as const;

export const hookRequestSchema = z.object({
  v: z.literal(HOOK_PROTOCOL_VERSION),
  token: z.string().min(1),
  agentId: z.string().min(1),
  /** Which adapter's payload format this is, from the shim's `--cli=` argument. */
  cli: z.string().min(1),
  payload: z.unknown(),
});

/** What the shim prints and how it exits; the adapter decides the CLI-specific format. */
export const hookResponseSchema = z.object({
  exitCode: z.int().min(0).max(255),
  stdout: z.string().optional(),
  stderr: z.string().optional(),
});

export type HookRequest = z.infer<typeof hookRequestSchema>;
export type HookResponse = z.infer<typeof hookResponseSchema>;
