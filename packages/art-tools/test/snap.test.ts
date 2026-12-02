import { describe, expect, it } from 'vitest';
import {
  cleanSprites,
  edgeColor,
  gridForSize,
  keyOut,
  nearest,
  outlineCell,
  parsePalette,
  snap,
  split,
  sprites,
  trim,
  upscale,
  type Image,
  type Rgb,
} from '../src/snap.ts';

const PALETTE = parsePalette('2b1d23\n// comment\n\nf6e3bd\n#e0716b\n');
const MAGENTA: Rgb = [255, 0, 255];

/** A sprite as an image model draws one: upscaled, a bit off in colour, with soft cell borders. */
function generated(sprite: (Rgb | null)[][], cell: number, noise = 12, bg: Rgb = MAGENTA): Image {
  const h = sprite.length;
  const w = sprite[0]!.length;
  const img = upscale(
    {
      width: w,
      height: h,
      data: new Uint8Array(
        sprite.flat().flatMap((c) => {
          const [r, g, b] = c ?? bg;
          return [r, g, b, 255];
        }),
      ),
    },
    cell,
  );
  let seed = 7;
  const rand = () => ((seed = (seed * 16807) % 2147483647) / 2147483647) * 2 - 1;
  for (let i = 0; i < img.data.length; i += 4) {
    for (let c = 0; c < 3; c++)
      img.data[i + c] = Math.max(0, Math.min(255, img.data[i + c]! + rand() * noise));
  }
  // Blur one column of every cell border into its neighbour.
  for (let y = 0; y < img.height; y++) {
    for (let x = cell; x < img.width; x += cell) {
      const i = (y * img.width + x) * 4;
      for (let c = 0; c < 3; c++) img.data[i + c] = (img.data[i + c]! + img.data[i - 4 + c]!) / 2;
    }
  }
  return img;
}

const INK: Rgb = [43, 29, 35];
const CREAM: Rgb = [246, 227, 189];
const PINK: Rgb = [224, 113, 107];
const SPRITE: (Rgb | null)[][] = [
  [null, INK, INK, INK, INK, null],
  [INK, CREAM, CREAM, PINK, CREAM, INK],
  [INK, CREAM, PINK, PINK, CREAM, INK],
  [INK, CREAM, CREAM, CREAM, CREAM, INK],
  [null, INK, INK, INK, INK, null],
  [null, null, null, null, null, null],
];

describe('parsePalette', () => {
  it('reads one colour per line and skips blanks and comments', () => {
    expect(PALETTE).toEqual([INK, CREAM, PINK]);
  });
  it('rejects junk and empty palettes', () => {
    expect(() => parsePalette('zzz')).toThrow(/Not a colour/);
    expect(() => parsePalette('\n')).toThrow(/no colours/);
  });
});

describe('nearest', () => {
  it('picks the closest palette entry', () => {
    expect(nearest(PALETTE, [250, 230, 190])).toBe(1);
    expect(nearest(PALETTE, [200, 100, 100])).toBe(2);
  });
});

const PANEL = Array.from({ length: 12 }, (_, y) =>
  Array.from({ length: 16 }, (_, x): Rgb | null => {
    if ((x === 0 || x === 15) && (y === 0 || y === 11)) return null;
    return x === 0 || x === 15 || y === 0 || y === 11 ? INK : CREAM;
  }),
);
const opaqueOf = (s: (Rgb | null)[][]) => s.flat().map((c) => (c ? [...c, 255] : [0, 0, 0, 0]));

