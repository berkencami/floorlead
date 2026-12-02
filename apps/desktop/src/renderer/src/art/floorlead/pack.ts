// Floorlead's own art (art/README.md): the office as one picture, the manager and four office workers, drawn
// for Floorlead with an image model from the prompts in art/.
import type { ArtPack, CharacterArt, Dir, Strip } from '../../office/artPack.ts';
import officeUrl from './office-v3.png';

const sheetUrls = import.meta.glob<string>('./characters/*.png', {
  eager: true,
  query: '?url',
  import: 'default',
});

/** The manager first, then the workers, by their look. */
const LOOKS = ['boss', 'brown', 'red', 'blond', 'navy'] as const;
const W = 16;
const H = 32;

function character(look: string): { art: CharacterArt; sheets: Record<string, string> } {
  const sheet = (kind: string) => `${look}_${kind}`;
  const url = (kind: string) => {
    const u = sheetUrls[`./characters/${sheet(kind)}.png`];
    if (!u) throw new Error(`Floorlead art: missing ${sheet(kind)}`);
    return u;
  };
  // Idle and walk sheets: 24 frames of 16×32, six per direction in the order right, up, left, down.
  const byDir = (kind: string): Record<Dir, Strip> => {
    const strip = (i: number): Strip => ({
      sheet: sheet(kind),
      x: i * 6 * W,
      y: 0,
      frameW: W,
      frameH: H,
      count: 6,
    });
    return { right: strip(0), up: strip(1), left: strip(2), down: strip(3) };
  };
  return {
    art: {
      id: look,
      idle: byDir('idle'),
      walk: byDir('walk'),
      sit: { sheet: sheet('sit'), x: 0, y: 0, frameW: W, frameH: H, count: 6 },
    },
    sheets: Object.fromEntries(['idle', 'walk', 'sit'].map((k) => [sheet(k), url(k)])),
  };
}

const characters = LOOKS.map(character);

export const floorleadPack: ArtPack = {
  id: 'floorlead',
  credit: 'Art: Floorlead',
  sheets: Object.assign({ office: officeUrl }, ...characters.map((c) => c.sheets)),
  // The office (pnpm art:picture): 4 picture pixels make one pixel of the floor plan; the crop left 6
  // picture pixels off each side.
  picture: { sheet: 'office', width: 360, height: 234, scale: 0.25, x: 1.5, y: 1.5 },
  characters: characters.map((c) => c.art),
  seatOffset: { x: 8, y: 7 },
};
