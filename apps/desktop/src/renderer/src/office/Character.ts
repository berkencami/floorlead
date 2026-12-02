// One agent in the office. Working or waiting for the user: sits at its desk. Idle: sits, and now
// and then gets up for a coffee in the lounge. Hired: walks in through the door. Dismissed: walks
// out through it and fades away.
import { AnimatedSprite, Container, Graphics, Rectangle, Sprite, Text, type Texture } from 'pixi.js';
import type { Dir } from './artPack.ts';
import { Bubble } from './Bubble.ts';
import { findPath, walkableTiles, type Desk, type OfficeLayout, type Tile } from './layout.ts';
import type { CharacterTextures, Emote } from './textures.ts';

/** What the agent is up to, as far as the office shows it. */
/** `blocked`: its last task failed; it stays at its desk until it gets another. */
export type Presence = 'working' | 'waiting' | 'idle' | 'away' | 'blocked';

const SPEED = 48; // px per second
const HEAD = 30;
const REST_S = [15, 40] as const;
const BREAK_S = [8, 18] as const;
const FADE_S = 0.5;
const between = ([a, b]: readonly [number, number]) => a + Math.random() * (b - a);

type Goal = 'desk' | 'break' | 'door';
type Mode = 'walking' | 'seated' | 'standing' | 'fading' | 'gone';

export interface CharacterOptions {
  id: string;
  label: string;
  art: CharacterTextures;
  emotes: Record<Emote, Texture>;
  /** Always shows its name (the manager); others show it when it helps (see `showLabel`). */
  alwaysLabel?: boolean;
  /** Shows that it is thinking while it works (the manager: workers' work shows at their desks). */
  thinks?: boolean;
  layout: OfficeLayout;
  desk: Desk;
  tile: number;
  seatOffset: { x: number; y: number };
  /** Starts at the door and walks in, or starts seated. */
  enter: boolean;
  /** Takes breaks in the lounge when idle. */
  wanders: boolean;
  onSelect: (id: string) => void;
}

export class Character {
  readonly id: string;
  readonly container = new Container();
  readonly bubble = new Bubble();
  private readonly sprite: AnimatedSprite;
  private readonly shadow = new Graphics();
  private readonly ring = new Graphics();
  /** Hides the lower body behind a chair's back (picture offices). */
  private readonly clip = new Graphics();
  private readonly label: Text;
  private readonly marker = new Sprite();
  /** An emote shown for a moment (a task done), and for how much longer. */
  private flash: { emote: Emote; left: number } | null = null;
  private hovered = false;
  private selected = false;
  private layout: OfficeLayout;
  private desk: Desk;
  private tile: Tile;
  private px = 0;
  private py = 0;
  private path: Tile[] = [];
  private goal: Goal = 'desk';
  private mode: Mode = 'standing';
  private dir: Dir = 'down';
  private presence: Presence = 'idle';
  private restIn = between(REST_S);
  private breakLeft = 0;
  private fade = 0;
  private napping = false;
  /** Something on screen covers the space over this character: speak under it. */
  private speakBelow = false;
  private clock = 0;

  constructor(private readonly o: CharacterOptions) {
    this.id = o.id;
    this.layout = o.layout;
    this.desk = o.desk;
    this.tile = o.enter ? { ...o.layout.door } : { ...o.desk.seat };
    this.place();

    this.shadow.ellipse(0, -1, 6, 2.5).fill({ color: 0x000000, alpha: 0.25 });
    this.ring.ellipse(0, -1, 9, 3.5).stroke({ color: 0xf4d35e, width: 1.5 });
    this.ring.visible = false;
    this.sprite = new AnimatedSprite(o.art.idle.down);
    this.sprite.anchor.set(0.5, 1);
    this.label = new Text({
      text: o.label,
      style: {
        fontFamily: 'system-ui, "Segoe UI", sans-serif',
        fontSize: 18,
        fontWeight: '600',
        fill: '#fffdf5',
        stroke: { color: '#1a1320', width: 5 },
      },
    });
    this.label.scale.set(1 / 3);
    this.label.anchor.set(0.5, 0);
    // The emotes are drawn at twice the characters' pixel size: half scale keeps them in step.
    this.marker.scale.set(1 / 2);
    this.marker.anchor.set(0.5, 1);
    this.marker.visible = false;

    this.container.addChild(this.shadow, this.ring, this.sprite, this.clip, this.label, this.marker);
    this.container.eventMode = 'static';
    this.container.cursor = 'pointer';
    this.container.hitArea = new Rectangle(-9, -34, 26, 46);
    this.container.on('pointertap', () => o.onSelect(o.id));
    this.container.on('pointerover', () => {
      this.hovered = true;
      this.showLabel();
    });
    this.container.on('pointerout', () => {
      this.hovered = false;
      this.showLabel();
    });

    if (o.enter) this.walkTo(o.desk.seat, 'desk');
    else this.arrive();
    this.sync();
  }

