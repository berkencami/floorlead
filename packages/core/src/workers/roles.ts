// Worker roles and which CLI runs each one (docs/DESIGN.md §5, §6).
import type { Settings } from '../settings/settings.ts';

/** What the built-in roles are for; the manager reads this to decide whom to hire. */
export const ROLE_DESCRIPTIONS: Record<string, string> = {
  coder: 'Writes and changes code, runs builds and tests.',
  designer: 'Designs user interfaces, flows and styles, and implements them in markup and CSS.',
  artist: 'Creates images, icons and other assets.',
  reviewer: 'Reviews changes for bugs, risks and missing tests. Does not change files unless asked.',
  tester: 'Writes and runs tests, reproduces bugs.',
  writer: 'Writes documentation, guides and copy.',
  mapper: 'Reads the project and writes its map for the team. Started with map_project, not hired by hand.',
};

export function roleDescription(role: string): string {
  return ROLE_DESCRIPTIONS[role] ?? `A ${role}.`;
}

export interface WorkerCliChoice {
  cli: string;
  model: string;
  /** Set when the preferred CLI was not available and a fallback was used. */
  fallbackFrom?: string;
}

/**
 * The CLI a new worker runs on: the requested or role default CLI if it is available, otherwise
 * the first available one from the fallback list. Null if nothing is available.
 */
export function chooseWorkerCli(
  settings: Settings,
  role: string,
  isAvailable: (cli: string) => boolean,
  requestedCli?: string,
): WorkerCliChoice | null {
  const def = settings.roles[role];
  const preferred = requestedCli ?? def?.cli ?? settings.fallback[0];
  if (preferred === undefined) return null;
  const model =
    requestedCli === undefined || requestedCli === def?.cli ? (def?.model ?? 'default') : 'default';
  if (isAvailable(preferred)) return { cli: preferred, model };
  const alt = settings.fallback.find((c) => c !== preferred && isAvailable(c));
  return alt === undefined ? null : { cli: alt, model: 'default', fallbackFrom: preferred };
}
