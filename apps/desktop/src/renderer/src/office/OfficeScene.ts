// The Pixi scene of the office. React (OfficeView) feeds it the app state; it only shows that
// state and never drives agents (docs/DESIGN.md §12).
import 'pixi.js/unsafe-eval'; // the page CSP forbids eval; Pixi then needs this polyfill
import { Application, Container, Graphics, Sprite } from 'pixi.js';
import type { ActivityItem } from '../../../shared/api.ts';
import type { ArtPack } from './artPack.ts';
import { bubbleFor } from './bubbles.ts';
import { Camera } from './Camera.ts';
import { Character, type Presence } from './Character.ts';
import type { OfficeLayout } from './layout.ts';
import { buildPictureLayout } from './pictureOffice.ts';
import { loadPack, type PackTextures } from './textures.ts';

export const MANAGER_ID = 'manager';
/** Pointer travel (px) after which a press is a drag, not a click. */
const DRAG_PX = 4;

export interface OfficeSceneData {
  manager: { label: string; presence: Presence };
  /** `doneAt`: when its latest task ended well (it cheers once for each). */
  workers: Array<{ id: string; presence: Presence; doneAt?: number }>;
  activity: ActivityItem[];
  selectedId: string | null;
  /** `night` during an autonomous run, `nap` while it waits for the usage limit. */
  mode?: 'day' | 'night' | 'nap';
}

const DARKNESS = { day: 0, night: 0.32, nap: 0.5 } as const;

/** A stable small number for a string, to pick a character look. */
function hash(s: string): number {
  let h = 0;
  for (const ch of s) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return h;
}

export class OfficeScene {
  private readonly app = new Application();
  private readonly world = new Container();
  private readonly floor = new Container();
  private readonly actors = new Container();
  private readonly bubbles = new Container();
  /** Dims the room at night; characters' bubbles stay bright above it. */
  private readonly shade = new Graphics();
  private mode: NonNullable<OfficeSceneData['mode']> = 'day';
  private readonly camera = new Camera(this.world);
  private tex: PackTextures | null = null;
  private layout: OfficeLayout | null = null;
  /** Per worker: the end of the latest task that went well, as last seen. */
  private readonly doneSeen = new Map<string, number>();
  private manager: Character | null = null;
  private readonly workers = new Map<string, Character>();
  /** Worker id → desk index; kept while it walks out. */
  private readonly deskOf = new Map<string, number>();
  private lastActivity: number | null = null;
  private data: OfficeSceneData | null = null;
  private ready = false;
  private destroyed = false;
  private dragged = false;
  private observer: ResizeObserver | null = null;
  private readonly cleanup: Array<() => void> = [];

  constructor(
    private readonly host: HTMLElement,
    private readonly pack: ArtPack,
    private readonly onSelect: (id: string) => void,
  ) {
    void this.init();
  }

  private async init(): Promise<void> {
    const [tex] = await Promise.all([
      loadPack(this.pack),
      this.app.init({
        // Transparent: the stage behind it (CSS) shows around the room.
        backgroundAlpha: 0,
        antialias: false,
        resolution: window.devicePixelRatio || 1,
        autoDensity: true,
        width: this.host.clientWidth || 800,
        height: this.host.clientHeight || 400,
      }),
    ]);
    if (this.destroyed) {
      this.app.destroy(true, { children: true });
      return;
    }
    this.tex = tex;
    this.host.appendChild(this.app.canvas);
    this.actors.sortableChildren = true;
    this.shade.eventMode = 'none';
    this.world.addChild(this.floor, this.actors, this.shade, this.bubbles);
    this.app.stage.addChild(this.world);
    this.bindPointer(this.app.canvas);
    this.observer = new ResizeObserver(() => this.resize());
    this.observer.observe(this.host);
    this.resize();
    this.app.ticker.add((t) => this.tick(Math.min(t.deltaMS / 1000, 0.1)));
    this.ready = true;
    if (this.data) this.setData(this.data);
  }

