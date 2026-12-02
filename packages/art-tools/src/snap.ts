// Turns an image that only looks like pixel art (as image models draw it: upscaled, slightly
// blurred, colours drifting) into a real sprite: one pixel per art pixel, every colour from the
// palette, the background transparent.

/** RGBA, 4 bytes per pixel, rows top to bottom. */
export interface Image {
  width: number;
  height: number;
  data: Uint8Array;
}

export type Rgb = readonly [number, number, number];

/** A Lospec-style .hex palette: one RRGGBB per line; blank lines and `//` or `;` comments are skipped. */
export function parsePalette(text: string): Rgb[] {
  const colors: Rgb[] = [];
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('//') || line.startsWith(';')) continue;
    colors.push(parseHex(line));
  }
  if (colors.length === 0) throw new Error('The palette has no colours');
  return colors;
}

export function parseHex(hex: string): Rgb {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex.trim());
  if (!m) throw new Error(`Not a colour: ${hex}`);
  const n = parseInt(m[1]!, 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

/** Perceptual-ish distance ("redmean"), cheap and good enough for picking palette entries. */
export function distance(a: Rgb, b: Rgb): number {
  const rm = (a[0] + b[0]) / 2;
  const dr = a[0] - b[0];
  const dg = a[1] - b[1];
  const db = a[2] - b[2];
  return Math.sqrt((2 + rm / 256) * dr * dr + 4 * dg * dg + (2 + (255 - rm) / 256) * db * db);
}

export function nearest(palette: readonly Rgb[], c: Rgb): number {
  let best = 0;
  let bestD = Infinity;
  palette.forEach((p, i) => {
    const d = distance(p, c);
    if (d < bestD) {
      bestD = d;
      best = i;
    }
  });
  return best;
}

const pixel = (img: Image, x: number, y: number): [Rgb, number] => {
  const i = (y * img.width + x) * 4;
  const d = img.data;
  return [[d[i]!, d[i + 1]!, d[i + 2]!], d[i + 3]!];
};

/** The most common colour along the image's edges: the background, when it is a flat colour. */
export function edgeColor(img: Image): Rgb {
  const counts = new Map<number, number>();
  const add = (x: number, y: number) => {
    const [c] = pixel(img, x, y);
    // Bucket by 4 bits per channel so slight noise still counts as one colour.
    const k = ((c[0] >> 4) << 8) | ((c[1] >> 4) << 4) | (c[2] >> 4);
    counts.set(k, (counts.get(k) ?? 0) + 1);
  };
  for (let x = 0; x < img.width; x++) {
    add(x, 0);
    add(x, img.height - 1);
  }
  for (let y = 0; y < img.height; y++) {
    add(0, y);
    add(img.width - 1, y);
  }
  const [k] = [...counts].sort((a, b) => b[1] - a[1])[0]!;
  return [((k >> 8) & 15) * 16 + 8, ((k >> 4) & 15) * 16 + 8, (k & 15) * 16 + 8];
}

/**
 * Where the art pixels are: the first full cell starts at (ox, oy), cells are cw × ch screen
 * pixels (not always whole: image models draw at sizes like 17.4), and there are cols × rows.
 */
export interface Grid {
  ox: number;
  oy: number;
  cw: number;
  ch: number;
  cols: number;
  rows: number;
}

/** A grid of exactly `cols` × `rows` cells covering the whole image. */
export function gridForSize(img: Image, cols: number, rows: number): Grid {
  return { ox: 0, oy: 0, cw: img.width / cols, ch: img.height / rows, cols, rows };
}

/** A copy with the background (pixels near `key`) made transparent. */
export function keyOut(img: Image, key: Rgb, tolerance = 90): Image {
  const data = new Uint8Array(img.data);
  for (let i = 0; i < data.length; i += 4) {
    if (distance([data[i]!, data[i + 1]!, data[i + 2]!], key) <= tolerance) data[i + 3] = 0;
  }
  return { width: img.width, height: img.height, data };
}

/**
 * The size of one art pixel in a sprite, measured from its outline. Image models do not keep a
 * steady grid (a sprite can mix 14 px and 6 px "pixels"), but they do draw the 1-pixel outline
 * the prompt asks for, so its thickness where the sprite meets the background is the cell size.
 * Null when there is too little outline to measure.
 */
export function outlineCell(img: Image, ink: Rgb): number | null {
  const runs: number[] = [];
  const opaque = (x: number, y: number) => img.data[(y * img.width + x) * 4 + 3]! > 0;
  const inky = (x: number, y: number) => distance(pixel(img, x, y)[0], ink) <= 110;
  // Walk in from the background along a line; skip a blended pixel or two, then count ink.
  const measure = (len: number, at: (i: number) => [number, number]) => {
    for (let i = 0; i < len; i++) {
      // Outside the image counts as background: sprites are cropped right to their edge.
      if (i > 0 && opaque(...at(i - 1))) continue;
      if (!opaque(...at(i))) continue;
      let j = i;
      while (j < i + 2 && j < len && !inky(...at(j))) j++;
      let n = 0;
      while (j + n < len && opaque(...at(j + n)) && inky(...at(j + n))) n++;
      if (n >= 2) runs.push(n);
    }
  };
  for (let y = 0; y < img.height; y++) {
    measure(img.width, (i) => [i, y]);
    measure(img.width, (i) => [img.width - 1 - i, y]);
  }
  for (let x = 0; x < img.width; x++) {
    measure(img.height, (i) => [x, i]);
    measure(img.height, (i) => [x, img.height - 1 - i]);
  }
  if (runs.length < 8) return null;
  // Where the outline runs along the line it is long, so take the lower middle of the lengths.
  runs.sort((p, q) => p - q);
  return runs[Math.floor(runs.length * 0.4)]!;
}

export interface SnapOptions {
  grid: Grid;
  /** Colours to snap to; empty keeps the picture's own colours (each cell's most common one). */
  palette: readonly Rgb[];
  /** Background colour to make transparent; null keeps everything opaque. */
  key: Rgb | null;
  /** How close (see `distance`) a colour must be to the key to count as background. */
  keyTolerance?: number;
}

export interface SnapResult {
  image: Image;
  /** Art pixels whose source cell was a mix (no colour covered 60% of it): worth a look. */
  unclear: number;
  /** Palette entries used. */
  colors: number;
}

/** Samples the middle of each cell, maps it to the palette and keeps the most common entry. */
export function snap(src: Image, opts: SnapOptions): SnapResult {
  const { grid, palette, key } = opts;
  const own = palette.length === 0;
  const { cols: width, rows: height } = grid;
  const tolerance = opts.keyTolerance ?? 90;
  const out = new Uint8Array(width * height * 4);
  const used = new Set<number>();
  let unclear = 0;
  for (let cy = 0; cy < height; cy++) {
    for (let cx = 0; cx < width; cx++) {
      const x0 = grid.ox + cx * grid.cw;
      const x1 = x0 + grid.cw;
      const y0 = grid.oy + cy * grid.ch;
      const y1 = y0 + grid.ch;
      // The middle half of the cell: away from the blurred borders between art pixels.
      const ix0 = Math.floor(x0 + (x1 - x0) / 4);
      const ix1 = Math.max(ix0 + 1, Math.ceil(x1 - (x1 - x0) / 4));
      const iy0 = Math.floor(y0 + (y1 - y0) / 4);
      const iy1 = Math.max(iy0 + 1, Math.ceil(y1 - (y1 - y0) / 4));
      const votes = new Map<number, number>();
      // Without a palette, each vote is a colour bucket; the cell takes its bucket's average.
      const sums = new Map<number, [number, number, number]>();
      let n = 0;
      for (let y = iy0; y < Math.min(iy1, src.height); y++) {
        for (let x = ix0; x < Math.min(ix1, src.width); x++) {
          const [c, a] = pixel(src, x, y);
          const transparent = a < 128 || (key !== null && distance(c, key) <= tolerance);
          let v = -1;
          if (!transparent && own) {
            v = ((c[0] >> 3) << 10) | ((c[1] >> 3) << 5) | (c[2] >> 3);
            const t = sums.get(v) ?? [0, 0, 0];
            sums.set(v, [t[0] + c[0], t[1] + c[1], t[2] + c[2]]);
          } else if (!transparent) v = nearest(palette, c);
          votes.set(v, (votes.get(v) ?? 0) + 1);
          n++;
        }
      }
      const [winner, count] = [...votes].sort((a, b) => b[1] - a[1])[0] ?? [-1, 0];
      if (n > 0 && count / n < 0.6) unclear++;
      const o = (cy * width + cx) * 4;
      if (winner >= 0) {
        const t = sums.get(winner);
        const c: Rgb = own && t ? [t[0] / count, t[1] / count, t[2] / count] : palette[winner]!;
        out[o] = c[0];
        out[o + 1] = c[1];
        out[o + 2] = c[2];
        out[o + 3] = 255;
        used.add(winner);
      }
    }
  }
  return { image: { width, height, data: out }, unclear, colors: used.size };
}

/** Crops to the opaque pixels, keeping `margin` transparent pixels around them. */
export function trim(img: Image, margin = 0): Image {
  let minX = img.width;
  let minY = img.height;
  let maxX = -1;
  let maxY = -1;
  for (let y = 0; y < img.height; y++) {
    for (let x = 0; x < img.width; x++) {
      if (img.data[(y * img.width + x) * 4 + 3]! === 0) continue;
      minX = Math.min(minX, x);
      maxX = Math.max(maxX, x);
      minY = Math.min(minY, y);
      maxY = Math.max(maxY, y);
    }
  }
  if (maxX < 0) return img;
  minX = Math.max(0, minX - margin);
  minY = Math.max(0, minY - margin);
  maxX = Math.min(img.width - 1, maxX + margin);
  maxY = Math.min(img.height - 1, maxY + margin);
  return crop(img, minX, minY, maxX - minX + 1, maxY - minY + 1);
}

/** Nearest-neighbour upscale, for looking at a sprite. */
export function upscale(img: Image, factor: number): Image {
  const w = img.width * factor;
  const h = img.height * factor;
  const data = new Uint8Array(w * h * 4);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const from = (Math.floor(y / factor) * img.width + Math.floor(x / factor)) * 4;
      data.set(img.data.subarray(from, from + 4), (y * w + x) * 4);
    }
  }
  return { width: w, height: h, data };
}

