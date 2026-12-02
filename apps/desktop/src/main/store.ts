// What Floorlead remembers between runs. App settings come from settings.json (schema in
// @floorlead/core); UI state such as the last workspace lives in state.json.
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { defaultSettings, parseSettings, type Settings } from '@floorlead/core';
import { z } from 'zod';

const stateSchema = z.object({
  /** Folders whose offices were open, in tab order; they open again on the next start. */
  openWorkspaces: z.array(z.string()).default([]),
  /** The office that was on screen. */
  activeWorkspace: z.string().nullable().default(null),
  /** Older single-office state; read once as the open workspace. */
  lastWorkspace: z.string().nullable().default(null),
});
export type AppState = z.infer<typeof stateSchema>;

function readJson(path: string): unknown {
  try {
    return JSON.parse(readFileSync(path, 'utf8'));
  } catch {
    return undefined;
  }
}

/** Write via a temp file and rename, so a crash never leaves half a file. */
export function writeJsonAtomic(path: string, value: unknown): void {
  mkdirSync(dirname(path), { recursive: true });
  const tmp = `${path}.${process.pid}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(value, null, 2)}\n`, 'utf8');
  renameSync(tmp, path);
}

export class Store {
  private readonly settingsPath: string;
  private readonly statePath: string;

  constructor(userData: string) {
    this.settingsPath = join(userData, 'settings.json');
    this.statePath = join(userData, 'state.json');
  }

  /** Invalid settings fall back to defaults; the error is returned so it can be shown. */
  settings(): { settings: Settings; error?: string } {
    const raw = readJson(this.settingsPath);
    if (raw === undefined) return { settings: defaultSettings() };
    const r = parseSettings(raw);
    return r.ok ? { settings: r.settings } : { settings: defaultSettings(), error: r.error };
  }

  /** Validates and saves settings; returns the error in plain words, or null. */
  saveSettings(input: unknown): string | null {
    const r = parseSettings(input);
    if (!r.ok) return r.error;
    writeJsonAtomic(this.settingsPath, r.settings);
    return null;
  }

  get settingsFile(): string {
    return this.settingsPath;
  }

  state(): AppState {
    const r = stateSchema.safeParse(readJson(this.statePath) ?? {});
    const s = r.success ? r.data : stateSchema.parse({});
    if (s.openWorkspaces.length === 0 && s.lastWorkspace) {
      return {
        ...s,
        openWorkspaces: [s.lastWorkspace],
        activeWorkspace: s.lastWorkspace,
        lastWorkspace: null,
      };
    }
    return s;
  }

  saveState(patch: Partial<AppState>): void {
    writeJsonAtomic(this.statePath, { ...this.state(), ...patch });
  }
}
