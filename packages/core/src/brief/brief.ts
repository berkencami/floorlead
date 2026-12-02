// The project brief: what the user brings to the work (docs/DESIGN.md §17). Specs to build from
// (PDF, Markdown, text), references to look like (images) and assets to use (exported files and
// folders). The app copies them into the workspace, out of git; agents read them there and never
// change them. Pure: the app reads and writes the files.
import { z } from 'zod';

/** Where the brief lives, relative to the workspace. */
export const BRIEF_DIR = '.floorlead/brief';
/** Its manifest. */
export const BRIEF_FILE = `${BRIEF_DIR}/brief.json`;

export const BRIEF_KINDS = ['spec', 'reference', 'assets'] as const;
export type BriefKind = (typeof BRIEF_KINDS)[number];

export const briefItemSchema = z.object({
  id: z.string().regex(/^[a-z0-9-]{1,40}$/),
  kind: z.enum(BRIEF_KINDS),
  /** Where it is, relative to the workspace (a file, or a folder of assets). */
  path: z.string().min(1),
  /** Its name when the user added it. */
  name: z.string().min(1),
  note: z.string().max(400).default(''),
  /** Whether agents use it; the user switches items off for a run that does not need them. */
  active: z.boolean().default(true),
  addedAt: z.number(),
  bytes: z.number().int().nonnegative(),
  /** A PDF's page count. */
  pages: z.number().int().positive().optional(),
  /** A PDF's text, extracted once (workspace-relative Markdown file): agents read this instead. */
  text: z.string().optional(),
  /** An image's size in pixels. */
  width: z.number().int().positive().optional(),
  height: z.number().int().positive().optional(),
  /** A folder of assets: how many files, and the listing of them (workspace-relative). */
  files: z.number().int().nonnegative().optional(),
  listing: z.string().optional(),
});
export type BriefItem = z.infer<typeof briefItemSchema>;

const manifestSchema = z.object({ version: z.literal(1), items: z.array(briefItemSchema) });

/** The items of a manifest file; an unreadable one reads as empty, and broken items are left out. */
export function parseBrief(text: string): BriefItem[] {
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    return [];
  }
  const raw = (json as { items?: unknown })?.items;
  if (!Array.isArray(raw)) return [];
  return raw.flatMap((i) => {
    const r = briefItemSchema.safeParse(i);
    return r.success ? [r.data] : [];
  });
}

export function formatBrief(items: readonly BriefItem[]): string {
  return `${JSON.stringify(manifestSchema.parse({ version: 1, items }), null, 2)}\n`;
}

const SPEC = /\.(pdf|md|markdown|txt)$/i;
export const IMAGE = /\.(png|jpe?g|gif|webp)$/i;

/** The kind a dropped file most likely is: documents are specs, images references, folders assets. */
export function guessKind(name: string, isFolder: boolean): BriefKind {
  if (isFolder) return 'assets';
  if (SPEC.test(name)) return 'spec';
  if (IMAGE.test(name)) return 'reference';
  return 'assets';
}

/** Whether a file of this name can be a spec or a reference (assets take anything). */
export function fitsKind(kind: BriefKind, name: string, isFolder: boolean): boolean {
  if (kind === 'assets') return true;
  if (isFolder) return false;
  return kind === 'spec' ? SPEC.test(name) : IMAGE.test(name);
}

/** A file name safe to keep on every OS, keeping its extension. */
export function safeFileName(name: string): string {
  const clean = name
    .normalize('NFKD')
    .replace(/[^\w.\- ]+/g, '')
    .trim()
    .replace(/\s+/g, '-');
  const base = clean.replace(/^\.+/, '');
  return base === '' ? 'file' : base.slice(-120);
}

/** A short id from a name: lower-case words, unique among `taken`. */
export function briefId(name: string, taken: ReadonlySet<string>): string {
  const stem =
    name
      .replace(/\.[^.]+$/, '')
      .toLowerCase()
      .normalize('NFKD')
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 32) || 'item';
  let id = stem;
  for (let n = 2; taken.has(id); n++) id = `${stem}-${n}`;
  return id;
}

const KB = (b: number) =>
  b >= 1024 * 1024 ? `${(b / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(b / 1024))} KB`;

/** One line about an item, for prompts and the app: where it is and what it is. */
export function describeItem(i: BriefItem): string {
  const facts: string[] = [];
  if (i.kind === 'spec') {
    if (i.pages) facts.push(`${i.pages} pages`);
    if (i.text) facts.push(`read its text: \`${i.text}\``);
  } else if (i.kind === 'reference') {
    if (i.width && i.height) facts.push(`${i.width}×${i.height}`);
  } else if (i.files !== undefined) {
    facts.push(`${i.files} files`);
    if (i.listing) facts.push(`listing: \`${i.listing}\``);
  }
  if (facts.length === 0) facts.push(KB(i.bytes));
  const note = i.note.trim() ? ` — ${i.note.trim()}` : '';
  return `- \`${i.path}\` (${i.id}; ${facts.join('; ')})${note}`;
}

const HEADINGS: Record<BriefKind, string> = {
  spec: 'Specs (what to build)',
  reference: 'References (how it should look)',
  assets: 'Assets (files to use)',
};

/** The active items, grouped by kind, for a system prompt; empty when there are none. */
export function briefForPrompt(items: readonly BriefItem[]): string {
  const active = items.filter((i) => i.active);
  return BRIEF_KINDS.flatMap((k) => {
    const of = active.filter((i) => i.kind === k);
    return of.length ? [`${HEADINGS[k]}:\n${of.map(describeItem).join('\n')}`] : [];
  }).join('\n');
}

/** Whether a workspace-relative path lies inside the brief (which agents never change). */
export function isInBrief(relativePath: string): boolean {
  const p = relativePath.replace(/\\/g, '/').replace(/^\.\//, '').toLowerCase();
  return p === BRIEF_DIR || p.startsWith(`${BRIEF_DIR}/`);
}

/** Why an agent should read something else than this brief file, or null. */
export function briefReadReason(relativePath: string, items: readonly BriefItem[]): string | null {
  const p = relativePath.replace(/\\/g, '/').replace(/^\.\//, '');
  const item = items.find((i) => i.path === p && i.text);
  return item
    ? `${p} is a PDF whose text is in ${item.text}. Read that (or the part you need) instead.`
    : null;
}
