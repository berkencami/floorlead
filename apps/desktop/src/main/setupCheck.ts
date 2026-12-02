// What is installed on this computer (docs/DESIGN.md §12 setup): the agent CLIs, git and the
// GitHub CLI, found on the user's login PATH, with their versions.
import { execFile } from 'node:child_process';
import { adapterIds } from '@floorlead/adapters';
import { resolveCommand, spawnPlan } from '@floorlead/platform';
import type { ToolCheck } from '../shared/api.ts';
import { pathOf } from './environment.ts';

const TOOLS: Array<{ name: string; label: string; purpose: string; required?: boolean }> = [
  { name: 'claude', label: 'Claude Code', purpose: 'the Office Manager and workers', required: true },
  { name: 'gemini', label: 'Gemini CLI', purpose: 'workers (e.g. the reviewer)' },
  { name: 'codex', label: 'Codex CLI', purpose: 'workers' },
  { name: 'git', label: 'git', purpose: 'commits, run branches and the review panel', required: true },
  { name: 'gh', label: 'GitHub CLI', purpose: 'opening pull requests' },
];

function version(executable: string, env: Record<string, string>): Promise<string | null> {
  const plan = spawnPlan(executable, ['--version'], env['ComSpec'] ? { comSpec: env['ComSpec'] } : {});
  const verbatim = typeof plan.args === 'string';
  return new Promise((done) => {
    execFile(
      plan.file,
      verbatim ? [plan.args as string] : (plan.args as string[]),
      { env, timeout: 15_000, windowsHide: true, windowsVerbatimArguments: verbatim },
      (err, stdout) => {
        const first = String(stdout).trim().split('\n')[0]?.trim();
        done(err || !first ? null : first.slice(0, 80));
      },
    );
  });
}

export async function checkSetup(env: Record<string, string>): Promise<ToolCheck[]> {
  const key = Object.keys(env).find((k) => k.toUpperCase() === 'PATHEXT');
  const pathExt = key ? env[key] : undefined;
  const supported = new Set([...adapterIds(), 'git', 'gh']);
  return Promise.all(
    TOOLS.map(async (t) => {
      const path = resolveCommand(t.name, { path: pathOf(env), ...(pathExt ? { pathExt } : {}) });
      const check: ToolCheck = {
        name: t.name,
        label: t.label,
        purpose: t.purpose,
        required: t.required ?? false,
        supported: supported.has(t.name),
        path,
        version: path ? await version(path, env) : null,
      };
      return check;
    }),
  );
}
