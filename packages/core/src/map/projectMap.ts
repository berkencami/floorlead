// The project map (docs/DESIGN.md §18): what a mapper worker learns by reading the project once,
// kept by the app (out of the project and out of git) so later sessions and every worker start
// from it instead of exploring the project again.

/** The longest map kept: about 6k tokens, read by the manager and every worker. */
export const MAP_MAX_CHARS = 24_000;
/** Changed files named in a prompt; past this, only how many. */
const CHANGED_LISTED = 40;

/** A saved map and how current it is. */
export interface ProjectMapInfo {
  text: string;
  /** When it was made or last updated (ms). */
  at: number;
  /** The commit it describes; empty without git. */
  commit: string;
  /** Files changed since that commit (committed or not), repo-relative. */
  changed: readonly string[];
}

/** A mapper's final message as a map: no fences or chatter around it, cut to size. */
export function cleanMap(text: string): string {
  let t = text.trim();
  const fenced = t.match(/^```[a-z]*\n([\s\S]*?)\n```$/i);
  if (fenced) t = (fenced[1] ?? '').trim();
  // Anything before the first heading is talk, not map.
  const first = t.search(/^#\s/m);
  if (first > 0) t = t.slice(first);
  if (t.length > MAP_MAX_CHARS) {
    const cut = t.lastIndexOf('\n', MAP_MAX_CHARS);
    t = `${t.slice(0, cut > 0 ? cut : MAP_MAX_CHARS)}\n\n(The map was cut to size.)`;
  }
  return t;
}

/** Whether a mapper's message looks like a map rather than an excuse. */
export function looksLikeMap(text: string): boolean {
  const t = cleanMap(text);
  return t.length >= 200 && (t.match(/^#{1,3}\s/gm)?.length ?? 0) >= 3;
}

function changedLines(changed: readonly string[]): string {
  const shown = changed.slice(0, CHANGED_LISTED).map((p) => `- ${p}`);
  if (changed.length > CHANGED_LISTED) shown.push(`- …and ${changed.length - CHANGED_LISTED} more`);
  return shown.join('\n');
}

const age = (at: number, now: number) => {
  const days = Math.floor((now - at) / 86_400_000);
  return days <= 0 ? 'today' : days === 1 ? 'yesterday' : `${days} days ago`;
};

/** The map section of the manager's prompt: the map, how fresh it is, and how to use it. */
export function mapForManager(map: ProjectMapInfo | null, now = Date.now()): string {
  if (!map) {
    return `
## Project map
There is no map of this project yet. Before you plan work here, call \`map_project\` and wait for
the mapper: it reads the project once, and every later session and every worker starts from its
map instead of exploring the project again. Small questions about one file need no map.
`;
  }
  const since = map.commit ? ` at commit ${map.commit.slice(0, 7)}` : '';
  const fresh = map.changed.length
    ? `${map.changed.length} file${map.changed.length === 1 ? '' : 's'} changed since:\n${changedLines(map.changed)}\n` +
      'Treat the map as out of date where these files are. When they touch what you are planning, call ' +
      '`map_project` first: it updates the map from these files only.'
    : 'Nothing has changed since: it is current.';
  return `
## Project map
Made ${age(map.at, now)}${since}. ${fresh}

Plan from this map. Read a file only to check a detail or because the work changes it; do not
survey the project. Name the paths the map gives in the tasks you assign. When you learn the map
is wrong, say so in a \`remember\` note and update it with \`map_project\` later.

${map.text}
`;
}

/** The map section of a worker's prompt. */
export function mapForWorker(map: ProjectMapInfo | null): string {
  if (!map) return '';
  const stale = map.changed.length
    ? `\nThese files changed after the map was made; where your task touches them, read them:\n${changedLines(map.changed)}\n`
    : '';
  return `
## Project map
What the team already knows about this project. Start from it: read only the files your task
needs, and do not survey the project.${stale}

${map.text}
`;
}

/** The mapper's task: make the map, or update the one there is. */
export function mapperTask(previous: ProjectMapInfo | null): string {
  const format = `Write the map in Markdown with exactly these sections, in this order:

# <project name>: project map
## Overview
What it is, who uses it, the stack (languages, frameworks, versions that matter).
## Build, test and run
The exact commands, from where, and anything they need first. Only commands you found in the
project (scripts, manifests, docs, CI files).
## Layout
One line per folder that matters: \`path/\`: what lives there. Skip dependencies and build output.
## Key parts
The modules, services or screens that matter, one or two lines each: what it does, its main files,
what it depends on. Entry points first.
## Where things live
Lines like "Adding a screen: \`src/screens/\` + register it in \`src/router.ts\`": where a typical
change goes, for the kinds of work this project gets.
## Conventions
Naming, patterns, state and error handling, testing style: what new code must follow.
## Pitfalls
Generated files not to edit, slow or flaky tests, setup traps, anything surprising.`;

  const rules = `Rules:
- Facts from the project only, with exact paths. No guesses; leave out what you could not confirm.
- No code beyond a one-line example. No file contents, no long lists of every file.
- Short: 80 to 250 lines, longer only for a large project. Every line must save a later reader a read.
- Change no files and run nothing that changes the project. Reading, listing and searching only.
- Your final message is the map itself and nothing else: no greeting, no report, no closing remark.`;

  if (!previous) {
    return `Map this project for the team that will work on it.

Read what tells you the most for the least: the README and other docs, the manifests and build
files (package.json, *.csproj, Cargo.toml, pyproject.toml, Makefile…), CI files, the folder tree,
the entry points, and one or two typical files per part. Do not read everything; skim large files.

${format}

${rules}`;
  }

  const changed = previous.changed.length
    ? `These files changed since it was made:\n${changedLines(previous.changed)}`
    : 'No changed files were found; check the parts that look out of date.';
  return `Update the project map below for the team that works on this project.

${changed}

Read those files (and what you need around them), then return the whole map with what changed
brought up to date. Keep what is still true as it is; remove what is no longer true.

${format}

${rules}

The current map:

${previous.text}`;
}
