// Messages the MCP bridge (packages/hook-shim/mcp-bridge.cjs) exchanges with the app. The bridge
// is the manager's MCP server: it lists the app's manager tools and forwards each call.
import { z } from 'zod';

export const BRIDGE_PROTOCOL_VERSION = 1;

const base = {
  v: z.literal(BRIDGE_PROTOCOL_VERSION),
  token: z.string().min(1),
  agentId: z.string().min(1),
};

export const bridgeRequestSchema = z.discriminatedUnion('kind', [
  z.object({ ...base, kind: z.literal('tools/list') }),
  z.object({
    ...base,
    kind: z.literal('tools/call'),
    name: z.string().min(1),
    arguments: z.record(z.string(), z.unknown()).default({}),
  }),
]);

export interface BridgeTool {
  name: string;
  description: string;
  /** JSON Schema of the arguments. */
  inputSchema: Record<string, unknown>;
}

export type BridgeRequest = z.infer<typeof bridgeRequestSchema>;
export type BridgeListResponse = { tools: BridgeTool[] };
export type BridgeCallResponse = { text: string; isError: boolean };