  get isGone(): boolean {
    return this.mode === 'gone';
  }

  get isLeaving(): boolean {
    return this.goal === 'door';
  }

  setLabel(text: string): void {
    if (this.label.text !== text) this.label.text = text;
  }

  /** Where the bubble goes; the scene decides, as it knows what covers the office. */
  setSpeakBelow(on: boolean): void {
    this.speakBelow = on;
  }

  /** Where the bubble's tail points when it is over the head, in world pixels. */
  speechTip(): { x: number; y: number } {
    const seated = this.mode === 'seated' && !this.desk.sit;
    return {
      x: this.container.x + (seated ? this.o.seatOffset.x : 0),
      // Over the emote when one shows, so the two never overlap.
      y: this.container.y + this.headY() - 6 - (this.marker.visible ? this.marker.height + 2 : 0),
    };
  }

  /** The bubble, when it shows: what the scene checks against what covers the office. */
  get speech(): Container | null {
    return this.bubble.container.visible ? this.bubble.container : null;
  }

  setSelected(on: boolean): void {
    this.ring.visible = on;
    this.selected = on;
    this.showLabel();
  }

  /**
   * Names crowd a full office: a worker at its desk shows its name only when pointed at or
   * selected (the Team window lists everyone); on the move, it always does.
   */
  private showLabel(): void {
    this.label.visible =
      this.o.alwaysLabel === true || this.hovered || this.selected || this.mode !== 'seated';
  }

  /** A task just ended well: a happy face for a moment. */
  celebrate(): void {
    if (this.goal === 'door') return;
    this.flash = { emote: 'happy', left: 3.5 };
    this.showMarker();
  }

  say(text: string): void {
    this.bubble.show(text);
  }

  /** Everybody naps at their desk while a run waits for the usage limit to reset. */
  setNap(on: boolean): void {
    if (on === this.napping) return;
    this.napping = on;
    this.showMarker();
    if (on && this.goal === 'break') this.walkTo(this.desk.seat, 'desk');
  }

  /** The emote over its head: what it needs or how it is, or nothing. */
  private emote(): Emote | null {
    const p = this.presence;
    if (this.goal === 'door') return null;
    if (p === 'waiting') return 'attention';
    if (this.napping || p === 'away') return 'sleep';
    if (this.flash) return this.flash.emote;
    if (p === 'blocked') return 'blocked';
    if (p === 'working' && this.o.thinks) return 'thinking';
    return null;
  }

  private showMarker(): void {
    const e = this.emote();
    this.marker.visible = e !== null;
    if (e) this.marker.texture = this.o.emotes[e];
    // The bubble moves up over it, or back down.
    this.sync();
  }

  setPresence(p: Presence): void {
    if (p === this.presence) return;
    this.presence = p;
    this.showMarker();
    this.container.alpha = p === 'away' ? 0.55 : 1;
    if (this.goal === 'door') return;
    if (p !== 'idle' && this.goal !== 'desk') this.walkTo(this.desk.seat, 'desk');
    if (p === 'idle') this.restIn = between(REST_S);
    this.pose();
  }

  /** Walks out through the door; `isGone` turns true once it has faded away. */
  leave(): void {
    if (this.goal === 'door') return;
    this.flash = null;
    this.showMarker();
    this.walkTo(this.layout.door, 'door');
  }

  /** The floor plan changed (the office grew): sit down at the desk on the new plan. */
  relayout(layout: OfficeLayout, desk: Desk): void {
    this.layout = layout;
    this.desk = desk;
    if (this.goal === 'door') {
      this.mode = 'gone';
      return;
    }
    this.tile = { ...desk.seat };
    this.path = [];
    this.goal = 'desk';
    this.place();
    this.arrive();
  }

  tick(dt: number): void {
    this.clock += dt;
    this.bubble.tick(dt);
    if (this.mode === 'gone') return;
    this.marker.y = this.headY() + Math.sin(this.clock * 5) * 1.2;
    if (this.flash) {
      this.flash.left -= dt;
      if (this.flash.left <= 0) {
        this.flash = null;
        this.showMarker();
      }
    }

    if (this.mode === 'fading') {
      this.fade += dt;
      this.container.alpha = Math.max(0, 1 - this.fade / FADE_S);
      if (this.fade >= FADE_S) this.mode = 'gone';
    } else if (this.mode === 'walking') {
      this.step(dt);
    } else if (this.o.wanders && this.presence === 'idle' && !this.napping) {
      if (this.goal === 'break') {
        this.breakLeft -= dt;
        if (this.breakLeft <= 0) this.walkTo(this.desk.seat, 'desk');
      } else {
        this.restIn -= dt;
        if (this.restIn <= 0) this.takeBreak();
      }
    }
    this.sync();
  }