  setData(d: OfficeSceneData): void {
    this.data = d;
    if (!this.ready || !this.tex) return;

    // The office has a fixed floor plan: six desks, and places to stand for more people.
    if (!this.layout) this.relayout(buildPictureLayout());
    const layout = this.layout as OfficeLayout;

    this.manager ??= this.addCharacter(MANAGER_ID, d.manager.label, layout.manager, false, false, 0, true);
    this.manager.setLabel(d.manager.label);
    this.manager.setPresence(d.manager.presence);
    this.manager.setSelected(d.selectedId === MANAGER_ID);

    const present = new Set(d.workers.map((w) => w.id));
    for (const [id, c] of this.workers) if (!present.has(id)) c.leave();
    for (const w of d.workers) {
      let c = this.workers.get(w.id);
      if (!c || c.isLeaving) {
        if (c) this.remove(w.id);
        const desk = this.freeDesk();
        this.deskOf.set(w.id, desk);
        // Workers already there when the office opens are at their desks; new hires walk in.
        const enter = this.lastActivity !== null;
        c = this.addCharacter(
          w.id,
          w.id,
          layout.desks[desk] ?? layout.desks.at(-1)!,
          enter,
          true,
          // Look 0 is the manager's.
          1 + (hash(w.id) % (this.tex.characters.length - 1)),
        );
        this.workers.set(w.id, c);
      }
      c.setPresence(w.presence);
      c.setSelected(d.selectedId === w.id);
      // A task that ended well since the last look: a happy face (not for what was done before).
      const seen = this.doneSeen.get(w.id);
      if (w.doneAt !== undefined && seen !== undefined && w.doneAt > seen) c.celebrate();
      this.doneSeen.set(w.id, w.doneAt ?? seen ?? 0);
    }

    this.showActivity(d.activity);
    this.setMode(d.mode ?? 'day');
  }

  private setMode(mode: NonNullable<OfficeSceneData['mode']>): void {
    const changed = mode !== this.mode;
    this.mode = mode;
    if (changed) this.drawShade();
    const nap = mode === 'nap';
    this.manager?.setNap(nap);
    for (const c of this.workers.values()) c.setNap(nap);
  }

  private drawShade(): void {
    const l = this.layout;
    this.shade.clear();
    const a = DARKNESS[this.mode];
    if (!l || a === 0) return;
    const { w, h } = this.mapSize();
    this.shade.rect(0, 0, w, h).fill({ color: 0x0b1030, alpha: a });
  }

  destroy(): void {
    this.destroyed = true;
    this.observer?.disconnect();
    for (const f of this.cleanup) f();
    if (this.ready) this.app.destroy(true, { children: true });
  }

  /** New activity since the last update → speech bubbles. Old items are not replayed. */
  private showActivity(items: ActivityItem[]): void {
    const last = items.at(-1)?.id ?? 0;
    if (this.lastActivity === null) {
      this.lastActivity = last;
      return;
    }
    for (const item of items) {
      if (item.id <= this.lastActivity) continue;
      const who = item.agentId === MANAGER_ID ? this.manager : this.workers.get(item.agentId);
      const text = bubbleFor(item);
      if (who && text) who.say(text);
    }
    this.lastActivity = Math.max(this.lastActivity, last);
  }

  private freeDesk(): number {
    const taken = new Set(this.deskOf.values());
    let i = 0;
    while (taken.has(i)) i++;
    return i;
  }

  private addCharacter(
    id: string,
    label: string,
    desk: OfficeLayout['manager'],
    enter: boolean,
    wanders: boolean,
    look: number,
    isManager = false,
  ): Character {
    const tex = this.tex as PackTextures;
    const art = tex.characters[look % tex.characters.length];
    if (!art) throw new Error('The art pack has no characters.');
    const c = new Character({
      id,
      label,
      art,
      emotes: tex.emotes,
      ...(isManager ? { alwaysLabel: true, thinks: true } : {}),
      layout: this.layout as OfficeLayout,
      desk,
      tile: this.layout?.tile ?? 8,
      seatOffset: tex.pack.seatOffset,
      enter,
      wanders,
      onSelect: (who) => {
        if (!this.dragged) this.onSelect(who);
      },
    });
    this.actors.addChild(c.container);
    this.bubbles.addChild(c.bubble.container);
    return c;
  }

  private remove(id: string): void {
    this.workers.get(id)?.destroy();
    this.workers.delete(id);
    this.deskOf.delete(id);
  }

  private tick(dt: number): void {
    this.manager?.tick(dt);
    for (const [id, c] of this.workers) {
      c.tick(dt);
      if (c.isGone) this.remove(id);
    }
    this.placeBubbles();
  }

