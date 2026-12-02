import { describe, expect, it } from 'vitest';
import type { ActivityItem } from '../../src/shared/api.ts';
import { bubbleFor } from '../../src/renderer/src/office/bubbles.ts';

const item = (kind: ActivityItem['kind'], text: string, detail?: string, id = 1): ActivityItem => ({
  id,
  at: 0,
  agentId: 'coder-1',
  kind,
  text,
  ...(detail === undefined ? {} : { detail }),
});

describe('bubbleFor', () => {
  it('names files, never their paths', () => {
    expect(bubbleFor(item('tool', 'Edit', 'C:\\work\\app\\src\\main.ts'))).toBe('✏️ Editing main.ts');
    expect(bubbleFor(item('tool', 'Read', '/home/me/app/README.md'))).toBe('👀 Reading README.md');
    expect(bubbleFor(item('tool', 'read_file', 'src/a.ts'))).toBe('👀 Reading a.ts');
    expect(bubbleFor(item('tool', 'Write', `src/${'x'.repeat(60)}.ts`))!.length).toBeLessThan(45);
  });

  it('says what a shell command is for instead of showing it', () => {
    const say = (cmd: string) => bubbleFor(item('tool', 'Bash', cmd))!;
    expect(say('pnpm test --filter core')).toMatch(/^🧪/);
    expect(say('npm run build')).toMatch(/^🏗️/);
    expect(say('git diff --stat HEAD~3 -- src')).toMatch(/^🔍/);
    expect(say('npm install left-pad')).toBe('📦 Getting packages');
    expect(say('python -c "import x; x.y()" | sort | uniq -c')).toMatch(/^⌨️/);
    for (const cmd of ['git diff --stat', 'python -c "import x"', 'rm -rf dist && mkdir dist']) {
      expect(say(cmd)).not.toContain(cmd);
    }
  });

  it('turns manager tools into friendly lines', () => {
    expect(bubbleFor(item('tool', 'mcp__floorlead__hire'))).toMatch(/^🤝/);
    expect(bubbleFor(item('tool', 'propose_run'))).toBe('🗺️ The plan is ready!');
    expect(bubbleFor(item('tool', 'Bash (approved by you)', 'npm install x'))).toBe('📦 Getting packages');
  });

  it('varies, but says the same thing for the same event', () => {
    const lines = new Set([1, 2, 3, 4, 5, 6].map((id) => bubbleFor(item('tool', 'wait', undefined, id))));
    expect(lines.size).toBeGreaterThan(1);
    expect(bubbleFor(item('tool', 'wait', undefined, 7))).toBe(bubbleFor(item('tool', 'wait', undefined, 7)));
  });

  it('reacts to hiring, reports and denials without repeating their text', () => {
    expect(bubbleFor(item('hired', 'Hired as coder on Claude Code'))).toMatch(/^👋/);
    expect(bubbleFor(item('report', 'Finished its task'))).toMatch(/^✅/);
    expect(bubbleFor(item('report', 'Stopped without finishing'))).toBe('❌ Could not finish');
    expect(bubbleFor(item('denied', 'Bash: git push is not allowed.'))).toMatch(/^⛔/);
    expect(bubbleFor(item('denied', 'Bash: git push is not allowed.'))).not.toMatch(/git push/);
  });

  it('stays quiet for bookkeeping events', () => {
    expect(bubbleFor(item('session', 'Session started'))).toBeNull();
    expect(bubbleFor(item('turn_end', 'Finished its turn'))).toBeNull();
  });
});
