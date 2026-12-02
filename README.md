<div align="center">

# Floorlead

**One manager, many agents.**

A desktop app where you talk to a single Office Manager. It plans the work with you, hires Claude
Code, Codex and Gemini CLI agents, hands out the tasks and gets them done on your project, while
you watch the team in a pixel-art office.

[Download](../../releases/latest) · [How it works](#how-it-works) · [Design](docs/DESIGN.md) · [Contributing](CONTRIBUTING.md)

![The office during a run: two coders, a designer and a tester at their desks, a reviewer done with its review](docs/screenshots/office.png)

</div>

## Why

Coding agents are good on their own. Driving five of them by hand is not: you copy context
between terminals, keep them out of each other's files, check their work and watch your usage
limits.

Floorlead gives you **one conversation**. You tell the Office Manager what you want. It plans the
work, hires the agents it needs, hands out the tasks, has the result checked and reports back. The
rules are enforced by the app, not just asked for in a prompt: no git writes without your
permission, no two agents on one file, every agent inside its task's scope.

## Features

- **Talk to one agent.** The Office Manager is Claude Code in a real terminal inside the app. It
  hires workers, assigns tasks, follows up and dismisses them for you.
- **Mix providers.** Coders on Claude, tests on Codex, reviews on Gemini, or any other mix: each
  role has a default CLI and model in Settings. When a provider reaches its usage limit, new work
  goes to the next one.
- **The project map.** On a large project, agents spend much of their time just finding their way
  around. A mapper reads the project once and writes down how it is built and tested, where things
  live and what to watch out for. The manager and every worker start from that map in every later
  session, and when files change, the map is updated from those files only. It stays on your
  computer, never in your project.
- **Unattended runs.** Agree on a plan, pick a time box ("2 hours", "until it is done") and leave.
  The team works on its own branch, commits each verified task, pauses at a usage limit and resumes
  when it resets. When you come back, a report says what was done and what needs you.
- **Scheduled runs.** For example: every weekday at 01:00, four hours on the open issues.
- **The brief.** Drop in specs (Markdown, text, PDF), reference images and exported assets. The
  manager plans from them, each task names the items it uses, and a designer puts the assets into
  the project. The brief stays out of git, and agents can read it but never change it.
- **A task board** with waves: independent tasks run side by side, tasks that touch the same files
  never do.
- **Review before you keep it.** Every changed file with its diff, and a revert per file.
- **Project notes** that the manager and you keep for later sessions ("tests run with
  `dotnet test`").
- **Usage at a glance.** Tokens per provider and your 5-hour and weekly limits, folded into a small
  badge until you need them.
- **Fun to watch.** Agents walk in when hired, sit at a desk, say what they are doing ("✏️ Editing
  MainWindow.xaml"), cheer when a task passes and nap while a run waits for a limit to reset.
- **Several projects at once,** each in its own tab.

## How it works

1. **Open a project folder.** Floorlead sets up an office for it. Git is optional but recommended:
   with it, runs get their own branch and you can review every change.
2. **Add a brief** if you have one: specs, references and assets, by drag and drop.

   ![The brief: specs, references and assets](docs/screenshots/brief.png)

3. **Tell the manager what you want.** It starts from the project map (and has one made the first
   time) and writes a plan in waves. Each task has a role, the files it may change and a command
   that checks it (`verify: dotnet test`).

   ![A plan ready to start, with the brief items its tasks use](docs/screenshots/proposal.png)

4. **Start the run.** Workers are hired and get to work. Follow them on the board, in the activity
   feed or just in the office.

   ![The task board: to do, doing, done, stuck](docs/screenshots/tasks.png)

5. **Read the report.** What was done and how it was checked, every commit, the files that changed
   and what is left for you.

   ![The run report](docs/screenshots/report.png)

## Screenshots

| Talking to the manager                                                 | The project map                                                         |
| ---------------------------------------------------------------------- | ----------------------------------------------------------------------- |
| ![The Office Manager's terminal](docs/screenshots/manager.png)         | ![The project map in the Notes window](docs/screenshots/map.png)        |
| **The team**                                                           | **Usage**                                                               |
| ![Who is working on what](docs/screenshots/team.png)                   | ![Tokens and limits per provider](docs/screenshots/hud.png)             |
| **Activity**                                                           | **Settings**                                                            |
| ![Every tool call, approval and commit](docs/screenshots/activity.png) | ![The setup check and the role defaults](docs/screenshots/settings.png) |

## Install

Download the latest release:

| System                          | File                                                 |
| ------------------------------- | ---------------------------------------------------- |
| Windows 10/11 (x64, Arm64)      | `Floorlead-<version>-win-<arch>.exe`                 |
| macOS (Apple silicon and Intel) | `Floorlead-<version>-mac-arm64.dmg` / `-mac-x64.dmg` |

The builds are not signed yet, so your system warns on first start:

- **Windows:** SmartScreen says the publisher is unknown. Choose **More info → Run anyway**.
- **macOS:** if it says the app "is damaged and can't be opened", that is the missing signature.
  Move Floorlead to Applications and run once in Terminal:
  `xattr -dr com.apple.quarantine /Applications/Floorlead.app`

### The agent CLIs

Floorlead runs the agent CLIs you already use, signed in with your own accounts. You need
**Claude Code**: the manager runs on it. **Codex CLI** and **Gemini CLI** are optional.

```sh
npm install -g @anthropic-ai/claude-code   # required
npm install -g @openai/codex               # optional
npm install -g @google/gemini-cli          # optional
```

Start each one once in a terminal to sign in. Settings → **On this computer** shows what Floorlead
found. Floorlead never changes your CLI configuration: it passes its own settings on the command
line and keeps its files in its own data folder.

## Safety

Every tool call an agent makes goes through Floorlead first, and the app decides:

- **Git:** commits, pushes and pull requests happen only as your settings allow (never, ask or
  automatic). Protected branches are never touched, and runs work on a branch of their own.
- **Files:** a worker changes files only inside the project and never one another worker is
  changing. The brief is read-only.
- **Fail closed:** if the check cannot be made, the call is denied.
- **Loops:** an agent that keeps making the same call is stopped by a circuit breaker.

This prevents accidents; it is not a sandbox. Agents run on your machine with your permissions.
[The security model](docs/DESIGN.md#8-security-model) says what is covered and what is not.

No telemetry. Nothing leaves your machine except what the agent CLIs themselves send.

## Build from source

You need Node.js 22 and pnpm (through Corepack).

```sh
corepack enable
pnpm install
pnpm dev        # start the app
pnpm check      # format, lint, typecheck and tests
pnpm --filter @floorlead/desktop dist   # build an installer for this system
```

To build for one architecture only, add it to the last command, for example
`--mac dmg --arm64`. If `pnpm dev` stops with "Electron uninstall", Electron's download did not
finish; run `node apps/desktop/node_modules/electron/install.js` and start again.

The repository is a pnpm monorepo:

| Package              | What it holds                                                              |
| -------------------- | -------------------------------------------------------------------------- |
| `apps/desktop`       | The Electron app: main process, office view (PixiJS), windows (React)      |
| `packages/core`      | Prompts, the plan check, the tool policy, runs, the brief, the project map |
| `packages/adapters`  | One adapter per CLI: Claude Code, Codex, Gemini                            |
| `packages/hook-shim` | The small script the CLIs' hooks run to ask the app                        |
| `packages/platform`  | Operating system details: paths, shells, processes                         |
| `packages/transport` | The local channel between the hooks and the app                            |
| `packages/skills`    | The skills agents get: planning, delegating, reviewing, placing assets…    |
| `packages/art-tools` | The pipeline that turns drawings into the office and its characters        |

The design, the decisions and the roadmap are in [docs/DESIGN.md](docs/DESIGN.md) and
[docs/adr](docs/adr).

## Contributing

Contributions are welcome. Please read [CONTRIBUTING.md](CONTRIBUTING.md) and the
[Code of Conduct](CODE_OF_CONDUCT.md) first. Commits follow
[Conventional Commits](https://www.conventionalcommits.org), and `pnpm check` must pass. To report
a security issue, see [SECURITY.md](SECURITY.md).

## License

[MIT](LICENSE), including the art, which is drawn for Floorlead. The Pixelify Sans pixel font in
`apps/desktop/src/renderer/src/assets/fonts` is under the SIL Open Font License (see `OFL.txt`
there).
