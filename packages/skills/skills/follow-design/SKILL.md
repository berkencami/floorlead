---
name: follow-design
description: Follow, or start, the project's DESIGN.md (how the product looks) when changing UI, styles, images or icons. Use before any visual change.
---

# Follow the design

`AGENTS.md` says how to build the project; `DESIGN.md` says how it should look.

## When the project has a DESIGN.md

- Read its tokens (colours, type, spacing, radii) and its Do's and Don'ts first. Read other
  sections only for the component you are changing.
- Use the tokens by name (CSS variables, theme keys). Never paste raw values that a token covers.
- Change one component at a time and keep it consistent with its siblings.
- Something the file does not cover: follow the closest existing component and mention it under
  Open in your report.

## When it has none and the task asks for one

Write a short `DESIGN.md` (aim for under 150 lines) from what the product already uses:

1. Overview — the look in two or three sentences.
2. Tokens — colours with their roles, type scale, spacing, radii (values taken from the code).
3. Components — only the ones that exist, one or two lines each.
4. Do's and Don'ts — short rules a reviewer can check.
5. Known gaps — what is not decided yet.

Never copy another company's brand, logo or licensed fonts into it.
