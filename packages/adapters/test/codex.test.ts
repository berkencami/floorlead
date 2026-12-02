import { describe, expect, it } from 'vitest';
import {
  codexAdapter,
  codexLaunchPlan,
  formatCodexVerdict,
  getAdapter,
  parseCodexHook,
  parseCodexStreamLine,
} from '../src/index.ts';

const line = (o: unknown) => JSON.stringify(o);

describe('Codex hooks', () => {
  it('reads tool requests, results, prompts and turn ends', () => {
    expect(
      parseCodexHook({ hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: 'ls' } }),
    ).toEqual({ type: 'tool_request', tool: 'Bash', toolClass: 'shell', input: { command: 'ls' } });
    expect(
      parseCodexHook({ hook_event_name: 'PreToolUse', tool_name: 'apply_patch', tool_input: {} }),
    ).toMatchObject({
      toolClass: 'write',
    });
    expect(
      parseCodexHook({ hook_event_name: 'PreToolUse', tool_name: 'mcp__floorlead__hire' }),
    ).toMatchObject({
      toolClass: 'mcp',
    });
    expect(parseCodexHook({ hook_event_name: 'PostToolUse', tool_name: 'Bash' })).toEqual({
      type: 'tool_done',
      tool: 'Bash',
      toolClass: 'shell',
    });
    expect(parseCodexHook({ hook_event_name: 'Stop', transcript_path: '/t.jsonl' })).toEqual({
      type: 'turn_end',
      transcriptPath: '/t.jsonl',
    });
    expect(parseCodexHook({ hook_event_name: 'UserPromptSubmit', prompt: 'hi' })).toEqual({
      type: 'prompt_submitted',
      prompt: 'hi',
    });
    expect(parseCodexHook({ nope: 1 })).toEqual({ type: 'unknown', name: 'invalid' });
  });

  it('denies with hookSpecificOutput, continues a turn with a Stop block, and allows silently', () => {
    const req = parseCodexHook({ hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: {} });
    const denied = formatCodexVerdict(req, { action: 'deny', reason: 'No git writes.' });
    expect(JSON.parse(denied.stdout!)).toEqual({
      hookSpecificOutput: {
        hookEventName: 'PreToolUse',
        permissionDecision: 'deny',
        permissionDecisionReason: 'No git writes.',
      },
    });
    expect(formatCodexVerdict(req, { action: 'allow' })).toEqual({ exitCode: 0 });
    const stop = formatCodexVerdict({ type: 'turn_end' }, { action: 'continue', reason: 'Keep going.' });
    expect(JSON.parse(stop.stdout!)).toEqual({ decision: 'block', reason: 'Keep going.' });
  });
});

