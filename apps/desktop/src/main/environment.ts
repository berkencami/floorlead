// The environment agent processes start with.
import { currentOs, loginShellPath } from '@floorlead/platform';

/** Electron internals that would change how child processes behave. */
const ELECTRON_VARS = /^(ELECTRON_|CHROME_|npm_)/i;

/**
 * Markers of an enclosing agent session, set when Floorlead itself was started from inside one
 * (e.g. a Claude Code terminal). Inherited, they make an agent think it is a sub-session of
 * that other session. User configuration such as CLAUDE_CODE_USE_BEDROCK is kept.
 */
const SESSION_MARKERS =
  /^(CLAUDECODE|CLAUDE_PID|CLAUDE_EFFORT|CLAUDE_CODE_(CHILD_|SESSION_|MESSAGING_|ENTRYPOINT|EXECPATH|SSE_PORT))/;

/**
 * Settings that turn colours off. Floorlead's terminal shows colours, so a NO_COLOR inherited
 * from wherever Floorlead was started would only make the manager's terminal grey.
 */
const NO_COLOR_VARS = /^(NO_COLOR|NODE_DISABLE_COLORS)$/i;

/** The parent environment minus variables that must not reach agents. */
export function filterAgentEnv(source: NodeJS.ProcessEnv): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(source)) {
    if (v === undefined || ELECTRON_VARS.test(k) || SESSION_MARKERS.test(k) || NO_COLOR_VARS.test(k))
      continue;
    if (/^FORCE_COLOR$/i.test(k) && /^(0|false)$/i.test(v)) continue;
    env[k] = v;
  }
  env['TERM'] = 'xterm-256color';
  env['COLORTERM'] = 'truecolor';
  return env;
}

let loginPath: Promise<string | null> | undefined;

/**
 * The base environment for agents. On macOS, apps started from Finder get a minimal PATH, so
 * the login shell's PATH is used instead.
 */
export async function agentBaseEnv(isPackaged: boolean): Promise<Record<string, string>> {
  const env = filterAgentEnv(process.env);
  if (isPackaged && currentOs() === 'macos') {
    loginPath ??= loginShellPath(env['SHELL'] || '/bin/zsh');
    const path = await loginPath;
    if (path) env['PATH'] = path;
  }
  return env;
}

/** PATH as Windows spells it (Path) or as everyone else does. */
export function pathOf(env: Record<string, string>): string {
  const key = Object.keys(env).find((k) => k.toUpperCase() === 'PATH');
  return key ? (env[key] ?? '') : '';
}
