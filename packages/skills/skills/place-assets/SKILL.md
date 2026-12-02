---
name: place-assets
description: Put the assets the user attached (.floorlead/brief/assets) into the project, where and how the project keeps such files, and report where each one went. Use when a task names brief assets.
---

# Place the assets

The user attached exported files (icons, sprites, fonts, sounds…) in `.floorlead/brief/assets/`.
They are read-only there: you **copy** what the task needs into the project. Coders build on what you
report, so the report matters as much as the files.

## 1. Look before you copy

- Read the folder's listing (`<folder>.files.md` next to it) instead of opening every file.
- Find where the project keeps such files and how it names them: an existing assets folder
  (`src/assets`, `public/`, `res/`, `Assets/` in Unity, `assets/` in Flutter…), its subfolders, its
  file-name style (kebab-case, snake_case, `@2x` suffixes), and how the code refers to them.
- Something the project has never had (its first font, its first sounds): follow the framework's
  usual place, and say so under Open.

## 2. Copy

- Copy only what the task asks for; leave the rest in the brief.
- Rename to the project's style; keep one name per file, no spaces.
- Keep sizes and formats as they are. Do not resize, recompress or convert unless the task says so.
- Never overwrite a file the project already has with a different one: put the new one next to it
  and say so under Open.
- Do the framework's registration step when it has one (Flutter `pubspec.yaml`, an import map, a
  sprite atlas list, Unity `.meta` files are made by the editor: leave them).

## 3. Report where each one went

End your report with a table the next tasks can use:

| From the brief             | In the project                    | Use it as                                                  |
| -------------------------- | --------------------------------- | ---------------------------------------------------------- |
| `ui-kit/Button Normal.png` | `src/assets/ui/button-normal.png` | `import buttonNormal from '@/assets/ui/button-normal.png'` |

When the project has a `DESIGN.md`, add the new assets to it (one line per group: where they are
and what they are for).
