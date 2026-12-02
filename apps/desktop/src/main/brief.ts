// A project's brief (`.floorlead/brief/`, see @floorlead/core brief.ts): the files the user
// attaches, copied into the workspace and kept out of git. Read fresh every time.
import {
  appendFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  readSync,
  closeSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { basename, dirname, join, relative } from 'node:path';
import {
  BRIEF_DIR,
  BRIEF_FILE,
  briefForPrompt,
  briefId,
  fitsKind,
  formatBrief,
  guessKind,
  IMAGE,
  parseBrief,
  safeFileName,
  type BriefItem,
  type BriefKind,
} from '@floorlead/core';

/** The largest file the brief takes. */
export const MAX_FILE_BYTES = 200 * 1024 * 1024;
/** The most files a folder of assets may hold. */
export const MAX_FOLDER_FILES = 5000;

export class BriefError extends Error {}

/** An image's size from its header (PNG, JPEG, GIF, WebP), or null. */
export function imageSize(file: string): { width: number; height: number } | null {
  let fd: number;
  try {
    fd = openSync(file, 'r');
  } catch {
    return null;
  }
  try {
    const head = Buffer.alloc(64 * 1024);
    const n = readSync(fd, head, 0, head.length, 0);
    const b = head.subarray(0, n);
    if (b.length >= 24 && b.readUInt32BE(0) === 0x89504e47) {
      return { width: b.readUInt32BE(16), height: b.readUInt32BE(20) };
    }
    if (b.length >= 10 && b.toString('ascii', 0, 3) === 'GIF') {
      return { width: b.readUInt16LE(6), height: b.readUInt16LE(8) };
    }
    if (b.length >= 30 && b.toString('ascii', 0, 4) === 'RIFF' && b.toString('ascii', 8, 12) === 'WEBP') {
      const chunk = b.toString('ascii', 12, 16);
      if (chunk === 'VP8X') return { width: 1 + b.readUIntLE(24, 3), height: 1 + b.readUIntLE(27, 3) };
      if (chunk === 'VP8 ')
        return { width: b.readUInt16LE(26) & 0x3fff, height: b.readUInt16LE(28) & 0x3fff };
      if (chunk === 'VP8L') {
        const bits = b.readUInt32LE(21);
        return { width: (bits & 0x3fff) + 1, height: ((bits >> 14) & 0x3fff) + 1 };
      }
      return null;
    }
    if (b.length >= 4 && b[0] === 0xff && b[1] === 0xd8) {
      let i = 2;
      while (i + 9 < b.length) {
        if (b[i] !== 0xff) return null;
        const marker = b[i + 1] as number;
        const len = b.readUInt16BE(i + 2);
        // Start-of-frame markers hold the size (not DHT, JPG or DAC).
        if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) {
          return { width: b.readUInt16BE(i + 7), height: b.readUInt16BE(i + 5) };
        }
        i += 2 + len;
      }
    }
    return null;
  } finally {
    closeSync(fd);
  }
}

/** A PDF's page count, from its page objects (good enough for a hint), or undefined. */
export function pdfPages(file: string): number | undefined {
  try {
    const text = readFileSync(file).toString('latin1');
    const n = text.match(/\/Type\s*\/Page(?!s)\b/g)?.length ?? 0;
    return n > 0 ? n : undefined;
  } catch {
    return undefined;
  }
}

function walk(dir: string, out: string[] = []): string[] {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) walk(p, out);
    else if (e.isFile()) out.push(p);
    if (out.length > MAX_FOLDER_FILES) break;
  }
  return out;
}

const human = (b: number) =>
  b >= 1024 * 1024 ? `${(b / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(b / 1024))} KB`;

export class ProjectBrief {
  constructor(private readonly root: () => string | null) {}

  private ws(): string {
    const r = this.root();
    if (!r) throw new BriefError('No workspace is open.');
    return r;
  }

  list(): BriefItem[] {
    const r = this.root();
    const f = r ? join(r, BRIEF_FILE) : null;
    if (!f || !existsSync(f)) return [];
    try {
      return parseBrief(readFileSync(f, 'utf8'));
    } catch {
      return [];
    }
  }

