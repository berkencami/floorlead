import { describe, expect, it } from 'vitest';
import { preparePicture } from '../src/picture.ts';

describe('preparePicture', () => {
  it('crops to the scene, a little inside its edge, and leaves no magenta', () => {
    // A 100×80 brown scene on a 140×120 magenta canvas, with a blended fringe around it.
    const W = 140;
    const H = 120;
    const data = new Uint8Array(W * H * 4);
    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) {
        const inside = x >= 20 && x < 120 && y >= 20 && y < 100;
        const edge = inside && (x === 20 || x === 119 || y === 20 || y === 99);
        const c = !inside ? [255, 0, 255] : edge ? [200, 40, 160] : [110, 74, 69];
        data.set([...c, 255], (y * W + x) * 4);
      }
    }
    const out = preparePicture({ width: W, height: H, data });
    expect([out.width, out.height]).toEqual([100 - 12, 80 - 12]);
    for (let i = 0; i < out.data.length; i += 4) {
      expect(out.data[i] === 255 && out.data[i + 1] === 0).toBe(false);
    }
  });
});