  /** What floats over the office (HUD, cards, windows), relative to the canvas; refreshed now and then. */
  private covers: Array<{ x: number; y: number; w: number; h: number }> = [];
  private coversAt = 0;

  /** A bubble that something on screen would cover goes under its speaker instead. */
  private placeBubbles(): void {
    const speakers = [this.manager, ...this.workers.values()].filter((c): c is Character => !!c?.speech);
    if (speakers.length === 0) return;
    const now = performance.now();
    if (now - this.coversAt > 250) {
      this.coversAt = now;
      const base = this.host.getBoundingClientRect();
      const game = this.host.parentElement;
      this.covers = game
        ? [
            ...game.querySelectorAll(
              '.hud, .run-strip > *, .quests > *, .window, .talk.open, .toolbar, .agent-card',
            ),
          ]
            .map((e) => e.getBoundingClientRect())
            .filter((r) => r.width > 0 && r.height > 0)
            .map((r) => ({ x: r.left - base.left, y: r.top - base.top, w: r.width, h: r.height }))
        : [];
    }
    const z = this.world.scale.x;
    for (const c of speakers) {
      const b = c.speech!;
      const tip = this.world.toGlobal(c.speechTip());
      const w = b.width * z;
      const h = (b.height + 3) * z;
      const over = { x: tip.x - w / 2, y: tip.y - h, w, h };
      const covered =
        over.y < 0 ||
        this.covers.some(
          (r) => over.x < r.x + r.w && r.x < over.x + over.w && over.y < r.y + r.h && r.y < over.y + over.h,
        );
      c.setSpeakBelow(covered);
    }
  }

  private relayout(layout: OfficeLayout): void {
    this.layout = layout;
    this.drawRoom();
    this.manager?.relayout(layout, layout.manager);
    for (const [id, c] of this.workers) {
      const desk = layout.desks[this.deskOf.get(id) ?? 0];
      if (desk) c.relayout(layout, desk);
    }
    const { w, h } = this.mapSize();
    this.camera.setMap(w, h, 0);
    this.drawShade();
  }

  /** The office's size in pixels: its picture's. */
  private mapSize(): { w: number; h: number } {
    return { w: this.pack.picture.width, h: this.pack.picture.height };
  }

  /** The office is one picture (the art pack's), under everyone. */
  private drawRoom(): void {
    const tex = this.tex as PackTextures;
    for (const child of this.floor.removeChildren()) child.destroy();
    const pic = this.pack.picture;
    const s = new Sprite(tex.sheet(pic.sheet));
    s.scale.set(pic.scale);
    s.position.set(pic.x, pic.y);
    this.floor.addChild(s);
  }

  private resize(): void {
    const w = this.host.clientWidth;
    const h = this.host.clientHeight;
    if (!w || !h) return;
    this.app.renderer.resize(w, h);
    this.camera.setView(w, h);
  }

  private bindPointer(canvas: HTMLCanvasElement): void {
    const wheel = (e: WheelEvent) => {
      e.preventDefault();
      const r = canvas.getBoundingClientRect();
      this.camera.zoomAt(Math.exp(-e.deltaY * 0.002), e.clientX - r.left, e.clientY - r.top);
    };
    let last: { x: number; y: number } | null = null;
    let travel = 0;
    const down = (e: PointerEvent) => {
      last = { x: e.clientX, y: e.clientY };
      travel = 0;
      this.dragged = false;
    };
    const move = (e: PointerEvent) => {
      if (!last || !(e.buttons & 1)) return;
      const dx = e.clientX - last.x;
      const dy = e.clientY - last.y;
      travel += Math.hypot(dx, dy);
      last = { x: e.clientX, y: e.clientY };
      if (travel < DRAG_PX) return;
      this.dragged = true;
      this.camera.panBy(dx, dy);
    };
    const up = () => {
      last = null;
    };
    const dbl = () => this.camera.fit();
    canvas.addEventListener('wheel', wheel, { passive: false });
    canvas.addEventListener('pointerdown', down);
    canvas.addEventListener('dblclick', dbl);
    // On window, so a drag keeps going when the pointer leaves the canvas.
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
    this.cleanup.push(
      () => window.removeEventListener('pointermove', move),
      () => window.removeEventListener('pointerup', up),
    );
  }
}
