import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  formatGeminiVerdict,
  geminiAdapter,
  geminiHookCommand,
  geminiLaunchPlan,
  getAdapter,
  parseGeminiHook,
  parseGeminiStreamLine,
} from '../src/index.ts';

// Shapes as Gemini CLI 0.62 sends them to command hooks (trimmed to what Floorlead reads).
const hook = (o: Record<string, unknown>) => ({ session_id: 's1', cwd: '/ws', timestamp: 't', ...o });

describe('Gemini hooks', () => {
  it('is registered as an adapter with headless support', () => {
    expect(getAdapter('gemini')).toBe(geminiAdapter);
    expect(geminiAdapter.headless).toBeDefined();
  });

  it('turns hook payloads into common events', () => {
    expect(
      parseGeminiHook(
        hook({
          hook_event_name: 'BeforeTool',
          tool_name: 'run_shell_command',
          tool_input: { command: 'ls' },
        }),
      ),
    ).toEqual({
      type: 'tool_request',
      tool: 'run_shell_command',
      toolClass: 'shell',
      input: { command: 'ls' },
    });
    expect(
      parseGeminiHook(hook({ hook_event_name: 'BeforeTool', tool_name: 'replace', tool_input: {} })),
    ).toMatchObject({
      toolClass: 'write',
    });
    expect(parseGeminiHook(hook({ hook_event_name: 'BeforeTool', tool_name: 'read_file' }))).toMatchObject({
      toolClass: 'read',
    });
    expect(
      parseGeminiHook(hook({ hook_event_name: 'AfterAgent', prompt: 'p', prompt_response: 'r' })),
    ).toEqual({
      type: 'turn_end',
    });
    expect(parseGeminiHook(hook({ hook_event_name: 'BeforeAgent', prompt: 'do it' }))).toEqual({
      type: 'prompt_submitted',
      prompt: 'do it',
    });
    expect(parseGeminiHook(hook({ hook_event_name: 'SessionStart' }))).toEqual({
      type: 'session_start',
      sessionId: 's1',
    });
    expect(parseGeminiHook({ nope: 1 })).toEqual({ type: 'unknown', name: 'invalid' });
  });

  it('answers in the JSON Gemini reads: deny, allow, and block to keep going', () => {
    const req = parseGeminiHook(
      hook({ hook_event_name: 'BeforeTool', tool_name: 'write_file', tool_input: {} }),
    );
    expect(formatGeminiVerdict(req, { action: 'deny', reason: 'No.' })).toEqual({
      exitCode: 0,
      stdout: JSON.stringify({ decision: 'deny', reason: 'No.' }),
    });
    expect(formatGeminiVerdict(req, { action: 'allow' })).toEqual({
      exitCode: 0,
      stdout: JSON.stringify({ decision: 'allow' }),
    });
    expect(formatGeminiVerdict(req, { action: 'none' })).toEqual({ exitCode: 0 });
    expect(formatGeminiVerdict({ type: 'turn_end' }, { action: 'continue', reason: 'Next: T2.' })).toEqual({
      exitCode: 0,
      stdout: JSON.stringify({ decision: 'block', reason: 'Next: T2.' }),
    });
  });

  it('writes hook commands PowerShell can run on Windows', () => {
    const cmd = '"C:\\fl\\node.exe" "C:\\fl\\hook-shim.cjs"';
    expect(geminiHookCommand(cmd, 'windows')).toBe(`& ${cmd} --cli=gemini`);
    expect(geminiHookCommand('/fl/hook', 'macos')).toBe('/fl/hook --cli=gemini');
  });
});

