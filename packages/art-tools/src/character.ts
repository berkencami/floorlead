#!/usr/bin/env node
// art:character: builds a character's animation sheets from its nine drawn strips in
// art/inbox/characters/ (anim-<name>-idle-right.png … anim-<name>-sit.png). Each strip was drawn over the pose of a character we already have
// (`brown`), so its frames are fitted to brown's frames: same place, same bob and stride, one art
// pixel size for the whole strip.
//   pnpm art:character boss
// writes apps/desktop/src/renderer/src/art/floorlead/characters/boss_{idle,walk,sit}.png.
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import pngjs from 'pngjs';
import {
  crop,
  distance,
  edgeColor,
  gridForSize,
  keyOut,
  parsePalette,
  snap,
  spriteBoxes,
  type Box,
  type Image,
  type Rgb,
} from './snap.ts';

const { PNG } = pngjs;
const repo = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
const SHEETS = join(repo, 'apps/desktop/src/renderer/src/art/floorlead/characters');
const STRIPS = join(repo, 'art/inbox/characters');
/** The character whose frames give the poses. */
const POSE = 'brown';
const W = 16;
const H = 32;
const DIRS = ['right', 'up', 'left', 'down'] as const;

/** The box around a sprite's opaque pixels, or null when it has none. */
export function opaqueBox(img: Image): Box | null {
  let x0 = img.width;
  let y0 = img.height;
  let x1 = -1;
  let y1 = -1;
  for (let y = 0; y < img.height; y++) {
    for (let x = 0; x < img.width; x++) {
      if (img.data[(y * img.width + x) * 4 + 3]! === 0) continue;
      x0 = Math.min(x0, x);
      y0 = Math.min(y0, y);
      x1 = Math.max(x1, x);
      y1 = Math.max(y1, y);
    }
  }
  return x1 < 0 ? null : { x: x0, y: y0, w: x1 - x0 + 1, h: y1 - y0 + 1 };
}

function paste(sheet: Image, img: Image, x: number, y: number): void {
  for (let row = 0; row < img.height; row++) {
    sheet.data.set(
      img.data.subarray(row * img.width * 4, (row + 1) * img.width * 4),
      ((y + row) * sheet.width + x) * 4,
    );
  }
}

/**
 * Splits a generated strip of `n` animation frames into its frames, left to right: the drawn
 * parts are grouped into columns, and the narrowest gaps are closed until `n` remain.
 */
export function frameBoxes(masked: Image, n: number): Box[] | null {
  const parts = spriteBoxes(masked, 2, 6).sort((a, b) => a.x - b.x);
  const cols: Box[] = [];
  for (const b of parts) {
    const last = cols.at(-1);
    if (last && b.x <= last.x + last.w) {
      const x1 = Math.max(last.x + last.w, b.x + b.w);
      const y0 = Math.min(last.y, b.y);
      const y1 = Math.max(last.y + last.h, b.y + b.h);
      Object.assign(last, { w: x1 - last.x, y: y0, h: y1 - y0 });
    } else cols.push({ ...b });
  }
  while (cols.length > n) {
    let k = 0;
    for (let i = 1; i < cols.length - 1; i++) {
      const gap = (j: number) => cols[j + 1]!.x - (cols[j]!.x + cols[j]!.w);
      if (gap(i) < gap(k)) k = i;
    }
    const [a, b] = [cols[k]!, cols[k + 1]!];
    const y0 = Math.min(a.y, b.y);
    cols.splice(k, 2, { x: a.x, y: y0, w: b.x + b.w - a.x, h: Math.max(a.y + a.h, b.y + b.h) - y0 });
  }
  return cols.length === n ? cols : null;
}

/**
 * Fits a strip of generated frames over the pose frames: all frames share one art pixel size (so
 * nothing jitters), and each stands where its pose frame stood (same bottom, same middle).
 */
export function fitFrames(src: Image, poses: Image[], palette: readonly Rgb[]): Image[] | null {
  const ink = palette.reduce((a, b) => (a[0] + a[1] + a[2] <= b[0] + b[1] + b[2] ? a : b));
  const key = edgeColor(src);
  const masked = keyOut(src, key, Math.min(90, distance(key, ink) / 2));
  const boxes = frameBoxes(masked, poses.length);
  const targets = poses.map(opaqueBox);
  if (!boxes || targets.some((t) => !t)) return null;
  const ratios = boxes.map((b, i) => b.h / targets[i]!.h).sort((a, b) => a - b);
  const cell = ratios[Math.floor(ratios.length / 2)]!;
  return boxes.map((b, i) => {
    const t = targets[i]!;
    const o = poses[i]!;
    const cols = Math.min(o.width, Math.max(1, Math.round(b.w / cell)));
    const rows = Math.min(o.height, Math.max(1, Math.round(b.h / cell)));
    const part = crop(masked, b.x, b.y, b.w, b.h);
    const art = snap(part, { grid: gridForSize(part, cols, rows), palette, key: null }).image;
    const frame: Image = { width: o.width, height: o.height, data: new Uint8Array(o.width * o.height * 4) };
    const x = Math.min(o.width - cols, Math.max(0, t.x + Math.round((t.w - cols) / 2)));
    const y = Math.min(o.height - rows, Math.max(0, t.y + t.h - rows));
    paste(frame, art, x, y);
    return frame;
  });
}

function read(file: string): Image {
  const png = PNG.sync.read(readFileSync(file));
  return { width: png.width, height: png.height, data: new Uint8Array(png.data) };
}

function write(file: string, img: Image): void {
  const png = new PNG({ width: img.width, height: img.height });
  png.data = Buffer.from(img.data);
  writeFileSync(file, PNG.sync.write(png));
}

/** Frames `first`…`first + n - 1` of a sheet of 16 × 32 frames. */
const framesOf = (sheet: Image, first: number, n: number) =>
  Array.from({ length: n }, (_, i) => crop(sheet, (first + i) * W, 0, W, H));

function main(): number {
  const name = process.argv[2];
  if (!name || !/^[a-z][a-z0-9-]*$/.test(name)) {
    console.log('Usage: art:character <name>   (its strips are art/inbox/characters/anim-<name>-*.png)');
    return 1;
  }
  const palette = parsePalette(readFileSync(join(repo, 'art/palette.hex'), 'utf8'));
  const pose = (kind: string) => read(join(SHEETS, `${POSE}_${kind}.png`));
  const strip = (s: string) => {
    const f = join(STRIPS, `anim-${name}-${s}.png`);
    if (!existsSync(f)) throw new Error(`Missing ${f}`);
    return read(f);
  };
  const build = (kind: 'idle' | 'walk' | 'sit') => {
    const poses = pose(kind);
    const sheet: Image = { width: poses.width, height: H, data: new Uint8Array(poses.width * H * 4) };
    const parts =
      kind === 'sit' ? [['sit', 0] as const] : DIRS.map((d, i) => [`${kind}-${d}`, i * 6] as const);
    for (const [s, first] of parts) {
      const frames = fitFrames(strip(s), framesOf(poses, first, 6), palette);
      if (!frames) throw new Error(`Could not find six frames in anim-${name}-${s}.png`);
      frames.forEach((f, i) => paste(sheet, f, (first + i) * W, 0));
    }
    write(join(SHEETS, `${name}_${kind}.png`), sheet);
    console.log(`${name}_${kind}.png`);
  };
  build('idle');
  build('walk');
  build('sit');
  return 0;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) process.exitCode = main();
