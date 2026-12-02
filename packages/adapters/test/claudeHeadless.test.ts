import { describe, expect, it } from 'vitest';
import { claudeAdapter, claudeLaunchPlan, formatClaudeVerdict, parseClaudeStreamLine } from '../src/index.ts';

const base = {
  configDir: '/data/agents/coder-1',
  hookCommand: '"/data/bin/floorlead-node" "/data/bin/hook-shim.cjs"',
  systemPrompt: 'You are coder-1.',
  env: { FLOORLEAD_AGENT_ID: 'coder-1' },
};

describe('Claude launch options', () => {
  it('adds only the given MCP server and a long tool timeout', () => {
    const plan = claudeLaunchPlan({
      ...base,
      mcpServer: {
        name: 'floorlead',
        command: '/app/electron',
        args: ['/data/bin/mcp-bridge.cjs'],
        env: { A: '1' },
      },
    });
    const i = plan.args.indexOf('--mcp-config');
    expect(plan.args).toContain('--strict-mcp-config');
    expect(plan.args[i + 1]).toMatch(/mcp\.json$/);
    const config = JSON.parse(plan.files.find((f) => f.path.endsWith('mcp.json'))?.content ?? '');
    expect(config).toEqual({
      mcpServers: {
        floorlead: {
          type: 'stdio',
          command: '/app/electron',
          args: ['/data/bin/mcp-bridge.cjs'],
          env: { A: '1' },
        },
      },
    });
    expect(Number(plan.env['MCP_TOOL_TIMEOUT'])).toBeGreaterThanOrEqual(600_000);
  });

  it('passes a model only when it is not the default', () => {
    expect(claudeLaunchPlan({ ...base, model: 'default' }).args).not.toContain('--model');
    expect(claudeLaunchPlan({ ...base, model: 'opus' }).args.slice(-2)).toEqual(['--model', 'opus']);
    expect(claudeLaunchPlan(base).files.some((f) => f.path.endsWith('mcp.json'))).toBe(false);
  });

  it('gives hooks enough time for an approval', () => {
    const settings = JSON.parse(claudeLaunchPlan(base).files[0]?.content ?? '');
    expect(settings.hooks.PreToolUse[0].hooks[0].timeout).toBeGreaterThanOrEqual(600);
  });
});

describe('Claude allow verdicts', () => {
  it('allows explicitly, so a headless worker is not stopped by permission prompts', () => {
    const req = { type: 'tool_request' as const, tool: 'Edit', toolClass: 'write' as const, input: {} };
    const out = JSON.parse(formatClaudeVerdict(req, { action: 'allow' }).stdout ?? '');
    expect(out).toEqual({ hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'allow' } });
  });
});

const line = (o: unknown) => JSON.stringify(o);

