// Turns an art pack into Pixi textures.
import { Assets, Rectangle, Texture } from 'pixi.js';
import { DIRS, type ArtPack, type CharacterArt, type Dir, type Strip } from './artPack.ts';
import attentionUrl from '../assets/ui/emote-attention.png';
import blockedUrl from '../assets/ui/emote-blocked.png';
import happyUrl from '../assets/ui/emote-happy.png';
import questionUrl from '../assets/ui/emote-question.png';
import sleepUrl from '../assets/ui/emote-sleep.png';
import thinkingUrl from '../assets/ui/emote-thinking.png';

/** The UI kit's emotes, shown over a character's head. */
const EMOTE_URLS = {
  attention: attentionUrl,
  blocked: blockedUrl,
  happy: happyUrl,
  question: questionUrl,
  sleep: sleepUrl,
  thinking: thinkingUrl,
} as const;
export type Emote = keyof typeof EMOTE_URLS;

// Decode images with <img> on the page: the CSP allows neither blob: workers nor data: fetches.
Assets.setPreferences({ preferWorkers: false, preferCreateImageBitmap: false });

export interface CharacterTextures {
  idle: Record<Dir, Texture[]>;
  walk: Record<Dir, Texture[]>;
  sit: Texture[];
}

export interface PackTextures {
  pack: ArtPack;
  /** A whole sheet. */
  sheet(name: string): Texture;
  characters: CharacterTextures[];
  emotes: Record<Emote, Texture>;
}

export async function loadPack(pack: ArtPack): Promise<PackTextures> {
  const entries = await Promise.all(
    Object.entries(pack.sheets).map(async ([name, url]) => {
      const tex = await Assets.load<Texture>(url);
      tex.source.scaleMode = 'nearest';
      return [name, tex] as const;
    }),
  );
  const sheets = new Map(entries);
  const sheet = (name: string): Texture => {
    const t = sheets.get(name);
    if (!t) throw new Error(`Art pack ${pack.id}: no sheet "${name}"`);
    return t;
  };
  const cut = (name: string, x: number, y: number, w: number, h: number) =>
    new Texture({ source: sheet(name).source, frame: new Rectangle(x, y, w, h) });

  const strip = (s: Strip): Texture[] =>
    Array.from({ length: s.count }, (_, i) => cut(s.sheet, s.x + i * s.frameW, s.y, s.frameW, s.frameH));
  const byDir = (r: Record<Dir, Strip>) =>
    Object.fromEntries(DIRS.map((d) => [d, strip(r[d])])) as Record<Dir, Texture[]>;
  const character = (c: CharacterArt): CharacterTextures => ({
    idle: byDir(c.idle),
    walk: byDir(c.walk),
    sit: strip(c.sit),
  });

  // The picture of the office is scaled down smoothly; the characters stay pixel-sharp.
  sheet(pack.picture.sheet).source.scaleMode = 'linear';
  const emotes = Object.fromEntries(
    await Promise.all(
      Object.entries(EMOTE_URLS).map(async ([name, url]) => {
        const tex = await Assets.load<Texture>(url);
        tex.source.scaleMode = 'nearest';
        return [name, tex] as const;
      }),
    ),
  ) as Record<Emote, Texture>;
  return { pack, sheet, characters: pack.characters.map(character), emotes };
}
