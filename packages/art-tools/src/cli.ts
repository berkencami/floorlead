#!/usr/bin/env node
// pixel-clean: cleans generated pixel art (see art/README.md).
//   pnpm art:clean art/inbox --preview 8
import { mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { basename, dirname, extname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import pngjs from 'pngjs';
import {
  cleanSprites,
  edgeColor,
  gridForSize,
  parseHex,
  parsePalette,
  snap,
  split,
  trim,
  upscale,
  type Image,
} from './snap.ts';

const { PNG } = pngjs;
const repo = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');

const HELP = `Usage: pixel-clean <file.png | folder> [options]

Finds each sprite in the image, measures its art pixel from its 1-pixel outline, and redraws it
on that grid with palette colours and a transparent background. A sheet gives one file per
sprite, numbered in reading order.

  --cell N          art pixel size in source pixels, instead of measuring it
  --size WxH        treat the whole image as one WxH grid instead (for images drawn on an
                    exact grid); add --tiles WxH to cut the result into tiles, --trim to crop
  --key auto|RRGGBB background colour (default: auto, the colour along the edges)
  --palette FILE    .hex palette (default: art/palette.hex)
  --own-colours     keep the picture's own colours (a finished scene that is already consistent)
  --preview N       also write an N× upscale of each result, for looking at it
  --out DIR         where results go (default: art/clean)`;

function read(file: string): Image {
  const png = PNG.sync.read(readFileSync(file));
  return { width: png.width, height: png.height, data: new Uint8Array(png.data) };
}

function write(file: string, img: Image): void {
  const png = new PNG({ width: img.width, height: img.height });
  png.data = Buffer.from(img.data);
  writeFileSync(file, PNG.sync.write(png));
}

function wxh(value: string, flag: string): [number, number] {
  const m = /^(\d+)x(\d+)$/i.exec(value);
  if (!m) throw new Error(`${flag} wants WxH, like 32x32`);
  return [Number(m[1]), Number(m[2])];
}

function main(): number {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      cell: { type: 'string' },
      size: { type: 'string' },
      tiles: { type: 'string' },
      trim: { type: 'boolean', default: false },
      key: { type: 'string', default: 'auto' },
      palette: { type: 'string', default: join(repo, 'art/palette.hex') },
      'own-colours': { type: 'boolean', default: false },
      preview: { type: 'string' },
      out: { type: 'string', default: join(repo, 'art/clean') },
      help: { type: 'boolean', short: 'h', default: false },
    },
  });
  if (values.help || positionals.length === 0) {
    console.log(HELP);
    return values.help ? 0 : 1;
  }
  const palette = values['own-colours'] ? [] : parsePalette(readFileSync(values.palette, 'utf8'));
  const files = positionals.flatMap((p) =>
    statSync(p).isDirectory()
      ? readdirSync(p)
          .filter((f) => extname(f).toLowerCase() === '.png')
          .map((f) => join(p, f))
      : [p],
  );
  if (files.length === 0) {
    console.error('No PNG files found.');
    return 1;
  }
  mkdirSync(values.out, { recursive: true });
  let failed = 0;
  for (const file of files) {
    const src = read(file);
    const name = basename(file, extname(file));
    const key = values.key === 'auto' ? edgeColor(src) : parseHex(values.key);
    let results: { image: Image; note: string; unclear: number }[];
    if (values.size) {
      const [w, h] = wxh(values.size, '--size');
      const r = snap(src, { grid: gridForSize(src, w, h), palette, key });
      const parts = values.tiles ? split(r.image, ...wxh(values.tiles, '--tiles')) : [r.image];
      results = parts.map((image) => ({
        image: values.trim ? trim(image) : image,
        note: '',
        unclear: r.unclear / parts.length,
      }));
    } else {
      const opts = { palette, key, ...(values.cell ? { cell: Number(values.cell) } : {}) };
      results = cleanSprites(src, opts).map((s) => ({
        image: s.image,
        note: `${s.cell}px`,
        unclear: s.unclear,
      }));
    }
    if (results.length === 0) {
      console.error(`${basename(file)}: no sprite found (no outline to measure); try --cell N`);
      failed++;
      continue;
    }
    console.log(`${basename(file)}: ${results.length === 1 ? '1 sprite' : `${results.length} sprites`}`);
    results.forEach((r, i) => {
      const n = results.length === 1 ? name : `${name}-${i + 1}`;
      write(join(values.out, `${n}.png`), r.image);
      if (values.preview)
        write(join(values.out, `${n}@${values.preview}x.png`), upscale(r.image, Number(values.preview)));
      const pct = Math.round((r.unclear / (r.image.width * r.image.height)) * 100);
      console.log(
        `  ${n}.png  ${r.image.width}×${r.image.height}` +
          (r.note ? ` (art pixel ${r.note})` : '') +
          (pct >= 15 ? `, ${pct}% mixed pixels: check it by eye` : ''),
      );
    });
  }
  return failed ? 1 : 0;
}

process.exitCode = main();
