import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { deflateSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { BriefError, imageSize, pdfPages, ProjectBrief } from '../src/main/brief.ts';

/** A minimal valid PNG of w × h. */
function png(w: number, h: number): Buffer {
  const crc = (buf: Buffer) => {
    let c = ~0;
    for (const b of buf) {
      c ^= b;
      for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
    }
    return ~c >>> 0;
  };
  const chunk = (type: string, data: Buffer) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    const td = Buffer.concat([Buffer.from(type, 'ascii'), data]);
    const c = Buffer.alloc(4);
    c.writeUInt32BE(crc(td));
    return Buffer.concat([len, td, c]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  const raw = Buffer.alloc((w * 4 + 1) * h);
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

const PDF =
  '%PDF-1.4\n1 0 obj << /Type /Pages /Count 2 >> endobj\n2 0 obj << /Type /Page >> endobj\n3 0 obj << /Type/Page >> endobj\n%%EOF';

function setup() {
  const ws = mkdtempSync(join(tmpdir(), 'fl-brief-ws-'));
  mkdirSync(join(ws, '.git', 'info'), { recursive: true });
  writeFileSync(
    join(ws, '.git', 'info', 'exclude'),
    '# git ls-files --others --exclude-from=.git/info/exclude',
  );
  const src = mkdtempSync(join(tmpdir(), 'fl-brief-src-'));
  writeFileSync(join(src, 'Game Design v3.pdf'), PDF);
  writeFileSync(join(src, 'menu.png'), png(320, 200));
  writeFileSync(join(src, 'notes.md'), '# Notes');
  mkdirSync(join(src, 'ui kit', 'buttons'), { recursive: true });
  writeFileSync(join(src, 'ui kit', 'buttons', 'ok.png'), png(48, 16));
  writeFileSync(join(src, 'ui kit', 'click.wav'), 'RIFF');
  return { ws, src, brief: new ProjectBrief(() => ws) };
}

describe('ProjectBrief', () => {
  it('copies files and folders in, by kind, with what agents need to know', () => {
    const { ws, src, brief } = setup();
    const added = brief.add(
      [join(src, 'Game Design v3.pdf'), join(src, 'menu.png'), join(src, 'ui kit')],
      undefined,
      5,
    );
    expect(added.map((i) => [i.id, i.kind, i.path])).toEqual([
      ['game-design-v3', 'spec', '.floorlead/brief/spec/Game-Design-v3.pdf'],
      ['menu', 'reference', '.floorlead/brief/reference/menu.png'],
      ['ui-kit', 'assets', '.floorlead/brief/assets/ui-kit'],
    ]);
    expect(added[0]!.pages).toBe(2);
    expect(added[1]).toMatchObject({ width: 320, height: 200 });
    expect(added[2]).toMatchObject({ files: 2, listing: '.floorlead/brief/assets/ui-kit.files.md' });
    expect(existsSync(join(ws, '.floorlead/brief/assets/ui-kit/buttons/ok.png'))).toBe(true);
    const listing = readFileSync(join(ws, '.floorlead/brief/assets/ui-kit.files.md'), 'utf8');
    expect(listing).toContain('- buttons/ok.png (1 KB, 48×16)');
    expect(listing).toContain('- click.wav');
    expect(brief.list()).toEqual(added);

    // The index the manager reads, and git leaves it alone.
    const index = readFileSync(join(ws, '.floorlead/brief/BRIEF.md'), 'utf8');
    expect(index).toContain('(menu; 320×200)');
    const exclude = readFileSync(join(ws, '.git/info/exclude'), 'utf8');
    expect(exclude).toContain('\n/.floorlead/brief/\n');
    brief.add([join(src, 'notes.md')]);
    expect(readFileSync(join(ws, '.git/info/exclude'), 'utf8').match(/\.floorlead\/brief/g)).toHaveLength(1);
  });

  it('keeps a chosen kind when it fits, and makes ids unique', () => {
    const { src, brief } = setup();
    expect(brief.add([join(src, 'menu.png')], 'assets')[0]).toMatchObject({ kind: 'assets' });
    // A PDF cannot be a reference: its kind is guessed instead.
    expect(brief.add([join(src, 'Game Design v3.pdf')], 'reference')[0]).toMatchObject({ kind: 'spec' });
    const again = brief.add([join(src, 'menu.png')], 'assets')[0]!;
    expect(again.id).toBe('menu-2');
    expect(again.path).toBe('.floorlead/brief/assets/menu-2-menu.png');
  });

  it('changes notes, switches items off, moves kinds and removes', () => {
    const { ws, src, brief } = setup();
    const [img] = brief.add([join(src, 'menu.png')]);
    brief.update(img!.id, { note: '  the  main   menu ', active: false });
    expect(brief.list()[0]).toMatchObject({ note: 'the main menu', active: false });
    expect(readFileSync(join(ws, '.floorlead/brief/BRIEF.md'), 'utf8')).toContain(
      'Switched off by the user (do not use): menu',
    );
    brief.update(img!.id, { kind: 'assets' });
    expect(brief.list()[0]!.path).toBe('.floorlead/brief/assets/menu.png');
    expect(existsSync(join(ws, '.floorlead/brief/assets/menu.png'))).toBe(true);
    expect(() => brief.update(img!.id, { kind: 'spec' })).toThrow(BriefError);
    brief.remove(img!.id);
    expect(brief.list()).toEqual([]);
    expect(existsSync(join(ws, '.floorlead/brief/assets/menu.png'))).toBe(false);
  });

  it('refuses without a workspace', () => {
    expect(() => new ProjectBrief(() => null).add(['x'])).toThrow(/No workspace/);
    expect(new ProjectBrief(() => null).list()).toEqual([]);
  });
});

describe('file facts', () => {
  it('reads image sizes and PDF pages from the files', () => {
    const dir = mkdtempSync(join(tmpdir(), 'fl-facts-'));
    writeFileSync(join(dir, 'a.png'), png(7, 9));
    writeFileSync(join(dir, 'a.pdf'), PDF);
    writeFileSync(join(dir, 'a.gif'), Buffer.from('GIF89a\x0a\x00\x05\x00', 'latin1'));
    writeFileSync(join(dir, 'x.txt'), 'hello');
    expect(imageSize(join(dir, 'a.png'))).toEqual({ width: 7, height: 9 });
    expect(imageSize(join(dir, 'a.gif'))).toEqual({ width: 10, height: 5 });
    expect(imageSize(join(dir, 'x.txt'))).toBeNull();
    expect(pdfPages(join(dir, 'a.pdf'))).toBe(2);
    expect(pdfPages(join(dir, 'x.txt'))).toBeUndefined();
  });
});
