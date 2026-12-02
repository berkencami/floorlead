// The office's floor plan, as the scene and the characters use it: where people can walk, the
// desks they sit at, the door and the lounge. The plan of Floorlead's office picture is in
// pictureOffice.ts. Pure (no Pixi) so it is unit-tested: see test/office/.

export interface Tile {
  x: number;
  y: number;
}

/** Inclusive tile rectangle. */
export interface Rect {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

/**
 * How someone sits at a desk in the picture (pixels): feet at (x, y), and hidden below `clip` by
 * the back of the chair, so a person seen from behind shows over it.
 */
export interface SitPose {
  x: number;
  y: number;
  clip: number;
}

/** A desk: people walk to its seat tile and sit there. */
export interface Desk {
  seat: Tile;
  /** How its owner sits there (seen from behind). */
  sit?: SitPose;
  /** No chair here: its owner stands (people beyond the desks). */
  stand?: boolean;
}

export interface OfficeLayout {
  /** Size in tiles. */
  width: number;
  height: number;
  /** Pixels per tile. */
  tile: number;
  /** The lounge (idle workers take breaks there). */
  lounge: Rect;
  manager: Desk;
  desks: Desk[];
  /** Where people appear when hired and vanish when dismissed. */
  door: Tile;
  isWalkable(x: number, y: number): boolean;
}

/** All walkable tiles of a rectangle. */
export function walkableTiles(l: OfficeLayout, r: Rect): Tile[] {
  const out: Tile[] = [];
  for (let y = r.y0; y <= r.y1; y++)
    for (let x = r.x0; x <= r.x1; x++) if (l.isWalkable(x, y)) out.push({ x, y });
  return out;
}

/** Breadth-first shortest path over walkable tiles, excluding `from`; null if unreachable. */
export function findPath(l: OfficeLayout, from: Tile, to: Tile): Tile[] | null {
  if (from.x === to.x && from.y === to.y) return [];
  if (!l.isWalkable(to.x, to.y)) return null;
  const key = (t: Tile) => t.y * l.width + t.x;
  const cameFrom = new Map<number, Tile | null>([[key(from), null]]);
  const queue: Tile[] = [from];
  for (let head = 0; head < queue.length; head++) {
    const cur = queue[head] as Tile;
    for (const [dx, dy] of [
      [1, 0],
      [-1, 0],
      [0, 1],
      [0, -1],
    ] as const) {
      const next = { x: cur.x + dx, y: cur.y + dy };
      if (cameFrom.has(key(next)) || !l.isWalkable(next.x, next.y)) continue;
      cameFrom.set(key(next), cur);
      if (next.x === to.x && next.y === to.y) {
        const path: Tile[] = [];
        for (let t: Tile | null | undefined = next; t && key(t) !== key(from); t = cameFrom.get(key(t))) {
          path.unshift(t);
        }
        return path;
      }
      queue.push(next);
    }
  }
  return null;
}
