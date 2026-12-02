// A speech bubble over a character: fades in, stays a few seconds, fades out.
import { Container, Graphics, Text } from 'pixi.js';

const PAD_X = 5;
const PAD_Y = 3;
/** Text is drawn at 3× and scaled down, so it stays sharp when the camera zooms in. */
const SCALE = 1 / 3;
const WRAP = 130;
const FADE_S = 0.2;

export class Bubble {
  readonly container = new Container();
  private readonly bg = new Graphics();
  private readonly label: Text;
  private left = 0;
  private w = 0;
  private h = 0;
  /** Under the character instead of over it (when something covers the space above). */
  private below = false;

  constructor() {
    this.label = new Text({
      text: '',
      style: {
        fontFamily: '"Pixelify Sans", system-ui, "Segoe UI", "Segoe UI Emoji", sans-serif',
        fontSize: 27,
        fill: '#2b1d23',
        wordWrap: true,
        wordWrapWidth: WRAP / SCALE,
        breakWords: true,
      },
    });
    this.label.scale.set(SCALE);
    this.label.position.set(PAD_X, PAD_Y);
    this.container.addChild(this.bg, this.label);
    this.container.eventMode = 'none';
    this.container.visible = false;
  }

  show(text: string, seconds = 3.5): void {
    this.label.text = text;
    this.w = Math.ceil(this.label.width + PAD_X * 2);
    this.h = Math.ceil(this.label.height + PAD_Y * 2);
    this.draw();
    this.left = seconds;
    this.container.visible = true;
  }

  hide(): void {
    this.left = 0;
    this.container.visible = false;
  }

  /** The tail points down to the speaker, or up when the bubble is under them. */
  private draw(): void {
    const { w, h } = this;
    const tail = this.below
      ? [w / 2 - 3, 0, w / 2 + 3, 0, w / 2, -3]
      : [w / 2 - 3, h, w / 2 + 3, h, w / 2, h + 3];
    this.bg
      .clear()
      .roundRect(0, 0, w, h, 3)
      .fill(0xfff7e6)
      .stroke({ color: 0x2b1d23, width: 1 })
      .poly(tail)
      .fill(0xfff7e6);
  }

  /** Puts the bubble's tip at (x, y), in world pixels: over that point, or under `under`. */
  moveTo(x: number, y: number, under?: number): void {
    const below = under !== undefined;
    if (below !== this.below) {
      this.below = below;
      if (this.container.visible) this.draw();
    }
    this.container.position.set(Math.round(x - this.w / 2), Math.round(below ? under + 3 : y - this.h - 3));
  }

  tick(dt: number): void {
    if (!this.container.visible) return;
    this.left -= dt;
    if (this.left <= 0) this.hide();
    else this.container.alpha = Math.min(1, this.left / FADE_S);
  }
}
