import { describe, expect, it } from 'vitest';
import { defaultSettings, parseSettings } from '../src/index.ts';

describe('settings', () => {
  it('defaults: Claude manager, conservative git policy', () => {
    const s = defaultSettings();
    expect(s.manager.cli).toBe('claude');
    expect(s.roles.reviewer?.cli).toBe('gemini');
    expect(s.git).toEqual({
      commit: 'ask',
      push: 'never',
      protectedBranches: ['main', 'master'],
      openPr: 'never',
      commitGranularity: 'task',
    });
  });

  it('fills missing fields and keeps given ones', () => {
    const r = parseSettings({ git: { push: 'ask' }, roles: { coder: { cli: 'codex' } } });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.settings.git.push).toBe('ask');
    expect(r.settings.git.commit).toBe('ask');
    // The mapper is the app's own role: settings saved before it existed get it too.
    expect(r.settings.roles).toEqual({
      coder: { cli: 'codex', model: 'default' },
      mapper: { cli: 'claude', model: 'sonnet' },
    });
  });

  it('reports invalid values', () => {
    const r = parseSettings({ git: { push: 'force' } });
    expect(r.ok).toBe(false);
  });

  it('treats null as empty', () => {
    expect(parseSettings(null).ok).toBe(true);
  });
});
