// What the read policy needs to know about a file before an agent reads it whole: its size, line
// count and section headings. Cached by path and modification time.
import { readFileSync, statSync } from 'node:fs';
import { resolve } from 'node:path';
import type { FileInfo, ReadGuard, TokenSettings } from '@floorlead/core';

/** Never read more than this to count lines and find headings. */
const MAX_SCAN_BYTES = 4 * 1024 * 1024;
const MAX_HEADINGS = 60;

const cache = new Map<string, { mtimeMs: number; info: FileInfo }>();

export function fileInfo(path: string): FileInfo | null {
  try {
    const st = statSync(path);
    if (!st.isFile()) return null;
    const hit = cache.get(path);
    if (hit && hit.mtimeMs === st.mtimeMs) return hit.info;
    let lines = 0;
    const headings: string[] = [];
    if (st.size <= MAX_SCAN_BYTES) {
      const text = readFileSync(path, 'utf8');
      const all = text.split('\n');
      lines = all.length;
      for (const line of all) {
        const m = /^(#{1,3})\s+(.+?)\s*#*\s*$/.exec(line);
        if (m && headings.length < MAX_HEADINGS)
          headings.push(`${'  '.repeat((m[1]?.length ?? 1) - 1)}${m[2]}`.trim());
      }
    } else {
      lines = Math.round(st.size / 60); // rough: too big to scan
    }
    const info = { bytes: st.size, lines, headings };
    cache.set(path, { mtimeMs: st.mtimeMs, info });
    if (cache.size > 500) cache.delete(cache.keys().next().value as string);
    return info;
  } catch {
    return null;
  }
}

/** The read guard for agents working in `root` (relative paths resolve against it). */
export function readGuard(root: string, tokens: () => TokenSettings): ReadGuard {
  return {
    get maxWholeReadBytes() {
      return tokens().wholeReadLimitKb * 1024;
    },
    info: (p) => fileInfo(resolve(root, p)),
  };
}
