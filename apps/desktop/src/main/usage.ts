// The user's account usage per provider (claude, gemini, …), as the CLIs report it while they work
// (docs/DESIGN.md §6, §16). One account per provider serves every open office, so there is one
// monitor for the whole app. A provider at its limit stops only the agents that run on it.
import type { AccountLimits } from '@floorlead/adapters';
import type { AccountUsage } from '../shared/api.ts';

/** When a limit is hit and no reset time is known, try again after this long. */
const UNKNOWN_RESET_MS = 30 * 60 * 1000;

export interface Headroom {
  /** Stop starting work above these shares of the 5-hour and weekly windows (0..1). */
  fiveHour: number;
  weekly: number;
}

export class UsageMonitor {
  private readonly usage = new Map<string, AccountUsage>();
  private readonly listeners = new Set<() => void>();

  constructor(private readonly now: () => number = Date.now) {}

  /** Limits a CLI reported (Claude Code's `rate_limit_event`). */
  update(cli: string, l: AccountLimits): void {
    const next: AccountUsage = { status: l.status, at: this.now() };
    if (l.fiveHour) next.fiveHour = { utilization: l.fiveHour.utilization, resetsAt: l.fiveHour.resetsAt };
    if (l.weekly) next.weekly = { utilization: l.weekly.utilization, resetsAt: l.weekly.resetsAt };
    if (l.status === 'rejected') {
      next.limitedUntil = l.resetsAt ?? this.fullWindowReset(next) ?? this.now() + UNKNOWN_RESET_MS;
    }
    this.usage.set(cli, next);
    this.emit();
  }

  /** A CLI stopped because its provider's limit was reached, without saying until when. */
  limitReached(cli: string): void {
    const was = this.usage.get(cli);
    const u: AccountUsage = was ? { ...was } : { status: 'rejected', at: this.now() };
    u.status = 'rejected';
    u.limitedUntil = this.fullWindowReset(u) ?? u.fiveHour?.resetsAt ?? this.now() + UNKNOWN_RESET_MS;
    u.at = this.now();
    this.usage.set(cli, u);
    this.emit();
  }

  /** Every provider heard from so far, by CLI id. */
  snapshot(): Record<string, AccountUsage> {
    this.expire();
    return Object.fromEntries(this.usage);
  }

  /** While the provider is at its limit: when it resets. */
  limitedUntil(cli: string): number | null {
    this.expire();
    return this.usage.get(cli)?.limitedUntil ?? null;
  }

  /**
   * For unattended work: when one of the provider's windows is above its headroom threshold, when
   * that window resets (the later one if both are); otherwise null.
   */
  overHeadroom(cli: string, h: Headroom): number | null {
    const limited = this.limitedUntil(cli);
    if (limited) return limited;
    const u = this.usage.get(cli);
    if (!u) return null;
    const over = [
      u.fiveHour && u.fiveHour.utilization >= h.fiveHour ? u.fiveHour.resetsAt : null,
      u.weekly && u.weekly.utilization >= h.weekly ? u.weekly.resetsAt : null,
    ].filter((t): t is number => t !== null && t > this.now());
    return over.length ? Math.max(...over) : null;
  }

  onChange(fn: () => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  private fullWindowReset(u: AccountUsage): number | undefined {
    const full = [u.fiveHour, u.weekly].filter((w) => w && w.utilization >= 1).map((w) => w!.resetsAt);
    return full.length ? Math.max(...full) : undefined;
  }

  private expire(): void {
    for (const [cli, u] of this.usage) {
      if (u.limitedUntil !== undefined && u.limitedUntil <= this.now()) {
        const { limitedUntil: _, ...rest } = u;
        this.usage.set(cli, { ...rest, status: 'allowed' });
      }
    }
  }

  private emit(): void {
    for (const fn of [...this.listeners]) fn();
  }
}
