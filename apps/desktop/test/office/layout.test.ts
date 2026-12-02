import { describe, expect, it } from 'vitest';
import { findPath, walkableTiles } from '../../src/renderer/src/office/layout.ts';
import { buildPictureLayout } from '../../src/renderer/src/office/pictureOffice.ts';

const l = buildPictureLayout();

describe('findPath', () => {
  it('returns the steps after the start, ending at the goal, one tile apart', () => {
    const goal = l.desks[5]!.seat;
    const path = findPath(l, l.door, goal)!;
    expect(path.at(-1)).toEqual(goal);
    let prev = l.door;
    for (const t of path) {
      expect(Math.abs(t.x - prev.x) + Math.abs(t.y - prev.y)).toBe(1);
      expect(l.isWalkable(t.x, t.y)).toBe(true);
      prev = t;
    }
  });

  it('is empty for the same tile and null for a blocked goal', () => {
    expect(findPath(l, l.door, l.door)).toEqual([]);
    expect(findPath(l, l.door, { x: 0, y: 0 })).toBeNull();
  });
});

describe('walkableTiles', () => {
  it('lists only walkable tiles of a rectangle', () => {
    const tiles = walkableTiles(l, l.lounge);
    expect(tiles.length).toBeGreaterThan(0);
    for (const t of tiles) expect(l.isWalkable(t.x, t.y)).toBe(true);
  });
});