describe('snap', () => {
  it('recovers the sprite from a noisy upscale, with the background transparent', () => {
    const src = generated(SPRITE, 16);
    const grid = gridForSize(src, 6, 6);
    const { image, unclear, colors } = snap(src, { grid, palette: PALETTE, key: MAGENTA });
    expect(unclear).toBe(0);
    expect(colors).toBe(3);
    expect([...image.data]).toEqual(opaqueOf(SPRITE).flat());
  });

  it('finds the background colour on the edges', () => {
    expect(nearest([MAGENTA, INK, CREAM], edgeColor(generated(SPRITE, 16)))).toBe(0);
  });

  it('crops to the sprite', () => {
    const src = generated(SPRITE, 8);
    const { image } = snap(src, { grid: gridForSize(src, 6, 6), palette: PALETTE, key: MAGENTA });
    const t = trim(image);
    expect([t.width, t.height]).toEqual([6, 5]);
    expect(trim(image, 1).height).toBe(6);
  });
});

describe('split', () => {
  it('cuts a sheet into its non-empty tiles, in reading order', () => {
    const src = generated(SPRITE, 8);
    const { image } = snap(src, { grid: gridForSize(src, 6, 6), palette: PALETTE, key: MAGENTA });
    const tiles = split(image, 3, 3);
    // The bottom-right and bottom-left tiles still hold the sprite's last outline row.
    expect(tiles).toHaveLength(4);
    expect([...tiles[0]!.data.subarray(4, 8)]).toEqual([...INK, 255]);
    expect(split(image, 6, 1)).toHaveLength(5);
  });
});

describe('outlineCell', () => {
  it('measures the art pixel from the outline, even on a large flat panel', () => {
    const cell = outlineCell(keyOut(generated(PANEL, 24), MAGENTA), INK);
    expect(cell).toBeGreaterThanOrEqual(23);
    expect(cell).toBeLessThanOrEqual(25);
  });
});

describe('cleanSprites', () => {
  it('finds each sprite on a sheet and redraws it on its own grid', () => {
    // Two sprites side by side with a gap of background between them.
    const gap = Array.from({ length: 12 }, () => [null, null, null] as (Rgb | null)[]);
    const left = [...SPRITE, ...Array.from({ length: 6 }, () => SPRITE[5]!)];
    const sheet = PANEL.map((row, y) => [...left[y]!, ...gap[y]!, ...row]);
    const found = cleanSprites(generated(sheet, 20), { palette: PALETTE, key: MAGENTA });
    expect(found).toHaveLength(2);
    expect([found[0]!.image.width, found[0]!.image.height]).toEqual([6, 5]);
    expect([...found[0]!.image.data]).toEqual(opaqueOf(SPRITE.slice(0, 5)).flat());
    expect([found[1]!.image.width, found[1]!.image.height]).toEqual([16, 12]);
    expect([...found[1]!.image.data]).toEqual(opaqueOf(PANEL).flat());
  });

  it('keeps a dark outline when the background is black', () => {
    const black: Rgb = [8, 8, 8];
    // A margin of background around the panel, as image models draw it.
    const row = () => Array.from({ length: 18 }, () => null as Rgb | null);
    const src = generated([row(), ...PANEL.map((r) => [null, ...r, null]), row()], 16, 6, black);
    const [panel] = cleanSprites(src, { palette: PALETTE, key: edgeColor(src) });
    expect([panel!.cell, panel!.image.width, panel!.image.height]).toEqual([16, 16, 12]);
    expect([...panel!.image.data]).toEqual(opaqueOf(PANEL).flat());
  });

  it('can be told the art pixel size', () => {
    const [s] = cleanSprites(generated(SPRITE, 16), { palette: PALETTE, key: MAGENTA, cell: 8 });
    expect([s!.image.width, s!.cell]).toEqual([12, 8]);
  });
});

describe('sprites', () => {
  it('keeps nearby parts together and orders sprites by rows', () => {
    const { image } = snap(generated(SPRITE, 4), {
      grid: gridForSize(generated(SPRITE, 4), 6, 6),
      palette: PALETTE,
      key: MAGENTA,
    });
    expect(sprites(image)).toHaveLength(1);
    expect(sprites(image, 0, 1)).toHaveLength(1);
  });
});
