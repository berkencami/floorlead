// A project's notes file (`.floorlead/memory.md`, see @floorlead/core notes.ts): read fresh every
// time, so edits the user makes in an editor count at once.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { cleanNote, formatNotes, NOTES_FILE, parseNotes } from '@floorlead/core';

export class ProjectNotes {
  constructor(private readonly root: () => string | null) {}

  private file(): string | null {
    const r = this.root();
    return r ? join(r, NOTES_FILE) : null;
  }

  list(): string[] {
    const f = this.file();
    if (!f || !existsSync(f)) return [];
    try {
      return parseNotes(readFileSync(f, 'utf8'));
    } catch {
      return [];
    }
  }

  /** Adds a note (dated, one line); returns the note as stored. Skips one that is already there. */
  add(note: string, now = new Date()): string {
    const f = this.file();
    if (!f) throw new Error('No workspace is open.');
    const clean = cleanNote(note, now);
    const notes = this.list();
    const body = clean.replace(/ \(\d{4}-\d{2}-\d{2}\)$/, '');
    if (!notes.some((n) => n.replace(/ \(\d{4}-\d{2}-\d{2}\)$/, '') === body)) {
      mkdirSync(dirname(f), { recursive: true });
      writeFileSync(f, formatNotes([...notes, clean]), 'utf8');
    }
    return clean;
  }

  /** Removes the note at `index` (as `list` returns them). */
  remove(index: number): void {
    const f = this.file();
    const notes = this.list();
    if (!f || index < 0 || index >= notes.length) return;
    notes.splice(index, 1);
    writeFileSync(f, formatNotes(notes), 'utf8');
  }
}
