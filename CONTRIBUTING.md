# Contributing to Floorlead

Thanks for your interest. This guide covers how to set up the project, what we expect from a pull request
and how decisions are made.

## Setup

```bash
pnpm install
pnpm dev
```

You need Node.js 22.12+, pnpm 10 and git. To try agent features you also need Claude Code (the manager
runs on it) and optionally Gemini CLI, installed and logged in. Development works on macOS, Windows and
Linux.

## Adding an agent CLI

An adapter (`packages/adapters/src/<cli>.ts`) turns Floorlead's launch options into the CLI's own config
(in a private folder per agent, never the user's own), its hook payloads into common events, Floorlead's
verdicts into what the CLI's hooks read, and its headless JSON output into progress and a report. Before
an adapter ships, check against the real CLI that its pre-tool hook can deny, that a failing hook blocks
(fail closed), and that the end-of-turn hook can keep the agent going (runs need it). Record real
payloads and output lines in its tests.

## Skills

Built-in skills live in `packages/skills/skills/<name>/SKILL.md` and say in `packages/skills/src/index.ts`
who gets them. Keep them short (a test caps them at 60 lines): every line costs tokens in every agent
that loads one.

## Before you open a pull request

- Run `pnpm check`. It runs the same format check, lint, typecheck and tests as CI.
- Add or update tests for the behavior you change. Code in `packages/core` must be covered by unit tests.
- If you change how agents are launched or how hooks work, run the live tests too:
  `FLOORLEAD_LIVE=1 pnpm --filter @floorlead/desktop test` (add `FLOORLEAD_LIVE_MODEL=sonnet` to keep it
  cheap, `FLOORLEAD_LIVE_GEMINI=1` for the Gemini worker test, `FLOORLEAD_LIVE_CODEX=1` for the Codex worker
  test). They use your own CLI logins and tokens.
- Keep platform-specific code in `packages/platform`. Lint rejects `process.platform` anywhere else.
- UI changes follow `apps/desktop/DESIGN.md`: use its colour, type and spacing tokens, not raw values.
- If the change affects users, run `pnpm changeset` and describe it in a sentence or two.
- If the change affects the design, update `docs/DESIGN.md` or add an ADR in `docs/adr/` in the same
  pull request.

## Commit messages

We use [Conventional Commits](https://www.conventionalcommits.org/):

```
feat(core): add git policy check
fix(desktop): restore window on second launch
docs: explain worker roles
```

Allowed types: `feat`, `fix`, `chore`, `docs`, `refactor`, `test`, `perf`, `build`, `ci`, `style`,
`revert`. CI checks every commit in a pull request with commitlint.

## Design decisions

Larger decisions are written down as Architecture Decision Records in `docs/adr/`. To propose one, open a
pull request that adds a new ADR with the status `Proposed`. See
[0001](docs/adr/0001-record-architecture-decisions.md) for the format.

## Reporting bugs and asking for features

Use the issue templates. For bugs, include your OS, Floorlead version and the agent CLIs and versions
involved. Never paste API keys or tokens into an issue.

## License

By contributing, you agree that your contributions are licensed under the [MIT License](LICENSE).
