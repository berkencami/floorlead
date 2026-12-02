import { describe, expect, it } from 'vitest';
import { UsageMonitor } from '../src/main/usage.ts';

const H = 3_600_000;

function monitor(start = 1_000 * H) {
  let now = start;
  const m = new UsageMonitor(() => now);
  return { m, at: (t: number) => (now = t), now: () => now };
}

describe('UsageMonitor', () => {
  it('keeps the latest windows and is not limited while allowed', () => {
    const { m, now } = monitor();
    m.update('claude', {
      status: 'allowed',
      fiveHour: { utilization: 0.4, resetsAt: now() + 2 * H, status: 'allowed' },
      weekly: { utilization: 0.2, resetsAt: now() + 50 * H, status: 'allowed' },
    });
    expect(m.snapshot()['claude']).toMatchObject({ status: 'allowed', fiveHour: { utilization: 0.4 } });
    expect(m.limitedUntil('claude')).toBeNull();
    expect(m.overHeadroom('claude', { fiveHour: 0.85, weekly: 0.8 })).toBeNull();
  });

  it('is limited until the reported reset when the CLI says rejected, then clears itself', () => {
    const { m, at, now } = monitor();
    const reset = now() + H;
    m.update('claude', { status: 'rejected', resetsAt: reset });
    expect(m.limitedUntil('claude')).toBe(reset);
    expect(m.overHeadroom('claude', { fiveHour: 0.85, weekly: 0.8 })).toBe(reset);
    at(reset + 1);
    expect(m.limitedUntil('claude')).toBeNull();
    expect(m.snapshot()['claude']?.status).toBe('allowed');
  });

  it('pauses unattended work above the headroom until that window resets', () => {
    const { m, now } = monitor();
    m.update('claude', {
      status: 'allowed_warning',
      fiveHour: { utilization: 0.9, resetsAt: now() + H, status: 'allowed_warning' },
      weekly: { utilization: 0.5, resetsAt: now() + 40 * H, status: 'allowed' },
    });
    expect(m.limitedUntil('claude')).toBeNull();
    expect(m.overHeadroom('claude', { fiveHour: 0.85, weekly: 0.8 })).toBe(now() + H);
    expect(m.overHeadroom('claude', { fiveHour: 0.95, weekly: 0.8 })).toBeNull();
  });

  it('falls back to the 5-hour reset when a CLI only says the limit was hit', () => {
    const { m, now } = monitor();
    m.update('claude', {
      status: 'allowed',
      fiveHour: { utilization: 0.99, resetsAt: now() + 2 * H, status: 'allowed' },
    });
    m.limitReached('claude');
    expect(m.limitedUntil('claude')).toBe(now() + 2 * H);
    const fresh = monitor();
    fresh.m.limitReached('claude');
    expect(fresh.m.limitedUntil('claude')).toBe(fresh.now() + 30 * 60_000);
  });

  it('keeps providers apart: one at its limit does not stop the others', () => {
    const { m, now } = monitor();
    m.update('claude', {
      status: 'allowed',
      fiveHour: { utilization: 0.3, resetsAt: now() + 2 * H, status: 'allowed' },
    });
    m.limitReached('gemini');
    expect(m.limitedUntil('gemini')).toBe(now() + 30 * 60_000);
    expect(m.limitedUntil('claude')).toBeNull();
    expect(m.overHeadroom('claude', { fiveHour: 0.85, weekly: 0.8 })).toBeNull();
    expect(Object.keys(m.snapshot()).sort()).toEqual(['claude', 'gemini']);
  });
});
