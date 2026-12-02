// One task for a worker without a terminal: start the CLI in headless mode, send the task on
// stdin, translate what it prints, and finish with its final report.
import { spawn } from 'node:child_process';
import type { HeadlessOutput, TokenUsage } from '@floorlead/adapters';
import { killProcessTree, spawnPlan } from '@floorlead/platform';

const MAX_STDERR_CHARS = 4000;

export interface WorkerRunOptions {
  executable: string;
  args: string[];
  cwd: string;
  env: Record<string, string>;
  task: string;
  parseLine: (line: string) => HeadlessOutput | null;
  onOutput: (output: HeadlessOutput) => void;
}

export interface WorkerRunResult {
  ok: boolean;
  text: string;
  costUsd: number;
  tokens?: TokenUsage;
  /** The CLI stopped because the account's usage limit was reached. */
  limitReached?: boolean;
  exitCode: number | null;
  stopped: boolean;
}

export interface WorkerRunHandle {
  done: Promise<WorkerRunResult>;
  stop(): void;
}

export function runWorkerTask(o: WorkerRunOptions): WorkerRunHandle {
  const plan = spawnPlan(o.executable, o.args, o.env['ComSpec'] ? { comSpec: o.env['ComSpec'] } : {});
  const verbatim = typeof plan.args === 'string';
  const child = spawn(plan.file, verbatim ? [plan.args as string] : (plan.args as string[]), {
    cwd: o.cwd,
    env: o.env,
    stdio: ['pipe', 'pipe', 'pipe'],
    windowsHide: true,
    windowsVerbatimArguments: verbatim,
  });

  let stopped = false;
  let result: HeadlessOutput & { type: 'result' } = { type: 'result', ok: false, text: '' };
  let gotResult = false;
  let stderr = '';
  let buf = '';

  /** The agent's latest message; CLIs that stream it in pieces leave the report here. */
  let said = '';
  const onLine = (line: string) => {
    if (!line.trim()) return;
    const out = o.parseLine(line);
    if (!out) return;
    if (out.type === 'text') said = out.delta ? said + out.text : out.text;
    else if (out.type === 'tool') said = '';
    else if (out.type === 'result') {
      result = out.ok && !out.text && said.trim() ? { ...out, text: said.trim() } : out;
      gotResult = true;
    }
    if (out.type === 'text' && out.delta) o.onOutput({ type: 'text', text: said });
    else o.onOutput(out);
  };

  child.stdout.setEncoding('utf8');
  child.stdout.on('data', (chunk: string) => {
    buf += chunk;
    let nl;
    while ((nl = buf.indexOf('\n')) >= 0) {
      onLine(buf.slice(0, nl));
      buf = buf.slice(nl + 1);
    }
  });
  child.stderr.setEncoding('utf8');
  child.stderr.on('data', (chunk: string) => {
    stderr = (stderr + chunk).slice(-MAX_STDERR_CHARS);
  });
  child.stdin.on('error', () => undefined);
  child.stdin.end(o.task);

  const done = new Promise<WorkerRunResult>((resolve) => {
    let settled = false;
    const finish = (exitCode: number | null, spawnError?: Error) => {
      if (settled) return;
      settled = true;
      if (buf) onLine(buf);
      const costUsd = result.costUsd ?? 0;
      if (stopped) {
        resolve({ ok: false, text: 'Stopped before it finished.', costUsd, exitCode, stopped });
      } else if (gotResult) {
        resolve({
          ok: result.ok,
          text: result.text,
          costUsd,
          ...(result.tokens ? { tokens: result.tokens } : {}),
          ...(result.limitReached ? { limitReached: true } : {}),
          exitCode,
          stopped,
        });
      } else {
        const why = spawnError?.message ?? (stderr.trim() || `The CLI exited with code ${String(exitCode)}.`);
        resolve({ ok: false, text: `The worker ended without a report. ${why}`, costUsd, exitCode, stopped });
      }
    };
    child.on('error', (e) => finish(null, e));
    child.on('close', (code) => finish(code));
  });

  return {
    done,
    stop: () => {
      stopped = true;
      killProcessTree(child);
    },
  };
}
