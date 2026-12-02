import { claudeAdapter } from '@floorlead/adapters';
import { describe, expect, it } from 'vitest';
import { HookRouter, type AskUser, type RoutedEvent, type ToolHost } from '../src/main/hookRouter.ts';

const TOKEN = 'a'.repeat(64);

function setup(o: { ask?: AskUser; tools?: ToolHost } = {}) {
  const events: RoutedEvent[] = [];
  const router = new HookRouter(TOKEN, (e) => events.push(e), o);
  router.register('manager', { actor: { kind: 'manager' }, adapter: claudeAdapter, autoAllow: false });
  router.register('coder-1', {
    actor: { kind: 'worker', isInsideWorkspace: (p) => p.startsWith('/ws/') },
    adapter: claudeAdapter,
    autoAllow: true,
  });
  return { router, events };
}

const request = (payload: unknown, over: Record<string, unknown> = {}) => ({
  v: 1,
  token: TOKEN,
  agentId: 'manager',
  cli: 'claude',
  payload,
  ...over,
});

const preBash = (command: string) => ({
  hook_event_name: 'PreToolUse',
  tool_name: 'Bash',
  tool_input: { command },
});

const decisionOf = (reply: unknown) => {
  const out = (reply as { stdout?: string }).stdout;
  return out ? JSON.parse(out).hookSpecificOutput.permissionDecision : 'none';
};

describe('HookRouter: hooks', () => {
  it('denies a git write from the manager in Claude format and reports it', async () => {
    const { router, events } = setup();
    const reply = await router.handle(request(preBash('git commit -m x')));
    expect(reply).toMatchObject({ exitCode: 0 });
    expect(decisionOf(reply)).toBe('deny');
    expect(events[0]?.decision).toMatchObject({ action: 'deny' });
  });

  it("leaves the manager's allowed calls to the CLI, but allows its Floorlead tools", async () => {
    const { router, events } = setup();
    expect(await router.handle(request(preBash('git status')))).toEqual({ exitCode: 0 });
    expect(await router.handle(request({ hook_event_name: 'Stop' }))).toEqual({ exitCode: 0 });
    const mcp = { hook_event_name: 'PreToolUse', tool_name: 'mcp__floorlead__hire', tool_input: {} };
    expect(decisionOf(await router.handle(request(mcp)))).toBe('allow');
    expect(events.map((e) => e.event.type)).toEqual(['tool_request', 'turn_end', 'tool_request']);
  });

  it('keeps an agent working when its turn ends during a run, and auto-allows its calls then', async () => {
    const events: RoutedEvent[] = [];
    let running = true;
    const router = new HookRouter(TOKEN, (e) => events.push(e), {
      continueTurn: (id) => (running && id === 'manager' ? 'Next: T2.' : null),
    });
    router.register('manager', {
      actor: { kind: 'manager' },
      adapter: claudeAdapter,
      autoAllow: () => running,
    });
    expect(await router.handle(request({ hook_event_name: 'Stop' }))).toEqual({
      exitCode: 0,
      stdout: JSON.stringify({ decision: 'block', reason: 'Next: T2.' }),
    });
    expect(events[0]).toMatchObject({ event: { type: 'turn_end' }, continued: true });
    expect(decisionOf(await router.handle(request(preBash('ls'))))).toBe('allow');

    running = false;
    expect(await router.handle(request({ hook_event_name: 'Stop' }))).toEqual({ exitCode: 0 });
    expect(events.at(-1)?.continued).toBeUndefined();
    expect(await router.handle(request(preBash('ls')))).toEqual({ exitCode: 0 });
  });

  it("allows a worker's work explicitly, so headless runs are not stuck on prompts", async () => {
    const { router } = setup();
    const worker = { agentId: 'coder-1' };
    const edit = { hook_event_name: 'PreToolUse', tool_name: 'Edit', tool_input: { file_path: '/ws/a.ts' } };
    expect(decisionOf(await router.handle(request(edit, worker)))).toBe('allow');
    expect(decisionOf(await router.handle(request(preBash('npm test'), worker)))).toBe('allow');
    expect(decisionOf(await router.handle(request(preBash('git push'), worker)))).toBe('deny');
  });

  it('asks the user when the policy says so and follows the answer', async () => {
    const asked: string[] = [];
    let answer = true;
    const { router, events } = setup({
      ask: (agentId, _event, reason) => {
        asked.push(`${agentId}: ${reason}`);
        return Promise.resolve(answer);
      },
    });
    const install = request(preBash('npm install left-pad'), { agentId: 'coder-1' });
    expect(decisionOf(await router.handle(install))).toBe('allow');
    answer = false;
    const reply = await router.handle(install);
    expect(decisionOf(reply)).toBe('deny');
    expect(
      JSON.parse((reply as { stdout: string }).stdout).hookSpecificOutput.permissionDecisionReason,
    ).toMatch(/did not approve/);
    expect(asked).toEqual([
      'coder-1: This command npm install changes installed packages.',
      'coder-1: This command npm install changes installed packages.',
    ]);
    expect(events.map((e) => [e.decision?.action, e.asked])).toEqual([
      ['allow', true],
      ['deny', true],
    ]);
  });

  it('refuses bad tokens, unknown agents, wrong CLIs and malformed requests', async () => {
    const { router, events } = setup();
    expect(await router.handle(request(preBash('ls'), { token: 'b'.repeat(64) }))).toEqual({
      error: 'invalid token',
    });
    expect(await router.handle(request(preBash('ls'), { token: 'short' }))).toEqual({
      error: 'invalid token',
    });
    expect(await router.handle(request(preBash('ls'), { agentId: 'ghost' }))).toEqual({
      error: 'unknown agent ghost',
    });
    expect(await router.handle(request(preBash('ls'), { cli: 'codex' }))).toMatchObject({
      error: expect.any(String),
    });
    expect(await router.handle({ hello: 1 })).toEqual({ error: 'invalid request' });
    expect(events).toEqual([]);
  });

  it('forgets unregistered agents', async () => {
    const { router } = setup();
    router.unregister('manager');
    expect(await router.handle(request(preBash('ls')))).toEqual({ error: 'unknown agent manager' });
  });
});