describe('Claude headless mode', () => {
  const h = claudeAdapter.headless;

  it('creates a session first and resumes it later', () => {
    expect(h?.args({ sessionId: 'u1', resume: false })).toEqual([
      '-p',
      '--output-format',
      'stream-json',
      '--verbose',
      '--session-id',
      'u1',
    ]);
    expect(h?.args({ sessionId: 'u1', resume: true }).slice(-2)).toEqual(['--resume', 'u1']);
    expect(h?.args({ sessionId: 'u1', resume: false, maxTurns: 80 }).slice(-2)).toEqual([
      '--max-turns',
      '80',
    ]);
  });

  it("points the worker's own subagents at a smaller model", () => {
    const base = { configDir: '/c', hookCommand: 'h', systemPrompt: 'p', env: {} };
    expect(claudeLaunchPlan({ ...base, subagentModel: 'haiku' }).env).toEqual({
      CLAUDE_CODE_SUBAGENT_MODEL: 'haiku',
    });
    expect(claudeLaunchPlan({ ...base, subagentModel: 'inherit' }).env).toEqual({});
  });

  // Lines as `claude -p --output-format stream-json --verbose` prints them (trimmed).
  it('parses stream-json lines', () => {
    expect(
      parseClaudeStreamLine(line({ type: 'system', subtype: 'init', session_id: 's', tools: [] })),
    ).toEqual({
      type: 'session',
      sessionId: 's',
    });
    expect(
      parseClaudeStreamLine(
        line({
          type: 'assistant',
          message: {
            content: [
              { type: 'text', text: 'Looking.' },
              { type: 'tool_use', name: 'Read' },
            ],
          },
        }),
      ),
    ).toEqual({ type: 'text', text: 'Looking.' });
    expect(
      parseClaudeStreamLine(line({ type: 'assistant', message: { content: [{ type: 'tool_use' }] } })),
    ).toBeNull();
    // Tool results come back in user messages; any error marks the line failed.
    expect(
      parseClaudeStreamLine(
        line({
          type: 'user',
          message: { content: [{ type: 'tool_result', content: 'ok', is_error: false }] },
        }),
      ),
    ).toEqual({ type: 'toolResult', failed: false });
    expect(
      parseClaudeStreamLine(
        line({
          type: 'user',
          message: {
            content: [
              { type: 'tool_result', content: 'ok' },
              { type: 'tool_result', content: 'Exit code 1', is_error: true },
            ],
          },
        }),
      ),
    ).toEqual({ type: 'toolResult', failed: true });
    expect(
      parseClaudeStreamLine(line({ type: 'user', message: { content: [{ type: 'text', text: 'hi' }] } })),
    ).toBeNull();
    expect(
      parseClaudeStreamLine(
        line({ type: 'result', subtype: 'success', is_error: false, result: 'Done.', total_cost_usd: 0.08 }),
      ),
    ).toEqual({ type: 'result', ok: true, text: 'Done.', costUsd: 0.08 });
    expect(
      parseClaudeStreamLine(line({ type: 'result', subtype: 'error_max_turns', is_error: true })),
    ).toEqual({
      type: 'result',
      ok: false,
      text: 'The run ended with error_max_turns.',
    });
    expect(parseClaudeStreamLine(line({ type: 'rate_limit_event' }))).toBeNull();
    expect(parseClaudeStreamLine('not json')).toBeNull();
  });

  // Recorded from Claude Code 2.1.332 (`claude -p --output-format stream-json --verbose`).
  it('reads the account limits from rate_limit_event', () => {
    const recorded =
      '{"type":"rate_limit_event","rate_limit_info":{"status":"allowed","resetsAt":1796062200,"rateLimitType":"five_hour","overageStatus":"rejected","isUsingOverage":false,"unifiedWindows":{"five_hour":{"utilization":0.04,"resetsAt":1796062200,"status":"allowed"},"seven_day":{"utilization":0.2,"resetsAt":1796184000,"status":"allowed"}}},"uuid":"u","session_id":"s"}';
    expect(parseClaudeStreamLine(recorded)).toEqual({
      type: 'limits',
      limits: {
        status: 'allowed',
        resetsAt: 1796062200000,
        fiveHour: { utilization: 0.04, resetsAt: 1796062200000, status: 'allowed' },
        weekly: { utilization: 0.2, resetsAt: 1796184000000, status: 'allowed' },
      },
    });
  });

  it('reads token use from the result, and notices a reached limit', () => {
    const usage = {
      input_tokens: 2,
      cache_creation_input_tokens: 13518,
      cache_read_input_tokens: 17416,
      output_tokens: 4,
    };
    expect(
      parseClaudeStreamLine(
        line({ type: 'result', subtype: 'success', is_error: false, result: 'ok', usage }),
      ),
    ).toEqual({
      type: 'result',
      ok: true,
      text: 'ok',
      tokens: { input: 2, output: 4, cacheRead: 17416, cacheWrite: 13518 },
    });
    expect(
      parseClaudeStreamLine(
        line({
          type: 'result',
          subtype: 'success',
          is_error: true,
          result: "You've hit your session limit · resets 6pm",
        }),
      ),
    ).toMatchObject({ ok: false, limitReached: true });
  });

  it('keeps a stopping agent working when the app says continue', () => {
    expect(formatClaudeVerdict({ type: 'turn_end' }, { action: 'continue', reason: 'Next: T3.' })).toEqual({
      exitCode: 0,
      stdout: JSON.stringify({ decision: 'block', reason: 'Next: T3.' }),
    });
    expect(formatClaudeVerdict({ type: 'turn_end' }, { action: 'none' })).toEqual({ exitCode: 0 });
  });
});
