// Token use of an agent that runs in a terminal (the manager), read from its CLI's transcript:
// Claude Code writes every assistant message with its `usage` to a JSON-lines file. Only the part
// appended since the last read is parsed; a message split over several lines is counted once.
import { closeSync, openSync, readSync, statSync } from 'node:fs';

interface Usage {
  input_tokens?: number;
  output_tokens?: number;
  cache_read_input_tokens?: number;
  cache_creation_input_tokens?: number;
}

/** Never read more than this at once (a huge transcript is caught up over several turns). */
const MAX_CHUNK = 8 * 1024 * 1024;

export class TranscriptMeter {
  private path: string | null = null;
  private offset = 0;
  private rest = '';
  private readonly seen = new Set<string>();
  private total = 0;

  get tokens(): number {
    return this.total;
  }

  /** Reads what the transcript gained since last time; returns the total so far. */
  update(path: string): number {
    if (path !== this.path) {
      // A new session (or a restarted manager): a new file, counted on top.
      this.path = path;
      this.offset = 0;
      this.rest = '';
    }
    let size: number;
    try {
      size = statSync(path).size;
    } catch {
      return this.total;
    }
    if (size < this.offset) {
      this.offset = 0;
      this.rest = '';
    }
    const length = Math.min(size - this.offset, MAX_CHUNK);
    if (length <= 0) return this.total;
    const buf = Buffer.alloc(length);
    const fd = openSync(path, 'r');
    try {
      readSync(fd, buf, 0, length, this.offset);
    } finally {
      closeSync(fd);
    }
    this.offset += length;
    const lines = (this.rest + buf.toString('utf8')).split('\n');
    this.rest = lines.pop() ?? '';
    for (const line of lines) this.count(line);
    return this.total;
  }

  private count(line: string): void {
    if (!line.includes('"usage"')) return;
    try {
      const entry = JSON.parse(line) as { type?: string; message?: { id?: string; usage?: Usage } };
      const u = entry.message?.usage;
      if (entry.type !== 'assistant' || !u) return;
      const id = entry.message?.id;
      if (id) {
        if (this.seen.has(id)) return;
        this.seen.add(id);
      }
      this.total +=
        (u.input_tokens ?? 0) +
        (u.output_tokens ?? 0) +
        (u.cache_read_input_tokens ?? 0) +
        (u.cache_creation_input_tokens ?? 0);
    } catch {
      // Not a JSON line we understand.
    }
  }
}

/** What Claude Code prints in its terminal when the account's limit is reached. */
export const TERMINAL_LIMIT_TEXT =
  /(usage limit reached|you'?ve hit your (session |weekly |usage )?limit|limit will reset|out of (extra )?usage)/i;
