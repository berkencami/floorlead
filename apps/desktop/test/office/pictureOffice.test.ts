import { describe, expect, it } from 'vitest';
import { findPath, walkableTiles } from '../../src/renderer/src/office/layout.ts';
import { buildPictureLayout, PICTURE } from '../../src/renderer/src/office/pictureOffice.ts';

describe('buildPictureLayout', () => {
  const l = buildPictureLayout();

  it('covers the picture on a grid of 8 px cells', () => {
    expect(l.tile).toBe(8);
    expect(l.width * 8).toBeGreaterThanOrEqual(PICTURE.width);
    expect(l.height * 8).toBeGreaterThanOrEqual(PICTURE.height);
  });

  it('has six desks with chairs, the manager’s, and places to stand for more people', () => {
    expect(l.desks.filter((d) => d.sit)).toHaveLength(6);
    expect(l.desks.filter((d) => d.stand).length).toBeGreaterThan(0);
    expect(l.manager.sit).toBeDefined();
    for (const d of [l.manager, ...l.desks]) {
      if (d.sit) expect(d.sit.clip).toBeLessThan(d.sit.y);
    }
  });

  it('reaches every seat and the lounge from the door', () => {
    expect(l.isWalkable(l.door.x, l.door.y)).toBe(true);
    for (const d of [l.manager, ...l.desks]) {
      expect(l.isWalkable(d.seat.x, d.seat.y), `seat ${d.seat.x},${d.seat.y}`).toBe(true);
      expect(findPath(l, l.door, d.seat), `path to ${d.seat.x},${d.seat.y}`).not.toBeNull();
    }
    const lounge = walkableTiles(l, l.lounge);
    expect(lounge.length).toBeGreaterThan(10);
    for (const t of lounge) expect(findPath(l, l.door, t), `lounge ${t.x},${t.y}`).not.toBeNull();
  });
});
