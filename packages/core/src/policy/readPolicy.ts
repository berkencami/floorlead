// Reads that waste tokens (docs/DESIGN.md §15): a whole very large file, searches through
// dependency and build folders, lock files and minified bundles. Refused with a hint that leads
// the agent to a cheaper read. Pure: the app passes in what it knows about the file.

/** What the app knows about a file an agent wants to read. */
export interface FileInfo {
  bytes: number;
  lines: number;
  /** Markdown headings (or other section titles), to point at the part worth reading. */
  headings: string[];
}

export interface ReadGuard {
  /** Size above which a file is only read in ranges. */
  maxWholeReadBytes: number;
  info: (path: string) => FileInfo | null;
}

/** Folders whose contents are generated or installed, never worth scanning. */
const HEAVY_DIR =
  /(^|[\\/])(node_modules|dist|build|out|\.next|\.nuxt|coverage|target|\.venv|venv|__pycache__|\.git)([\\/]|$)/;
/** Files that are long and say little. */
const NOISY_FILE =
  /(^|[\\/])(package-lock\.json|pnpm-lock\.yaml|yarn\.lock|bun\.lockb?|Cargo\.lock|poetry\.lock|composer\.lock|Gemfile\.lock)$|\.(min\.(js|css)|map)$/i;

const str = (v: unknown) => (typeof v === 'string' && v !== '' ? v : null);

const READ_ALIASES: Record<string, string> = {
  read_file: 'read',
  grep_search: 'grep',
  list_directory: 'ls',
};

/** Why this read should not happen as asked, or null. */
export function wastefulReadReason(toolName: string, input: unknown, guard?: ReadGuard): string | null {
  if (!input || typeof input !== 'object') return null;
  const rec = input as Record<string, unknown>;
  // One name per kind of read, across CLIs (Claude: Read/Grep/Glob/LS; Gemini: read_file…).
  const tool = READ_ALIASES[toolName.toLowerCase()] ?? toolName.toLowerCase();

  if (tool === 'grep' || tool === 'glob' || tool === 'ls') {
    const where = str(rec['path']) ?? str(rec['dir_path']);
    if (where && HEAVY_DIR.test(where)) {
      return `${where} holds generated or installed files. Search the source instead; to look into a dependency, read one specific file.`;
    }
    return null;
  }

  if (tool !== 'read') return null;
  const file = str(rec['file_path']);
  if (!file) return null;
  const ranged = ['limit', 'offset', 'start_line', 'end_line'].some((k) => rec[k] !== undefined);
  if (ranged) return null;
  if (NOISY_FILE.test(file)) {
    return `${file} is a lock file or a generated bundle: long and rarely useful. Grep it for what you need, or read a range (offset and limit).`;
  }
  const info = guard?.info(file);
  if (info && info.bytes > guard!.maxWholeReadBytes) {
    const kb = Math.round(info.bytes / 1024);
    const sections = info.headings.length
      ? ` Sections: ${info.headings.slice(0, 25).join(' | ')}${info.headings.length > 25 ? ' | …' : ''}.`
      : '';
    return `${file} is large (${info.lines} lines, ${kb} KB), so it is not read whole. Read the part you need with offset and limit, or Grep for it.${sections}`;
  }
  return null;
}
