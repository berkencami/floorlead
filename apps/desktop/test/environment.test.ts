import { describe, expect, it } from 'vitest';
import { filterAgentEnv, pathOf } from '../src/main/environment.ts';

describe('filterAgentEnv', () => {
  it('drops Electron internals and enclosing agent session markers', () => {
    const env = filterAgentEnv({
      PATH: '/usr/bin',
      HOME: '/Users/a',
      ELECTRON_RUN_AS_NODE: '1',
      npm_config_cache: '/x',
      CLAUDECODE: '1',
      CLAUDE_PID: '123',
      CLAUDE_CODE_CHILD_SESSION: '1',
      CLAUDE_CODE_SESSION_ID: 'abc',
      CLAUDE_CODE_MESSAGING_SOCKET: '\\\\.\\pipe\\x',
      CLAUDE_CODE_ENTRYPOINT: 'cli',
      CLAUDE_CODE_USE_BEDROCK: '1',
      ANTHROPIC_API_KEY: 'sk-test',
      UNDEFINED: undefined,
    });
    expect(env).toEqual({
      PATH: '/usr/bin',
      HOME: '/Users/a',
      CLAUDE_CODE_USE_BEDROCK: '1',
      ANTHROPIC_API_KEY: 'sk-test',
      TERM: 'xterm-256color',
      COLORTERM: 'truecolor',
    });
  });

  it('keeps colours on in the terminal, whatever the parent environment said', () => {
    const env = filterAgentEnv({ NO_COLOR: '1', NODE_DISABLE_COLORS: '1', FORCE_COLOR: '0', HOME: '/h' });
    expect(env['NO_COLOR']).toBeUndefined();
    expect(env['NODE_DISABLE_COLORS']).toBeUndefined();
    expect(env['FORCE_COLOR']).toBeUndefined();
    expect(env).toMatchObject({ HOME: '/h', TERM: 'xterm-256color', COLORTERM: 'truecolor' });
    expect(filterAgentEnv({ FORCE_COLOR: '3' })['FORCE_COLOR']).toBe('3');
  });

  it('reads PATH in any case', () => {
    expect(pathOf({ Path: 'C:\\bin' })).toBe('C:\\bin');
    expect(pathOf({})).toBe('');
  });
});
