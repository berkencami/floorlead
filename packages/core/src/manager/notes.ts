// Project notes: what the Office Manager and the user learned about a project (its rules,
// pitfalls, preferences), kept in the project as a short Markdown list so the next session, and
// every worker, starts with it. Pure: the app reads and writes the file.

/** Where the notes live, relative to the workspace. */
export const NOTES_FILE = '.floorlead/memory.md';

const HEADER = `# Project notes

Kept by Floorlead: what the Office Manager and you learned about this project. The manager and its
workers read these at the start of every session. One note per line; edit freely.
`;

/** The longest a note may be, so one note cannot crowd out the rest. */
export const MAX_NOTE_CHARS = 400;

/** The notes in a notes file: its `- ` list items, in order. */
export function parseNotes(text: string): string[] {
  return text
    .split(/\r?\n/)
    .map((l) => /^\s*[-*]\s+(.+?)\s*$/.exec(l)?.[1])
    .filter((n): n is string => !!n);
}

/** A notes file for these notes. */
export function formatNotes(notes: readonly string[]): string {
  return `${HEADER}\n${notes.map((n) => `- ${n}`).join('\n')}${notes.length ? '\n' : ''}`;
}

/** A note as stored: one line, trimmed, at most MAX_NOTE_CHARS, dated. */
export function cleanNote(note: string, date: Date): string {
  const text = note.replace(/\s+/g, ' ').trim();
  const clipped = text.length > MAX_NOTE_CHARS ? `${text.slice(0, MAX_NOTE_CHARS - 1)}…` : text;
  return `${clipped} (${date.toISOString().slice(0, 10)})`;
}

/**
 * The notes for a system prompt, newest kept when they do not all fit in `maxChars`; empty when
 * there are none.
 */
export function notesForPrompt(notes: readonly string[], maxChars = 4000): string {
  const kept: string[] = [];
  let size = 0;
  for (let i = notes.length - 1; i >= 0; i--) {
    const line = `- ${notes[i]}`;
    if (size + line.length + 1 > maxChars) break;
    kept.unshift(line);
    size += line.length + 1;
  }
  return kept.join('\n');
}
