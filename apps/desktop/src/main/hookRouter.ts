// Answers messages from agent processes over the local channel: hook events from the hook shim
// and tool calls from the manager's MCP bridge. Checks the token, finds the agent, asks the
// policy (and, when the policy says so, the user) and formats the answer for that CLI.
import type { AgentAdapter } from '@floorlead/adapters';
import {
  decideToolUse,
  type Actor,
  type AgentEvent,
  type Decision,
  type EventVerdict,
} from '@floorlead/core';
import {
  bridgeRequestSchema,
  hookRequestSchema,
  type BridgeCallResponse,
  type BridgeListResponse,
  type BridgeTool,
  type HookResponse,
} from '@floorlead/transport';
import { timingSafeEqual } from 'node:crypto';

export interface RegisteredAgent {
  actor: Actor;
  adapter: AgentAdapter;
  /**
   * Allowed calls skip the CLI's own permission prompt. Headless workers have nobody to answer
   * one; the manager's terminal keeps the CLI's prompts.
   */
  autoAllow: boolean | (() => boolean);
  /** The tools this agent's MCP bridge serves (each office's manager has its own). */
  tools?: ToolHost;
  /**
   * Sees every tool request before the policy (the circuit breaker): a reason refuses the call and
   * is what the agent is told.
   */
  watch?: (tool: string, input: unknown) => string | null;
}

export interface RoutedEvent {
  agentId: string;
  event: AgentEvent;
  /** The final decision for a tool request; `asked` when the user decided. */
  decision?: Decision;
  asked?: boolean;
  /** A turn end the app answered with "continue": the agent keeps working. */
  continued?: boolean;
}

/** The app's manager tools, served through the MCP bridge. */
export interface ToolHost {
  list(agentId: string): BridgeTool[];
  call(agentId: string, name: string, args: Record<string, unknown>): Promise<BridgeCallResponse>;
}

/** Asks the user about a tool request; resolves to true when approved. */
export type AskUser = (agentId: string, event: AgentEvent, reason: string) => Promise<boolean>;

/** The shim and the bridge treat `{ error }` as "could not check": tool requests are blocked. */
export type RouterReply = HookResponse | BridgeListResponse | BridgeCallResponse | { error: string };

const sameToken = (a: string, b: string) => {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
};

const isBridgeMessage = (raw: unknown) =>
  typeof raw === 'object' && raw !== null && 'kind' in raw && typeof raw.kind === 'string';

/** When an agent's turn ends: its next instruction to keep it working, or null to let it stop. */
export type ContinueTurn = (agentId: string) => string | null;

export interface HookRouterOptions {
  ask?: AskUser;
  tools?: ToolHost;
  continueTurn?: ContinueTurn;
}

export class HookRouter {
  private readonly agents = new Map<string, RegisteredAgent>();
  private tools: ToolHost | undefined;
  private readonly ask: AskUser;
  private readonly continueTurn: ContinueTurn | undefined;

  constructor(
    private readonly token: string,
    private readonly onEvent: (e: RoutedEvent) => void,
    options: HookRouterOptions = {},
  ) {
    this.tools = options.tools;
    this.ask = options.ask ?? (() => Promise.resolve(false));
    this.continueTurn = options.continueTurn;
  }

  setToolHost(tools: ToolHost): void {
    this.tools = tools;
  }

  register(agentId: string, agent: RegisteredAgent): void {
    this.agents.set(agentId, agent);
  }

  unregister(agentId: string): void {
    this.agents.delete(agentId);
  }

  async handle(raw: unknown): Promise<RouterReply> {
    return isBridgeMessage(raw) ? this.handleBridge(raw) : this.handleHook(raw);
  }

  private async handleHook(raw: unknown): Promise<RouterReply> {
    const parsed = hookRequestSchema.safeParse(raw);
    if (!parsed.success) return { error: 'invalid request' };
    const req = parsed.data;
    if (!sameToken(req.token, this.token)) return { error: 'invalid token' };
    const agent = this.agents.get(req.agentId);
    if (!agent) return { error: `unknown agent ${req.agentId}` };
    if (req.cli !== agent.adapter.id) return { error: `agent ${req.agentId} is not a ${req.cli} agent` };

    const event = agent.adapter.parseHookEvent(req.payload);
    if (event.type === 'turn_end') {
      const next = this.continueTurn?.(req.agentId) ?? null;
      this.onEvent({ agentId: req.agentId, event, ...(next ? { continued: true } : {}) });
      return agent.adapter.formatVerdict(
        event,
        next ? { action: 'continue', reason: next } : { action: 'none' },
      );
    }
    if (event.type !== 'tool_request') {
      this.onEvent({ agentId: req.agentId, event });
      return agent.adapter.formatVerdict(event, { action: 'none' });
    }

    const refused = agent.watch?.(event.tool, event.input) ?? null;
    if (refused) {
      const denied: Decision = { action: 'deny', reason: refused };
      this.onEvent({ agentId: req.agentId, event, decision: denied });
      return agent.adapter.formatVerdict(event, denied);
    }

    let decision = decideToolUse(agent.actor, {
      name: event.tool,
      class: event.toolClass,
      input: event.input,
    });
    let asked = false;
    if (decision.action === 'ask') {
      asked = true;
      const approved = await this.ask(req.agentId, event, decision.reason);
      // The agent may have been stopped while the card was open.
      if (!this.agents.has(req.agentId)) return { error: `agent ${req.agentId} stopped` };
      decision = approved
        ? { action: 'allow' }
        : { action: 'deny', reason: `The user did not approve this. ${decision.reason}` };
    }

    let verdict: EventVerdict = { action: 'none' };
    if (decision.action === 'deny') verdict = decision;
    else {
      const autoAllow = typeof agent.autoAllow === 'function' ? agent.autoAllow() : agent.autoAllow;
      if (autoAllow || asked || event.toolClass === 'mcp') verdict = { action: 'allow' };
    }

    this.onEvent({ agentId: req.agentId, event, decision, ...(asked ? { asked } : {}) });
    return agent.adapter.formatVerdict(event, verdict);
  }

  private async handleBridge(raw: unknown): Promise<RouterReply> {
    const parsed = bridgeRequestSchema.safeParse(raw);
    if (!parsed.success) return { error: 'invalid request' };
    const req = parsed.data;
    if (!sameToken(req.token, this.token)) return { error: 'invalid token' };
    const agent = this.agents.get(req.agentId);
    if (!agent) return { error: `unknown agent ${req.agentId}` };
    const tools = agent.tools ?? this.tools;
    if (!tools) return { error: 'no tools available' };
    if (req.kind === 'tools/list') return { tools: tools.list(req.agentId) };
    return tools.call(req.agentId, req.name, req.arguments);
  }
}