describe('Codex launch plan', () => {
  const plan = codexLaunchPlan({
    configDir: '/agents/coder-1',
    hookCommand: '"/usr/bin/node" "/app/hook-shim.cjs"',
    systemPrompt: 'You are coder-1.\nBe brief.',
    env: { FLOORLEAD_TOKEN: 't' },
    model: 'gpt-6-astra',
    skills: [
      { name: 'work-lean', content: '---\nname: work-lean\ndescription: x\n---\n# Work lean\nRead less.' },
    ],
    mcpServer: { name: 'floorlead', command: '/usr/bin/node', args: ['/app/bridge.cjs'], env: { A: '1' } },
  });

  it('runs codex exec with JSON output, a workspace sandbox, no approvals and our hooks', () => {
    expect(plan.command).toBe('codex');
    expect(plan.args.slice(0, 2)).toEqual(['exec', '--json']);
    for (const flag of ['--ignore-user-config', '--skip-git-repo-check', '--dangerously-bypass-hook-trust'])
      expect(plan.args).toContain(flag);
    expect(plan.args.join(' ')).toContain('--sandbox workspace-write');
    expect(plan.args).toContain('approval_policy="never"');
    expect(plan.args).toContain('--model');
    expect(plan.files).toEqual([]);
    expect(plan.env).toEqual({ FLOORLEAD_TOKEN: 't' });
  });

  it('passes the instructions with the skills, one escaped line', () => {
    const instr = plan.args.find((a) => a.startsWith('developer_instructions='))!;
    expect(instr).not.toContain('\n');
    const text = JSON.parse(instr.slice('developer_instructions='.length)) as string;
    expect(text).toMatch(/^You are coder-1\.\nBe brief\./);
    expect(text).toMatch(/## Skill: work-lean\n\n# Work lean\nRead less\./);
    expect(text).not.toMatch(/description: x/);
  });

  it('hooks every event through the shim, and serves the MCP bridge', () => {
    const hooks = plan.args.filter((a) => a.startsWith('hooks.'));
    expect(hooks.map((h) => h.split('=')[0])).toEqual([
      'hooks.SessionStart',
      'hooks.UserPromptSubmit',
      'hooks.PreToolUse',
      'hooks.PostToolUse',
      'hooks.Stop',
    ]);
    expect(hooks[2]).toContain(JSON.stringify('"/usr/bin/node" "/app/hook-shim.cjs" --cli=codex'));
    const mcp = plan.args.find((a) => a.startsWith('mcp_servers.floorlead='))!;
    expect(mcp).toContain('"command" = "/usr/bin/node"');
    expect(mcp).toContain('"args" = ["/app/bridge.cjs"]');
    expect(mcp).toContain('"env" = { "A" = "1" }');
  });

  it('resumes a session after the exec options', () => {
    expect(codexAdapter.headless!.args({ sessionId: 's1', resume: false })).toEqual(['-']);
    expect(codexAdapter.headless!.args({ sessionId: 's1', resume: true })).toEqual(['resume', 's1', '-']);
    expect(getAdapter('codex')).toBe(codexAdapter);
  });
});

describe('Codex JSONL', () => {
  it('reads the session, messages, tool results and the usage', () => {
    expect(parseCodexStreamLine(line({ type: 'thread.started', thread_id: '0199a213' }))).toEqual({
      type: 'session',
      sessionId: '0199a213',
    });
    expect(
      parseCodexStreamLine(
        line({ type: 'item.completed', item: { id: 'i1', type: 'agent_message', text: 'Done.' } }),
      ),
    ).toEqual({ type: 'text', text: 'Done.' });
    expect(
      parseCodexStreamLine(
        line({ type: 'item.started', item: { id: 'i2', type: 'command_execution', status: 'in_progress' } }),
      ),
    ).toEqual({ type: 'tool' });
    expect(
      parseCodexStreamLine(
        line({
          type: 'item.completed',
          item: { id: 'i2', type: 'command_execution', exit_code: 1, status: 'failed' },
        }),
      ),
    ).toEqual({ type: 'toolResult', failed: true });
    expect(
      parseCodexStreamLine(
        line({
          type: 'item.completed',
          item: { id: 'i3', type: 'command_execution', exit_code: 0, status: 'completed' },
        }),
      ),
    ).toEqual({ type: 'toolResult', failed: false });
    expect(
      parseCodexStreamLine(
        line({
          type: 'turn.completed',
          usage: {
            input_tokens: 1000,
            cached_input_tokens: 400,
            output_tokens: 50,
            reasoning_output_tokens: 20,
          },
        }),
      ),
    ).toEqual({
      type: 'result',
      ok: true,
      text: '',
      tokens: { input: 600, output: 70, cacheRead: 400, cacheWrite: 0 },
    });
  });

  it('reports a failed turn, and a usage limit as such', () => {
    expect(parseCodexStreamLine(line({ type: 'turn.failed', error: { message: 'boom' } }))).toEqual({
      type: 'result',
      ok: false,
      text: 'boom',
    });
    expect(
      parseCodexStreamLine(line({ type: 'turn.failed', error: { message: "You've hit your usage limit." } })),
    ).toMatchObject({ ok: false, limitReached: true });
    expect(parseCodexStreamLine('not json')).toBeNull();
    expect(parseCodexStreamLine(line({ type: 'turn.started' }))).toBeNull();
  });
});
