// Writes an agent's generated config (settings, prompt, skills) before its CLI starts.
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import type { LaunchPlan } from '@floorlead/adapters';

export function writeLaunchFiles(plan: Pick<LaunchPlan, 'files' | 'cleanDirs'>): void {
  for (const dir of plan.cleanDirs ?? []) rmSync(dir, { recursive: true, force: true });
  for (const f of plan.files) {
    mkdirSync(dirname(f.path), { recursive: true });
    writeFileSync(f.path, f.content, 'utf8');
  }
}
