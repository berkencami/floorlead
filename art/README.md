# Floorlead art

Floorlead's own pixel art: the UI kit, the office and its characters. New pieces are drawn (by
hand or with an image model), cleaned onto the palette and the pixel grid with `pnpm art:clean`,
and checked by eye before they go into the app.

## Style rules

These hold for every piece, so pieces drawn on different days still look like one set.

- **Palette**: only the 28 colours in [palette.hex](palette.hex). No other colour, no
  semi-transparent pixels.
- **Grid**: the office is built on 16 × 16 tiles. Small UI pieces and icons are 16 × 16; panels
  and props are multiples of 8.
- **Outlines**: 1 art pixel, ink `#2b1d23` (a dark plum brown), never black. Inner details use
  shadow `#4a3038`.
- **Corners**: rounded by a 1-pixel step (2 on large panels). No square corners on frames.
- **Light**: from the top left. Top and left edges get a 1-pixel highlight (`#fff7e6` on light
  surfaces), bottom and right edges a 1-pixel shade. No gradients and no dithering.
- **Fills**: warm and light. Panels are cream `#f6e3bd` or paper `#fff7e6`; wood `#c4925f` and
  `#9a6a52` for bars and frames. Saturated colours are for small accents only.
- **Status colours**: green `#5e9a5c` done or fine, gold `#f2c14e` needs you, red `#a8434b`
  error or limit, blue `#5b7fb8` working.
- **No text** in the art. Labels are drawn by the app.

### Palette

| Group      | Colours                                                                   |
| ---------- | ------------------------------------------------------------------------- |
| Ink, shade | `#2b1d23` ink, `#4a3038` shadow                                           |
| Wood, sand | `#6e4a45`, `#9a6a52`, `#c4925f`, `#e3bf8a`                                |
| Light      | `#f6e3bd` cream, `#fff7e6` paper                                          |
| Green      | `#3f6b4e`, `#5e9a5c`, `#9cc76b`                                           |
| Blue       | `#3b4f7a`, `#5b7fb8`, `#8fc1de`                                           |
| Red, pink  | `#a8434b`, `#e0716b`, `#f4a8a0`                                           |
| Gold       | `#d98e2b`, `#f2c14e`, `#fbe38a`                                           |
| Purple     | `#6b4f8a`, `#a58bc9`                                                      |
| Grey       | `#7a6e73`, `#b5aaa8` (warm greys: disabled things, metal, the cat)        |
| Skin       | `#f7cfae`, `#e8b183`, `#b97a56`, `#7a4b35` (light to deep; only for skin) |

## Workflow

1. **Draw** the piece by the style rules above, on a flat magenta (`#ff00ff`) background. With an
   image model, describe these rules in every prompt and ask for related pieces in one
   conversation so they match.
2. **Drop it in `art/inbox/`** (not tracked), named after the piece (`panel.png`,
   `toolbar-icons.png`).
3. **Clean it:**

   ```sh
   pnpm art:clean art/inbox --preview 8
   ```

   Image models do not keep the grid they are asked for: one sprite can mix 14 px and 6 px
   "pixels", and every sprite on a sheet has its own size. What they do keep is the 1-pixel
   outline, so the tool finds each sprite, measures its art pixel from the outline's thickness,
   and redraws it on that grid, lined up with its edges. Colours snap to the palette and the
   background (magenta, or whatever flat colour is along the edges) becomes transparent. A sheet
   gives one file per sprite, in reading order (`toolbar-icons-1.png` …). Results go to
   `art/clean/` (not tracked). If a sprite comes out too coarse or too fine, pass `--cell N`
   with the art pixel size in source pixels.

4. **Check it by eye** at 8×. The tool warns when many pixels were a mix of colours. Thin
   details finer than the outline (a steam curl, a highlight) are simplified on purpose; when a
   piece loses too much, draw it again rather than fix it. Small fixes (a stray pixel, a corner)
   are quicker in an editor such as Aseprite or LibreSprite.
5. **Bring it into the app**: the finished sprite goes to `apps/desktop/src/renderer/src/art/`
   with the pack that uses it.

## The UI kit in the app

The cleaned UI kit lives in `apps/desktop/src/renderer/src/assets/ui/`, one file per piece with a
plain name (`panel.png`, `button-pressed.png`, `icon-talk.png`, `emote-sleep.png` …), cleaned
with `pnpm art:clean`. The title screen scene (`assets/title-scene.png`) is used as
drawn: it is a full picture, not a sprite.

## The office and the characters

The office is one picture (`apps/desktop/src/renderer/src/art/floorlead/office-v3.png`), prepared
with `pnpm art:picture` and used as drawn; its floor plan (desks, seats, walkable floor) is in
`office/pictureOffice.ts`. The characters' animation sheets are in
`apps/desktop/src/renderer/src/art/floorlead/characters/`; `pnpm art:character <name>` turns nine
drawn strips (idle and walk in four directions, sitting) into one. All of it is Floorlead's own art.

## Adding to it

New characters, office props and icons are welcome. Keep to the palette and the style rules, and
open an issue with a picture first for anything large, such as a new office.
