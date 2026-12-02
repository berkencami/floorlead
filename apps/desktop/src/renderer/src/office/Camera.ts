// Fits the office into the view; at large zooms, whole-number steps keep the pixels square.
// The wheel zooms around the cursor, dragging pans, and fit() shows everything again.
import type { Container } from 'pixi.js';

const MAX_ZOOM = 8;
/** How much past "everything fits" the view may zoom to fill the stage: about the outer wall. */
const MAX_TRIM = 1.08;

export class Camera {
  private view = { w: 1, h: 1 };
  private map = { w: 1, h: 1 };
  private zoom = 1;
  /** World point at the centre of the view. */
  private center = { x: 0, y: 0 };
  private fitted = true;
  private border = 0;

  constructor(private readonly world: Container) {}

  setView(w: number, h: number): void {
    this.view = { w, h };
    if (this.fitted) this.fit();
    else this.apply();
  }

  /** The map's size; `border` is an outer frame (sides and bottom) the fit leaves off screen. */
  setMap(w: number, h: number, border = 0): void {
    this.map = { w, h };
    this.border = border;
    if (this.fitted) this.fit();
    else this.apply();
  }

  private fitZoom(): number {
    const w = this.map.w - 2 * this.border;
    const h = this.map.h - this.border;
    const contain = Math.min(this.view.w / w, this.view.h / h);
    const cover = Math.max(this.view.w / w, this.view.h / h);
    // Fill the view when that only trims the edges of the room (the outer wall and a little
    // floor); show the whole room, with a margin, when filling would cut too much off.
    const z = cover / contain <= MAX_TRIM ? cover : contain;
    // Large zooms snap to whole numbers (square pixels); small ones fill the view instead.
    return z >= 3 ? Math.floor(z) : z;
  }

  fit(): void {
    this.fitted = true;
    this.zoom = this.fitZoom();
    this.center = { x: this.map.w / 2, y: (this.map.h - this.border) / 2 };
    this.apply();
  }

  zoomAt(factor: number, sx: number, sy: number): void {
    const min = this.fitZoom();
    const zoom = Math.min(MAX_ZOOM, Math.max(min, this.zoom * factor));
    // Keep the world point under the cursor where it is.
    const wx = (sx - this.world.x) / this.zoom;
    const wy = (sy - this.world.y) / this.zoom;
    this.zoom = zoom;
    this.center = { x: wx - (sx - this.view.w / 2) / zoom, y: wy - (sy - this.view.h / 2) / zoom };
    this.fitted = zoom <= min;
    if (this.fitted) this.fit();
    else this.apply();
  }

  panBy(dx: number, dy: number): void {
    this.fitted = false;
    this.center = { x: this.center.x - dx / this.zoom, y: this.center.y - dy / this.zoom };
    this.apply();
  }

  private apply(): void {
    const z = this.zoom;
    const axis = (view: number, map: number, center: number) => {
      const scaled = map * z;
      if (scaled <= view) return Math.round((view - scaled) / 2);
      return Math.round(Math.min(0, Math.max(view - scaled, view / 2 - center * z)));
    };
    this.world.scale.set(z);
    this.world.position.set(
      axis(this.view.w, this.map.w, this.center.x),
      axis(this.view.h, this.map.h, this.center.y),
    );
    // Keep the centre consistent with the clamped position.
    this.center = { x: (this.view.w / 2 - this.world.x) / z, y: (this.view.h / 2 - this.world.y) / z };
  }
}
