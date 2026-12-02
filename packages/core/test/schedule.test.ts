import { describe, expect, it } from 'vitest';
import { dayKey, dueSchedules, scheduledKickoff, type ScheduledRun } from '../src/runs/schedule.ts';
import { parseSettings } from '../src/settings/settings.ts';

const nightly: ScheduledRun = {
  id: 's1',
  workspace: 'C:/work/shop',
  goal: 'Triage open issues',
  time: '02:00',
  days: [1, 2, 3, 4, 5],
  hours: 3,
  enabled: true,
};

// A Monday, local time.
const at = (h: number, m: number) => new Date(2026, 10, 30, h, m);

describe('dueSchedules', () => {
  it('fires from its time for half an hour, on its days, once a day', () => {
    expect(dueSchedules([nightly], at(1, 59), {})).toEqual([]);
    expect(dueSchedules([nightly], at(2, 0), {})).toEqual([nightly]);
    expect(dueSchedules([nightly], at(2, 29), {})).toEqual([nightly]);
    expect(dueSchedules([nightly], at(2, 30), {})).toEqual([]);
    expect(dueSchedules([nightly], at(2, 5), { s1: dayKey(at(2, 5)) })).toEqual([]);
    // Sunday is not one of its days; a disabled schedule never fires.
    expect(dueSchedules([nightly], new Date(2026, 10, 29, 2, 0), {})).toEqual([]);
    expect(dueSchedules([{ ...nightly, enabled: false }], at(2, 0), {})).toEqual([]);
  });

  it('tells the manager to plan and propose without asking', () => {
    const text = scheduledKickoff(nightly);
    expect(text).toMatch(/Triage open issues/);
    expect(text).toMatch(/propose_run/);
    expect(text).toMatch(/at most 3 h/);
  });
});

describe('schedules in the settings', () => {
  it('checks the time and the days', () => {
    expect(parseSettings({ schedules: [nightly] }).ok).toBe(true);
    expect(parseSettings({ schedules: [{ ...nightly, time: '25:00' }] }).ok).toBe(false);
    expect(parseSettings({ schedules: [{ ...nightly, days: [] }] }).ok).toBe(false);
    const plain = parseSettings({});
    expect(plain.ok && plain.settings.schedules).toEqual([]);
  });
});
