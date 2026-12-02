// Questions for the user, answered on cards in the app. The asking agent waits for the answer.
import type { ApprovalRequest } from '../shared/api.ts';

/** An unanswered card is denied after this long, a little before the CLI's hook timeout. */
export const APPROVAL_TIMEOUT_MS = 9 * 60 * 1000;

/** What is being asked: a risky tool call, hiring, a non-default CLI, or a commit. */
export type ApprovalKind = 'tool' | 'hire' | 'cli' | 'commit' | 'push';

/**
 * Answers in the user's place while they are away (autonomous runs): true or false, or null to
 * show the card as usual.
 */
export type AutoAnswer = (r: {
  agentId: string;
  kind: ApprovalKind;
  title: string;
  detail?: string;
}) => boolean | null;

interface Pending {
  request: ApprovalRequest;
  resolve: (approved: boolean) => void;
  timer: ReturnType<typeof setTimeout>;
}

export class Approvals {
  private readonly pending = new Map<string, Pending>();
  private nextId = 1;
  private auto: AutoAnswer | null = null;

  constructor(
    private readonly onChange: () => void,
    private readonly timeoutMs = APPROVAL_TIMEOUT_MS,
  ) {}

  list(): ApprovalRequest[] {
    return [...this.pending.values()].map((p) => p.request);
  }

  /** Sets (or clears) who answers while the user is away; open cards are answered right away. */
  setAutoAnswer(auto: AutoAnswer | null): void {
    this.auto = auto;
    if (!auto) return;
    for (const p of [...this.pending.values()]) {
      const { agentId, title, detail } = p.request;
      const answer = auto({ agentId, kind: p.request.kind ?? 'tool', title, ...(detail ? { detail } : {}) });
      if (answer !== null) this.settle(p.request.id, answer);
    }
  }

  request(agentId: string, title: string, detail?: string, kind: ApprovalKind = 'tool'): Promise<boolean> {
    const answer = this.auto?.({ agentId, kind, title, ...(detail !== undefined ? { detail } : {}) }) ?? null;
    if (answer !== null) return Promise.resolve(answer);
    const id = `a${this.nextId++}`;
    const request: ApprovalRequest = { id, agentId, title, kind, at: Date.now() };
    if (detail !== undefined) request.detail = detail;
    return new Promise((resolve) => {
      const timer = setTimeout(() => this.settle(id, false), this.timeoutMs);
      this.pending.set(id, { request, resolve, timer });
      this.onChange();
    });
  }

  answer(id: string, approved: boolean): void {
    this.settle(id, approved);
  }

  /** Deny everything an agent is waiting for, e.g. when it stops. */
  cancelFor(agentId: string): void {
    for (const p of [...this.pending.values()]) {
      if (p.request.agentId === agentId) this.settle(p.request.id, false);
    }
  }

  cancelAll(): void {
    for (const id of [...this.pending.keys()]) this.settle(id, false);
  }

  private settle(id: string, approved: boolean): void {
    const p = this.pending.get(id);
    if (!p) return;
    clearTimeout(p.timer);
    this.pending.delete(id);
    p.resolve(approved);
    this.onChange();
  }
}