/** A rectangle of the image. */
export function crop(img: Image, x: number, y: number, w: number, h: number): Image {
  const data = new Uint8Array(w * h * 4);
  for (let row = 0; row < h; row++) {
    const from = ((y + row) * img.width + x) * 4;
    data.set(img.data.subarray(from, from + w * 4), row * w * 4);
  }
  return { width: w, height: h, data };
}

/** Cuts a sheet into tiles, left to right and top to bottom, leaving out empty ones. */
export function split(img: Image, w: number, h: number): Image[] {
  const tiles: Image[] = [];
  for (let y = 0; y + h <= img.height; y += h) {
    for (let x = 0; x + w <= img.width; x += w) {
      const t = crop(img, x, y, w, h);
      if (t.data.some((v, i) => i % 4 === 3 && v > 0)) tiles.push(t);
    }
  }
  return tiles;
}

/**
 * Finds the separate sprites on a sheet: groups of opaque pixels, where parts closer than `gap`
 * pixels count as one sprite (the dots of an ellipsis, a steam curl over a mug). Reading order.
 */
export function sprites(img: Image, gap = 2, minSize = 1): Image[] {
  return spriteBoxes(img, gap, minSize).map((b) => crop(img, b.x, b.y, b.w, b.h));
}

export interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** Where the sprites are (see `sprites`); pieces smaller than `minSize` both ways are specks. */
export function spriteBoxes(img: Image, gap = 2, minSize = 1): Box[] {
  const { width, height } = img;
  const opaque = (x: number, y: number) => img.data[(y * width + x) * 4 + 3]! > 0;
  const seen = new Uint8Array(width * height);
  type Span = { x0: number; y0: number; x1: number; y1: number };
  let boxes: Span[] = [];
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (seen[y * width + x] || !opaque(x, y)) continue;
      const box = { x0: x, y0: y, x1: x, y1: y };
      const stack = [[x, y]];
      seen[y * width + x] = 1;
      while (stack.length) {
        const [px, py] = stack.pop()!;
        box.x0 = Math.min(box.x0, px!);
        box.x1 = Math.max(box.x1, px!);
        box.y0 = Math.min(box.y0, py!);
        box.y1 = Math.max(box.y1, py!);
        for (const [dx, dy] of [
          [1, 0],
          [-1, 0],
          [0, 1],
          [0, -1],
        ]) {
          const nx = px! + dx!;
          const ny = py! + dy!;
          if (nx < 0 || ny < 0 || nx >= width || ny >= height) continue;
          if (seen[ny * width + nx] || !opaque(nx, ny)) continue;
          seen[ny * width + nx] = 1;
          stack.push([nx, ny]);
        }
      }
      // Lone specks (noise the key missed) would otherwise glue sprites together.
      if (minSize > 1 && box.x1 - box.x0 < 3 && box.y1 - box.y0 < 3) continue;
      boxes.push(box);
    }
  }
  // Merge boxes that touch or nearly touch until nothing changes.
  const near = (a: Span, b: Span) =>
    a.x0 <= b.x1 + gap + 1 && b.x0 <= a.x1 + gap + 1 && a.y0 <= b.y1 + gap + 1 && b.y0 <= a.y1 + gap + 1;
  for (let merged = true; merged;) {
    merged = false;
    const out: Span[] = [];
    for (const b of boxes) {
      const hit = out.find((o) => near(o, b));
      if (hit) {
        hit.x0 = Math.min(hit.x0, b.x0);
        hit.y0 = Math.min(hit.y0, b.y0);
        hit.x1 = Math.max(hit.x1, b.x1);
        hit.y1 = Math.max(hit.y1, b.y1);
        merged = true;
      } else out.push({ ...b });
    }
    boxes = out;
  }
  // Reading order: rows of sprites (boxes whose vertical middles overlap), then left to right.
  boxes.sort((a, b) => a.y0 - b.y0);
  const rows: Span[][] = [];
  for (const b of boxes) {
    const row = rows.find((r) => r.some((o) => b.y0 <= o.y1 && o.y0 <= b.y1));
    if (row) row.push(b);
    else rows.push([b]);
  }
  return rows
    .flatMap((r) => r.sort((a, b) => a.x0 - b.x0))
    .map((b) => ({ x: b.x0, y: b.y0, w: b.x1 - b.x0 + 1, h: b.y1 - b.y0 + 1 }))
    .filter((b) => b.w >= minSize || b.h >= minSize);
}