describe('Gemini launch plan', () => {
  const plan = geminiLaunchPlan({
    configDir: join('/data', 'agents', 'o1', 'reviewer-1'),
    hookCommand: '/fl/hook',
    systemPrompt: 'You are reviewer-1.',
    env: { FLOORLEAD_AGENT_ID: 'o1/reviewer-1' },
    model: 'gemini-3.8-flash',
    os: 'macos',
    baseSettings: { security: { auth: { selectedType: 'gemini-api-key' } } },
    skills: [{ name: 'review-changes', content: '---\nname: review-changes\ndescription: d\n---\n' }],
  });
  const home = join('/data', 'agents', 'o1', 'reviewer-1', 'gemini-home');
  const file = (rel: string) => plan.files.find((f) => f.path === join(home, '.gemini', rel))?.content;

  it("keeps everything in the agent's own GEMINI_CLI_HOME", () => {
    expect(plan.command).toBe('gemini');
    expect(plan.env).toEqual({ FLOORLEAD_AGENT_ID: 'o1/reviewer-1', GEMINI_CLI_HOME: home });
    expect(plan.args).toEqual(['--model', 'gemini-3.8-flash']);
    expect(plan.cleanDirs).toEqual([join(home, '.gemini', 'skills')]);
  });

  it('writes settings with the hooks and the user’s auth type, the prompt and the skills', () => {
    const settings = JSON.parse(file('settings.json') ?? '');
    expect(settings.security.auth.selectedType).toBe('gemini-api-key');
    expect(settings.hooksConfig).toEqual({ enabled: true });
    expect(settings.mcpServers).toEqual({});
    expect(Object.keys(settings.hooks)).toEqual([
      'BeforeTool',
      'AfterTool',
      'BeforeAgent',
      'AfterAgent',
      'SessionStart',
      'Notification',
    ]);
    expect(settings.hooks.BeforeTool[0]).toEqual({
      matcher: '.*',
      hooks: [
        {
          type: 'command',
          command: '/fl/hook --cli=gemini',
          timeout: 600_000,
          // Gemini may strip secret-looking variables; the channel rides on the hook's own env.
          env: { FLOORLEAD_AGENT_ID: 'o1/reviewer-1' },
        },
      ],
    });
    expect(file('GEMINI.md')).toBe('You are reviewer-1.');
    expect(file(join('skills', 'review-changes', 'SKILL.md'))).toContain('name: review-changes');
  });
});

describe('Gemini headless mode', () => {
  const h = geminiAdapter.headless!;
  const line = (o: unknown) => JSON.stringify(o);

  it('runs headless, auto-approving (the hook decides) and with a session it can resume', () => {
    expect(h.args({ sessionId: 'u1', resume: false })).toEqual([
      '-p',
      'Do the task given above.',
      '--output-format',
      'stream-json',
      '--approval-mode',
      'yolo',
      '--skip-trust',
      '--session-id',
      'u1',
    ]);
    expect(h.args({ sessionId: 'u1', resume: true }).slice(-2)).toEqual(['--resume', 'u1']);
  });

  it('parses stream-json lines', () => {
    // Recorded from Gemini CLI 0.62.
    expect(
      parseGeminiStreamLine(
        '{"type":"init","timestamp":"2026-11-30T15:11:44.904Z","session_id":"f004a91f-d459-4f94-9bf5-889dcdf5b23d","model":"gemini-3.8-flash"}',
      ),
    ).toEqual({ type: 'session', sessionId: 'f004a91f-d459-4f94-9bf5-889dcdf5b23d' });
    expect(parseGeminiStreamLine(line({ type: 'message', role: 'user', content: 'task' }))).toBeNull();
    expect(
      parseGeminiStreamLine(line({ type: 'message', role: 'assistant', content: 'Done', delta: true })),
    ).toEqual({
      type: 'text',
      text: 'Done',
      delta: true,
    });
    expect(parseGeminiStreamLine(line({ type: 'tool_result', tool_id: 't1', status: 'success' }))).toEqual({
      type: 'toolResult',
      failed: false,
    });
    expect(parseGeminiStreamLine(line({ type: 'tool_result', tool_id: 't1', status: 'error' }))).toEqual({
      type: 'toolResult',
      failed: true,
    });
    expect(parseGeminiStreamLine(line({ type: 'tool_use', tool_name: 'read_file' }))).toEqual({
      type: 'tool',
    });
    expect(
      parseGeminiStreamLine(
        line({
          type: 'result',
          status: 'success',
          stats: {
            total_tokens: 130,
            input_tokens: 100,
            output_tokens: 30,
            cached: 40,
            input: 60,
            tool_calls: 2,
          },
        }),
      ),
    ).toEqual({
      type: 'result',
      ok: true,
      text: '',
      tokens: { input: 60, output: 30, cacheRead: 40, cacheWrite: 0 },
    });
    expect(
      parseGeminiStreamLine(
        line({
          type: 'result',
          status: 'error',
          error: { type: 'unknown', message: 'Quota exceeded for requests' },
        }),
      ),
    ).toMatchObject({ ok: false, text: 'Quota exceeded for requests', limitReached: true });
    expect(parseGeminiStreamLine('not json')).toBeNull();
  });
});
