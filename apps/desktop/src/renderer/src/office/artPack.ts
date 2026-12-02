// The contract between the office scene and its art (docs/DESIGN.md §12): the office as one picture
// and the characters' animation strips. Swapping the art means writing another pack, not changing
// the scene. Pure data and types: no Pixi, so the floor plan can be unit-tested.

export type Dir = 'right' | 'up' | 'left' | 'down';
export const DIRS: readonly Dir[] = ['right', 'up', 'left', 'down'];

/** Animation frames laid out left to right on one row of a sheet, in pixels. */
export interface Strip {
  sheet: string;
  x: number;
  y: number;
  frameW: number;
  frameH: number;
  count: number;
}

/** One character. Frames are anchored at the bottom centre (the feet). */
export interface CharacterArt {
  id: string;
  idle: Record<Dir, Strip>;
  walk: Record<Dir, Strip>;
  /** Seated at a desk. */
  sit: Strip;
}

export interface ArtPack {
  id: string;
  /** Shown in the app's credits. */
  credit: string;
  /** Sheet name → image URL. */
  sheets: Record<string, string>;
  /**
   * The whole office as one picture: a sheet of this pack, drawn at `scale` with its top-left
   * corner at (x, y), over a map of `width` × `height` pixels (the floor plan's pixels, see
   * pictureOffice.ts). A picture drawn at a higher resolution than the characters keeps its detail
   * this way (scaled smoothly).
   */
  picture: { sheet: string; width: number; height: number; scale: number; x: number; y: number };
  characters: CharacterArt[];
  /** Where a seated character's feet go on a seat without a pose of its own, in pixels. */
  seatOffset: { x: number; y: number };
}
