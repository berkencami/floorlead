#!/usr/bin/env node
// art:picture: prepares a finished scene picture (the office) to be used as drawn, at full
// resolution: crops it to the scene, and removes the fringe where the magenta background bled
// into its edges. Snapping such a picture to a coarse grid muddies it; keeping it sharp and
// scaling it in the app looks like the picture the model drew.
//   pnpm art:picture art/inbox/office.png apps/desktop/src/renderer/src/art/floorlead/office.png
import { readFileSync, writeFileSync } from 'node:fs';
import pngjs from 'pngjs';
import { crop, distance, edgeColor, keyOut, spriteBoxes, type Image, type Rgb } from './snap.ts';

const { PNG } = pngjs;

/** How close to the background a pixel may be before it counts as fringe. */
const FRINGE = 170;
/** Pixels cut off each side: the fringe there is a blend too dark to tell from the frame. */
const INSET = 6;

/**
 * Crops to the scene and repaints fringe pixels (a blend of the scene and the background) with the
 * nearest clean pixel towards the middle of the picture.
 */
export function preparePicture(src: Image): Image {
  const key = edgeColor(src);
  const boxes = spriteBoxes(keyOut(src, key), 8, 64);
  if (boxes.length === 0) throw new Error('No scene found in the picture.');
  const b = boxes.reduce((a, c) => (c.w * c.h > a.w * a.h ? c : a));
  const img = crop(src, b.x + INSET, b.y + INSET, b.w - 2 * INSET, b.h - 2 * INSET);
  const { width: w, height: h, data } = img;
  const px = (x: number, y: number): Rgb => {
    const i = (y * w + x) * 4;
    return [data[i]!, data[i + 1]!, data[i + 2]!];
  };
  const fringe = (x: number, y: number) => distance(px(x, y), key) < FRINGE;
  const out = new Uint8Array(data);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if (!fringe(x, y)) {
        out[(y * w + x) * 4 + 3] = 255;
        continue;
      }
      // Step towards the middle until a clean pixel.
      const sx = Math.sign(w / 2 - x);
      const sy = Math.sign(h / 2 - y);
      let nx = x;
      let ny = y;
      for (let i = 0; i < 12 && fringe(nx, ny); i++) {
        if (x < 12 || x >= w - 12) nx += sx;
        if (y < 12 || y >= h - 12) ny += sy;
        if (nx === x && ny === y) break;
      }
      const c = px(nx, ny);
      out.set([c[0], c[1], c[2], 255], (y * w + x) * 4);
    }
  }
  return { width: w, height: h, data: out };
}

function main(): number {
  const [input, output] = process.argv.slice(2);
  if (!input || !output) {
    console.log('Usage: art:picture <scene.png> <out.png>');
    return 1;
  }
  const png = PNG.sync.read(readFileSync(input));
  const img = preparePicture({ width: png.width, height: png.height, data: new Uint8Array(png.data) });
  const out = new PNG({ width: img.width, height: img.height });
  out.data = Buffer.from(img.data);
  writeFileSync(output, PNG.sync.write(out));
  console.log(`${output}: ${img.width}×${img.height}`);
  return 0;
}

if (process.argv[1] && import.meta.url.endsWith(process.argv[1].replace(/\\/g, '/').split('/').pop()!)) {
  process.exitCode = main();
}
