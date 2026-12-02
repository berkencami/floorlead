---
name: Floorlead desktop
description: A calm control room around a playful pixel-art office.
tokens: apps/desktop/src/renderer/src/styles.css (:root)
---

# Floorlead UI design

How the desktop app looks. The format follows the DESIGN.md convention (tokens, components, do's
and don'ts) so agents can build and review UI against it. All values live as CSS variables in
`styles.css`; components use the variables, never raw values.

## 1. Visual theme

**Warm daylight**: cream pixel panels with plum-ink text, framed in dark wood, around a cozy
pixel-art office. The UI is part of the game: panels, buttons, tabs, icons and scrollbars are
sprites from the UI kit (`assets/ui`, made as described in `art/README.md`), drawn as 9-slices
at 2×. Every colour comes from the art palette (`art/palette.hex`). The terminal is the one dark
surface, so long output stays easy to read.

## 2. Colour

| Token             | Value                 | Role                                                    |
| ----------------- | --------------------- | ------------------------------------------------------- |
| `--bg`            | `#4a3038`             | dark wood: the title bar and behind everything          |
| `--surface`       | `#f6e3bd`             | cream: panels and dialogs (the panel sprite's fill)     |
| `--raised`        | `#fff7e6`             | paper: cards, inputs, toolbar slots                     |
| `--border`        | `rgb(43 29 35 / 16%)` | default hairline                                        |
| `--border-strong` | `rgb(43 29 35 / 32%)` | stronger lines                                          |
| `--text`          | `#2b1d23`             | plum ink: primary text, outlines (`--px-ink`)           |
| `--text-2`        | `#6e4a45`             | secondary text, labels                                  |
| `--text-3`        | `#9a6a52`             | hints, timestamps, placeholders                         |
| `--accent`        | `#5e9a5c`             | green: primary actions, the open toolbar slot, runs     |
| `--attention`     | `#d98e2b` / `#f2c14e` | **only** "needs you": approvals, the `?` marker, badges |
| `--ok`            | `#5e9a5c`             | done, idle-and-fine, additions in diffs                 |
| `--danger`        | `#a8434b`             | errors, blocked actions, deletions in diffs             |
| `--working`       | `#5b7fb8`             | an agent at work (status dots)                          |
| `--night`         | `#2b1d23`             | the terminal's background (`--on-night` `#f6e3bd` text) |

Status dots: working `--working` (pulsing), waiting for the user `--attention`, idle `--ok`,
stopped `--text-3`, error `--danger`.

## 3. Typography

- Game layer (titles, labels, the HUD, tabs, the toolbar, buttons): **Pixelify Sans** (OFL,
  bundled), 500–700.
- Sentences: `Inter, "Segoe UI Variable Text", "Segoe UI", system-ui, sans-serif`.
- Code, paths, diffs, the terminal: `"JetBrains Mono", "Cascadia Code", Consolas, monospace`.
- Scale: 12 (meta), 13 (body, the default), 14–17 (pixel labels and HUD values), 20 (dialog
  titles), 40 (the title screen). Numbers use tabular figures.

## 4. Spacing, frames, elevation

- 4 px grid: 4, 8, 12, 16, 20, 24, 32.
- Frames are sprites, not CSS borders: `.pixel-panel` (cream, slices 5 5 7 5),
  `.pixel-panel-dark` (dark wood, 6 6 7 6), the green button (3 3 4 3), the input field (3), the
  tabs (4 4 0 4), all at 2×. Their outline and lip are part of the art, so the frame also pads
  the content.
- Elevation: a hard 3 px drop shadow in ink under floating frames; no blur, no gradients.

## 5. Layout and components

The app is a game screen: the office fills the window and everything else floats over it
(`game.css`).

- **Title bar** (40 px): the Floorlead mark and the project tabs. It drags the window; the system
  window buttons sit at its right end (Windows, Linux) or left end (macOS).
- **Tabs**: status dot, name in the pixel font, an attention-coloured badge for approvals, a
  close button on hover.
- **HUD** (top left): project name, git or no git, tokens spent (a gold coin) with a split per
  provider when there is more than one, then one row per provider: Claude's 5-hour and weekly
  usage as bars (green, amber from 60%, red from 85%); a provider without windows (Gemini) shows
  "OK", or "Out · back HH:MM" in red while it is at its limit.
- **Run banner**: next to the HUD while a run is on, with its time left and Stop.
- **Quest cards** (top right): what waits for the user — the plan ready to start, a finished
  run's report, approvals. While they are there, the talk drawer moves left to keep them whole.
- **Toolbar** (bottom centre): Talk, Team, Changes (git projects only), Activity, Settings; each a
  pixel icon with a pixel-font label, the open one accent-filled. **New project** sits to its
  right as the one primary button.
- **Talk drawer**: the manager's terminal in a pixel window sliding up from the toolbar. Ctrl+`
  or clicking the manager in the office opens it; its top edge resizes it.
- **Panel windows** (left, under the HUD): Team, Changes or Activity, one at a time; Escape
  closes.
- **Pixel frames**: see §4. Buttons: the one primary action is the green button sprite (it sinks
  when pressed); other buttons are paper with an ink outline.
- **Icons**: the UI kit's icons at their own size (`PixelIcon`), never stretched to odd sizes.
- **Dialogs** (settings, diffs): centred pixel frames over a dimmed screen.
- **Inputs**: raised, `--border-strong`, focus ring 2 px accent at 40%.

## 6. Office (the stage)

- The office is **one picture** (`art/floorlead/office-v3.png`): an open office with six desks
  and the manager's office along the top, the kitchen, a lounge and the meeting room below, all in one light and one level of detail. `pictureOffice.ts` says where
  people walk (8 px cells) and sit; workers sit seen from behind, their lower body hidden by the
  chair's back. People beyond the eight desks stand in the lounge.

- The office art is pixel art at whole or near-whole scale with `image-rendering: pixelated`.
- Floorlead's own art (UI kit, props, later characters) follows the style rules and the 28-colour
  palette in [`art/README.md`](../../art/README.md): plum-brown outlines, rounded corners, light
  from the top left, warm fills. The UI's colours move onto that palette as the UI kit lands.
- Speech bubbles say what an agent is doing in a few friendly words; never raw commands.
- At night (a run) the room dims; at a usage-limit pause the team naps (`z`).

## 7. Do's and Don'ts

- **Do** use variables from `:root`; **don't** write raw hex values in components.
- **Do** keep attention-amber for things waiting on the user; **don't** use it for decoration.
- **Do** keep one primary button per view; **don't** stack several filled buttons.
- **Do** write UI copy in English, short and plain; **don't** show internal ids, raw commands or
  stack traces unless the user opens the details.
- **Do** truncate long paths in the middle or at the end with a tooltip; **don't** let text push
  layouts wider.
- **Don't** use pure white text or pure black backgrounds.

## 8. Known gaps

- The `?` and `z` markers over characters are text; the UI kit's emote sprites are not used yet.
- UI frames are at 2× and icons at their own size, so a few icons have finer pixels than the
  frames around them.
- Inter is not bundled; the UI font falls back to Segoe UI.