describe('HookRouter: manager tools', () => {
  const tools: ToolHost = {
    list: () => [{ name: 'hire', description: 'Hire.', inputSchema: { type: 'object' } }],
    call: (agentId, name, args) =>
      Promise.resolve({ text: `${agentId} ${name} ${JSON.stringify(args)}`, isError: false }),
  };
  const bridge = (over: Record<string, unknown>) => ({ v: 1, token: TOKEN, agentId: 'manager', ...over });

  it('lists and calls tools for a registered agent with the right token', async () => {
    const { router } = setup({ tools });
    expect(await router.handle(bridge({ kind: 'tools/list' }))).toEqual({ tools: tools.list('manager') });
    expect(
      await router.handle(bridge({ kind: 'tools/call', name: 'hire', arguments: { role: 'coder' } })),
    ).toEqual({
      text: 'manager hire {"role":"coder"}',
      isError: false,
    });
  });

  it("uses the agent's own tools over the shared ones (one manager per office)", async () => {
    const { router } = setup({ tools });
    const own: ToolHost = {
      list: () => [],
      call: (agentId) => Promise.resolve({ text: `own ${agentId}`, isError: false }),
    };
    router.register('o2/manager', {
      actor: { kind: 'manager' },
      adapter: claudeAdapter,
      autoAllow: false,
      tools: own,
    });
    expect(
      await router.handle(bridge({ agentId: 'o2/manager', kind: 'tools/call', name: 'hire', arguments: {} })),
    ).toEqual({ text: 'own o2/manager', isError: false });
    expect(await router.handle(bridge({ agentId: 'o2/manager', kind: 'tools/list' }))).toEqual({ tools: [] });
  });

  it('refuses bad tokens and unknown agents', async () => {
    const { router } = setup({ tools });
    expect(await router.handle(bridge({ kind: 'tools/list', token: 'x' }))).toEqual({
      error: 'invalid token',
    });
    expect(await router.handle(bridge({ kind: 'tools/list', agentId: 'ghost' }))).toEqual({
      error: 'unknown agent ghost',
    });
    expect(await router.handle(bridge({ kind: 'tools/destroy' }))).toEqual({ error: 'invalid request' });
  });
});
