// The parts of the user's own CLI settings an agent's private config needs. Read only, never
// secrets: Gemini needs to know how the user signs in (the key itself stays in the keychain or
// the environment).
import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

export function userCliSettings(cli: string, home = homedir()): Record<string, unknown> | undefined {
  if (cli !== 'gemini') return undefined;
  try {
    const s = JSON.parse(readFileSync(join(home, '.gemini', 'settings.json'), 'utf8')) as {
      security?: { auth?: { selectedType?: unknown } };
    };
    const type = s.security?.auth?.selectedType;
    return typeof type === 'string' ? { security: { auth: { selectedType: type } } } : undefined;
  } catch {
    return undefined;
  }
}
