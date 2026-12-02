// The circuit breaker: watches one worker's task for the ways an agent burns a night's tokens
// without getting anywhere (docs/DESIGN.md §16). Pure: the app feeds it tool calls and results
// and acts on its verdicts.
//
// - A loop: the same tool call with the same input, again and again. The first repeats are
//   refused with a nudge to try something else; if it keeps going, the task is stopped.
// - An error storm: tool calls failing one after another.
// - A runaway task: far more tool calls than any task should need.

export interface BreakerLimits {
  /** The same call this many times in a row is refused, with a nudge. */
  repeatWarn: number;
  /** The same call this many times in a row, or this many times among the recent calls, stops it. */
  repeatStop: number;
  /** Tool calls in a row that failed before the task is stopped. */
  failuresInRow: number;
  /** Tool calls in one task before it is stopped. */
  maxToolCalls: number;
}

export const DEFAULT_BREAKER_LIMITS: BreakerLimits = {
  repeatWarn: 3,
  repeatStop: 5,
  failuresInRow: 8,
  maxToolCalls: 250,
};

/** How many recent calls a repeat is counted among (it need not be in a row). */
const RECENT = 20;
/** Long inputs are compared by their start: a loop repeats the same call, not a similar one. */
const SIGNATURE_CHARS = 2000;

export type BreakerVerdict =
  | { action: 'ok' }
  /** Refuse this call; `reason` tells the agent why and what to do instead. */
  | { action: 'warn'; reason: string }
  /** Stop the task; `reason` says why, for the manager and the log. */
  | { action: 'stop'; reason: string };

const OK: BreakerVerdict = { action: 'ok' };

/** JSON with sorted keys, so the same input always gives the same text. */
function stable(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value) ?? 'undefined';
  if (Array.isArray(value)) return `[${value.map(stable).join(',')}]`;
  const entries = Object.entries(value as Record<string, unknown>).sort(([a], [b]) => (a < b ? -1 : 1));
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${stable(v)}`).join(',')}}`;
}

export class CircuitBreaker {
  private recent: string[] = [];
  private repeats = 0;
  private failures = 0;
  private calls = 0;
  private stopped: string | null = null;

  constructor(private readonly limits: BreakerLimits = DEFAULT_BREAKER_LIMITS) {}

  /** A new task: everything starts over. */
  reset(): void {
    this.recent = [];
    this.repeats = 0;
    this.failures = 0;
    this.calls = 0;
    this.stopped = null;
  }

  /** Why the current task was stopped, or null. */
  get trippedReason(): string | null {
    return this.stopped;
  }

  /** The agent wants to call a tool. */
  toolRequest(tool: string, input: unknown): BreakerVerdict {
    if (this.stopped) return { action: 'stop', reason: this.stopped };
    this.calls++;
    const sig = `${tool} ${stable(input)}`.slice(0, SIGNATURE_CHARS);
    this.repeats = this.recent.at(-1) === sig ? this.repeats + 1 : 1;
    this.recent.push(sig);
    if (this.recent.length > RECENT) this.recent.shift();
    const seen = this.recent.filter((s) => s === sig).length;

    const { repeatWarn, repeatStop, maxToolCalls } = this.limits;
    if (this.repeats >= repeatStop || seen >= repeatStop + 2) {
      return this.trip(
        `It called ${tool} with the same input ${seen} times among its last ${this.recent.length} calls: it is going round in circles.`,
      );
    }
    if (this.calls > maxToolCalls) {
      return this.trip(`It made more than ${maxToolCalls} tool calls in one task without finishing.`);
    }
    if (this.repeats >= repeatWarn) {
      return {
        action: 'warn',
        reason:
          `Floorlead refused this: it is the same ${tool} call, with the same input, ${this.repeats} times in a row. ` +
          'Repeating it will not change the result. Try a different approach, or stop and report what is blocking you.',
      };
    }
    return OK;
  }

  /** A tool call came back; `failed` when it reported an error. */
  toolResult(failed: boolean): BreakerVerdict {
    if (this.stopped) return { action: 'stop', reason: this.stopped };
    this.failures = failed ? this.failures + 1 : 0;
    if (this.failures >= this.limits.failuresInRow) {
      return this.trip(`${this.failures} tool calls in a row failed.`);
    }
    return OK;
  }

  private trip(reason: string): BreakerVerdict {
    this.stopped = reason;
    return { action: 'stop', reason };
  }
}