export interface CleanOptions {
  palette: readonly Rgb[];
  /** The background colour of the generated image. */
  key: Rgb;
  /** Art pixel size in source pixels; measured from each sprite's outline when left out. */
  cell?: number;
  /** Source pixels between parts that still belong to one sprite. */
  gap?: number;
}

export interface CleanSprite extends SnapResult {
  /** The art pixel size used, in source pixels. */
  cell: number;
}

/**
 * Cleans a generated image: finds its sprites, and puts each on its own grid, sized from its
 * outline and aligned to its edges so both sides of the outline land on whole pixels.
 */
export function cleanSprites(src: Image, opts: CleanOptions): CleanSprite[] {
  // The outline colour: the darkest palette entry, or the style's ink without a palette.
  const ink: Rgb = opts.palette.length
    ? opts.palette.reduce((a, b) => (a[0] + a[1] + a[2] <= b[0] + b[1] + b[2] ? a : b))
    : [43, 29, 35];
  // A dark background (some images come back on black) sits close to the ink: key out only
  // what is clearly nearer the background than the outline.
  const masked = keyOut(src, opts.key, Math.min(90, distance(opts.key, ink) / 2));
  const out: CleanSprite[] = [];
  for (const box of spriteBoxes(masked, opts.gap ?? 24, 12)) {
    const part = crop(masked, box.x, box.y, box.w, box.h);
    const cell = opts.cell ?? outlineCell(part, ink);
    if (!cell) continue;
    const grid = gridForSize(
      part,
      Math.max(1, Math.round(box.w / cell)),
      Math.max(1, Math.round(box.h / cell)),
    );
    out.push({ ...snap(part, { grid, palette: opts.palette, key: null }), cell });
  }
  return out;
}