  destroy(): void {
    this.bubble.container.destroy({ children: true });
    this.container.destroy({ children: true });
  }

  private takeBreak(): void {
    this.restIn = between(REST_S);
    const spots = walkableTiles(this.layout, this.layout.lounge);
    const spot = spots[Math.floor(Math.random() * spots.length)];
    if (!spot) return;
    this.breakLeft = between(BREAK_S);
    this.walkTo(spot, 'break');
  }

  private walkTo(tile: Tile, goal: Goal): void {
    this.goal = goal;
    const path = findPath(this.layout, this.tile, tile);
    if (path === null) {
      // Unreachable: should not happen, but never get stuck.
      this.tile = { ...tile };
      this.place();
      this.path = [];
      this.arrive();
      return;
    }
    this.path = path;
    if (path.length === 0) this.arrive();
    else {
      this.mode = 'walking';
      this.pose();
    }
  }

  private step(dt: number): void {
    const next = this.path[0];
    if (!next) return this.arrive();
    const tx = next.x * this.o.tile + this.o.tile / 2;
    const ty = (next.y + 1) * this.o.tile;
    const dx = tx - this.px;
    const dy = ty - this.py;
    const dist = Math.hypot(dx, dy);
    const dir: Dir = Math.abs(dx) > Math.abs(dy) ? (dx > 0 ? 'right' : 'left') : dy > 0 ? 'down' : 'up';
    if (dir !== this.dir && dist > 0) {
      this.dir = dir;
      this.pose();
    }
    const move = SPEED * dt;
    if (dist <= move) {
      this.px = tx;
      this.py = ty;
      this.tile = next;
      this.path.shift();
      if (this.path.length === 0) this.arrive();
    } else {
      this.px += (dx / dist) * move;
      this.py += (dy / dist) * move;
    }
  }

  private arrive(): void {
    const atSeat = this.tile.x === this.desk.seat.x && this.tile.y === this.desk.seat.y;
    if (this.goal === 'door') {
      this.mode = 'fading';
      this.fade = 0;
    } else if (this.goal === 'desk' && atSeat && !this.desk.stand) {
      this.mode = 'seated';
      this.restIn = between(REST_S);
      // In a picture office the chair is part of the picture: sit exactly on it.
      if (this.desk.sit) {
        this.px = this.desk.sit.x;
        this.py = this.desk.sit.y;
      }
    } else {
      this.mode = 'standing';
      this.dir = 'down';
      if (this.goal === 'break') this.say('☕');
    }
    this.pose();
  }

  private headY(): number {
    return (this.mode === 'seated' && !this.desk.sit ? this.o.seatOffset.y : 0) - HEAD;
  }

  private pose(): void {
    const seated = this.mode === 'seated';
    // Seated on a chair of a picture office: seen from behind, cut off by the chair's back.
    const sit = seated ? this.desk.sit : undefined;
    const ox = seated && !sit ? this.o.seatOffset.x : 0;
    const oy = seated && !sit ? this.o.seatOffset.y : 0;
    this.sprite.position.set(ox, oy);
    this.shadow.visible = !seated;
    this.ring.x = ox;
    // Seated, the name sits under the desk like a name plate (over the chair in a picture).
    this.label.position.set(ox, sit ? 1 : seated ? 2 * this.o.tile + 1 : 1);
    this.marker.position.set(ox, this.headY());
    this.showLabel();
    if (sit) {
      this.clip
        .clear()
        .rect(-16, -40, 32, 40 + (sit.clip - sit.y))
        .fill(0xffffff);
      this.sprite.mask = this.clip;
    } else {
      this.sprite.mask = null;
      this.clip.clear();
    }

    const play = (frames: Texture[], speed: number, animate: boolean) => {
      if (this.sprite.textures !== frames) this.sprite.textures = frames;
      this.sprite.animationSpeed = speed;
      if (animate) {
        if (!this.sprite.playing) this.sprite.play();
      } else this.sprite.gotoAndStop(0);
    };
    if (this.mode === 'walking') play(this.o.art.walk[this.dir], 0.18, true);
    else if (sit) play(this.o.art.idle.up, 0.06, true);
    else if (seated) play(this.o.art.sit, 0.12, this.presence === 'working');
    else play(this.o.art.idle[this.dir], 0.1, true);
  }

  private place(): void {
    this.px = this.tile.x * this.o.tile + this.o.tile / 2;
    this.py = (this.tile.y + 1) * this.o.tile;
  }

  private sync(): void {
    this.container.position.set(Math.round(this.px), Math.round(this.py));
    const seated = this.mode === 'seated' && !this.desk.sit;
    this.container.zIndex = this.py + (seated ? this.o.seatOffset.y : 0) + 0.5;
    const tip = this.speechTip();
    this.bubble.moveTo(tip.x, tip.y, this.speakBelow ? this.container.y + 8 : undefined);
  }
}