  /** Copies files and folders into the brief; `kind` when the user chose one, else guessed. */
  add(sources: readonly string[], kind?: BriefKind, now = Date.now()): BriefItem[] {
    const ws = this.ws();
    const items = this.list();
    const added: BriefItem[] = [];
    for (const src of sources) {
      const st = statSync(src);
      const isFolder = st.isDirectory();
      if (!isFolder && !st.isFile()) throw new BriefError(`${basename(src)} is not a file or a folder.`);
      const name = basename(src);
      const k = kind && fitsKind(kind, name, isFolder) ? kind : guessKind(name, isFolder);
      const files = isFolder ? walk(src) : [src];
      if (files.length > MAX_FOLDER_FILES)
        throw new BriefError(`${name} holds more than ${MAX_FOLDER_FILES} files. Pick the folder you need.`);
      const bytes = files.reduce((sum, f) => sum + statSync(f).size, 0);
      if (bytes > MAX_FILE_BYTES)
        throw new BriefError(`${name} is ${human(bytes)}; the brief takes up to ${human(MAX_FILE_BYTES)}.`);

      const taken = new Set([...items, ...added].map((i) => i.id));
      const id = briefId(name, taken);
      const dir = join(ws, BRIEF_DIR, k);
      mkdirSync(dir, { recursive: true });
      let file = safeFileName(name);
      if (existsSync(join(dir, file))) file = `${id}-${file}`;
      const dest = join(dir, file);
      cpSync(src, dest, { recursive: true });

      const rel = (p: string) => relative(ws, p).replace(/\\/g, '/');
      const item: BriefItem = {
        id,
        kind: k,
        path: rel(dest),
        name,
        note: '',
        active: true,
        addedAt: now,
        bytes,
      };
      if (isFolder) {
        item.files = files.length;
        const listing = `${dest}.files.md`;
        writeFileSync(listing, this.listing(name, dest), 'utf8');
        item.listing = rel(listing);
      } else if (/\.pdf$/i.test(name)) {
        const pages = pdfPages(dest);
        if (pages) item.pages = pages;
      } else if (IMAGE.test(name)) {
        const size = imageSize(dest);
        if (size) Object.assign(item, size);
      }
      added.push(item);
    }
    this.save([...items, ...added]);
    return added;
  }

  /** A folder's files for agents: path, size and, for images, pixel size; never their contents. */
  private listing(name: string, dir: string): string {
    const lines = walk(dir).map((f) => {
      const size = IMAGE.test(f) ? imageSize(f) : null;
      const px = size ? `, ${size.width}×${size.height}` : '';
      return `- ${relative(dir, f).replace(/\\/g, '/')} (${human(statSync(f).size)}${px})`;
    });
    return `# Assets: ${name}\n\nFiles in this folder (copy what you use into the project):\n\n${lines.join('\n')}\n`;
  }

  /** Changes an item's note, whether agents use it, or its kind (which moves it). */
  update(id: string, change: { note?: string; active?: boolean; kind?: BriefKind }): void {
    const ws = this.ws();
    const items = this.list();
    const item = items.find((i) => i.id === id);
    if (!item) return;
    if (change.note !== undefined) item.note = change.note.replace(/\s+/g, ' ').trim().slice(0, 400);
    if (change.active !== undefined) item.active = change.active;
    if (change.kind && change.kind !== item.kind) {
      const isFolder = item.files !== undefined;
      if (!fitsKind(change.kind, item.name, isFolder))
        throw new BriefError(`${item.name} cannot be a ${change.kind}.`);
      const dir = join(ws, BRIEF_DIR, change.kind);
      mkdirSync(dir, { recursive: true });
      const to = join(dir, basename(item.path));
      if (existsSync(to)) throw new BriefError(`There is already a ${basename(item.path)} there.`);
      renameSync(join(ws, item.path), to);
      if (item.listing) {
        const lto = `${to}.files.md`;
        renameSync(join(ws, item.listing), lto);
        item.listing = relative(ws, lto).replace(/\\/g, '/');
      }
      item.path = relative(ws, to).replace(/\\/g, '/');
      item.kind = change.kind;
    }
    this.save(items);
  }

  /** Removes an item and its copy. */
  remove(id: string): void {
    const ws = this.ws();
    const items = this.list();
    const item = items.find((i) => i.id === id);
    if (!item) return;
    rmSync(join(ws, item.path), { recursive: true, force: true });
    if (item.listing) rmSync(join(ws, item.listing), { force: true });
    if (item.text) rmSync(join(ws, item.text), { force: true });
    this.save(items.filter((i) => i !== item));
  }

  /** The absolute path of an item's copy, or null. */
  pathOf(id: string): string | null {
    const r = this.root();
    const item = this.list().find((i) => i.id === id);
    return r && item ? join(r, item.path) : null;
  }

  private save(items: BriefItem[]): void {
    const ws = this.ws();
    mkdirSync(join(ws, BRIEF_DIR), { recursive: true });
    writeFileSync(join(ws, BRIEF_FILE), formatBrief(items), 'utf8');
    // The index the manager reads during a session, when the user adds something.
    const off = items.filter((i) => !i.active);
    const body = briefForPrompt(items) || 'Nothing is attached right now.';
    const offText = off.length
      ? `\n\nSwitched off by the user (do not use): ${off.map((i) => i.id).join(', ')}`
      : '';
    writeFileSync(
      join(ws, BRIEF_DIR, 'BRIEF.md'),
      `# The brief\n\nWhat the user attached for the work. Read-only: copy assets into the project to use them.\n\n${body}${offText}\n`,
      'utf8',
    );
    excludeFromGit(ws);
  }
}

/** Keeps the brief out of git without touching the project's .gitignore: `.git/info/exclude`. */
export function excludeFromGit(ws: string): void {
  const git = join(ws, '.git');
  try {
    if (!statSync(git).isDirectory()) return;
  } catch {
    return;
  }
  const exclude = join(git, 'info', 'exclude');
  const line = `/${BRIEF_DIR}/`;
  const text = existsSync(exclude) ? readFileSync(exclude, 'utf8') : '';
  if (text.split(/\r?\n/).includes(line)) return;
  mkdirSync(dirname(exclude), { recursive: true });
  appendFileSync(exclude, `${text && !text.endsWith('\n') ? '\n' : ''}# Floorlead: the brief\n${line}\n`);
}
