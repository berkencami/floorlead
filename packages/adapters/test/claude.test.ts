import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { claudeLaunchPlan, formatClaudeVerdict, getAdapter, parseClaudeHook } from '../src/index.ts';

// Payloads as Claude Code sends them (trimmed to the fields Floorlead reads).
const fixtures = {
  preBash: {
    session_id: 's1',
    transcript_path: '/t.jsonl',
    cwd: '/repo',
    hook_event_name: 'PreToolUse',
    tool_name: 'Bash',
    tool_input: { command: 'git push', description: 'Push' },
  },
  preEdit: { hook_event_name: 'PreToolUse', tool_name: 'Edit', tool_input: { file_path: '/repo/a.ts' } },
  postRead: { hook_event_name: 'PostToolUse', tool_name: 'Read', tool_input: {}, tool_response: {} },
  prompt: { hook_event_name: 'UserPromptSubmit', prompt: 'hello' },
  stop: { hook_event_name: 'Stop', stop_hook_active: false },
  start: { hook_event_name: 'SessionStart', session_id: 's1', source: 'startup' },
  note: { hook_event_name: 'Notification', message: 'Claude needs your permission to use Bash' },
};

describe('Claude hook events', () => {
  it('parses each event', () => {
    expect(parseClaudeHook(fixtures.preBash)).toEqual({
      type: 'tool_request',
      tool: 'Bash',
      toolClass: 'shell',
      input: { command: 'git push', description: 'Push' },
    });
    expect(parseClaudeHook(fixtures.preEdit)).toMatchObject({ type: 'tool_request', toolClass: 'write' });
    expect(parseClaudeHook(fixtures.postRead)).toEqual({
      type: 'tool_done',
      tool: 'Read',
      toolClass: 'read',
    });
    expect(parseClaudeHook(fixtures.prompt)).toEqual({ type: 'prompt_submitted', prompt: 'hello' });
    expect(parseClaudeHook(fixtures.stop)).toEqual({ type: 'turn_end' });
    expect(parseClaudeHook(fixtures.start)).toEqual({ type: 'session_start', sessionId: 's1' });
    expect(parseClaudeHook(fixtures.note)).toEqual({
      type: 'notification',
      message: 'Claude needs your permission to use Bash',
    });
  });

  it('classifies tools', () => {
    const a = getAdapter('claude');
    expect(a?.classifyTool('PowerShell')).toBe('shell');
    expect(a?.classifyTool('MultiEdit')).toBe('write');
    expect(a?.classifyTool('mcp__floorlead__hire')).toBe('mcp');
    expect(a?.classifyTool('Task')).toBe('other');
  });

  it('marks invalid and unknown payloads', () => {
    expect(parseClaudeHook(null)).toEqual({ type: 'unknown', name: 'invalid' });
    expect(parseClaudeHook({ hook_event_name: 'PreCompact' })).toEqual({
      type: 'unknown',
      name: 'PreCompact',
    });
  });
});

describe('Claude verdicts', () => {
  const req = parseClaudeHook(fixtures.preBash);

  it('denies through the PreToolUse JSON output', () => {
    const res = formatClaudeVerdict(req, { action: 'deny', reason: 'No git writes.' });
    expect(res.exitCode).toBe(0);
    expect(JSON.parse(res.stdout ?? '')).toEqual({
      hookSpecificOutput: {
        hookEventName: 'PreToolUse',
        permissionDecision: 'deny',
        permissionDecisionReason: 'No git writes.',
      },
    });
  });

  it('stays silent otherwise, so Claude keeps its own permission flow', () => {
    expect(formatClaudeVerdict(req, { action: 'none' })).toEqual({ exitCode: 0 });
    expect(formatClaudeVerdict({ type: 'turn_end' }, { action: 'deny', reason: 'x' })).toEqual({
      exitCode: 0,
    });
  });
});

describe('Claude launch plan', () => {
  it('writes hook settings and the prompt into the agent folder', () => {
    const plan = claudeLaunchPlan({
      configDir: '/data/agents/manager',
      hookCommand: '"/data/bin/floorlead-node" "/data/bin/hook-shim.cjs"',
      systemPrompt: 'You are the Office Manager.',
      env: { FLOORLEAD_AGENT_ID: 'manager' },
    });
    expect(plan.command).toBe('claude');
    expect(plan.args[0]).toBe('--settings');
    expect(plan.args).toContain('--append-system-prompt-file');
    expect(plan.args).toContain('--strict-mcp-config');
    expect(plan.env).toEqual({ FLOORLEAD_AGENT_ID: 'manager' });

    const settings = JSON.parse(
      plan.files.find((f) => f.path.endsWith('claude-settings.json'))?.content ?? '',
    );
    expect(Object.keys(settings.hooks)).toEqual([
      'PreToolUse',
      'PostToolUse',
      'UserPromptSubmit',
      'Stop',
      'SessionStart',
      'Notification',
    ]);
    expect(settings.hooks.PreToolUse).toEqual([
      {
        matcher: '*',
        hooks: [
          {
            type: 'command',
            command: '"/data/bin/floorlead-node" "/data/bin/hook-shim.cjs" --cli=claude',
            timeout: 600,
          },
        ],
      },
    ]);
    expect(settings.hooks.Stop[0].matcher).toBeUndefined();
    expect(plan.files.find((f) => f.path.endsWith('system-prompt.md'))?.content).toBe(
      'You are the Office Manager.',
    );
    expect(plan.args).not.toContain('--plugin-dir');
  });

  it('installs skills as a session-only plugin in the agent folder', () => {
    const plan = claudeLaunchPlan({
      configDir: join('/data', 'agents', 'o1', 'coder-1'),
      hookCommand: 'hook',
      systemPrompt: 'p',
      env: {},
      skills: [{ name: 'finish-task', content: '---\nname: finish-task\ndescription: d\n---\n' }],
    });
    const pluginDir = join('/data', 'agents', 'o1', 'coder-1', 'plugin');
    expect(plan.args.slice(plan.args.indexOf('--plugin-dir'))).toEqual(['--plugin-dir', pluginDir]);
    const file = (rel: string) => plan.files.find((f) => f.path === join(pluginDir, rel));
    expect(JSON.parse(file(join('.claude-plugin', 'plugin.json'))?.content ?? '')).toMatchObject({
      name: 'floorlead',
    });
    expect(file(join('skills', 'finish-task', 'SKILL.md'))?.content).toContain('name: finish-task');
    // Skills removed since the last launch must not linger.
    expect(plan.cleanDirs).toEqual([pluginDir]);
  });
});
