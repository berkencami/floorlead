# Design Document

> Product name: **Floorlead** (package scope `@floorlead`). Open decisions are in §14.
> License: **MIT**. Language: **English only** (code, docs, UI).

## 1. Idea

A general-purpose desktop app for software projects of any kind (web, backend, library, mobile,
game, docs…). The user talks to **one agent only: the Office Manager.** The manager understands the
request, makes a plan, **hires the worker agents it needs** (Claude Code, Codex CLI, Gemini CLI…),
hands out the work, follows it, gets it reviewed and reports back. The user never has to drive
workers one by one.

Which CLI and model does which kind of work comes from **defaults in the app settings**
(e.g. coding → Claude Code, art → Codex, review → Gemini). How far the agents may go with git
(commit, push) is also set **in the app settings**, and the manager cannot go past it.

### Goals

- One conversation: user ↔ manager, in the manager's terminal.
- The manager hires workers from a role catalog with the configured defaults and dismisses them.
- Workers from different providers work in the same project **without conflicts** (file locks or
  worktrees).
- Rules are **enforced by the app** (hooks + a policy engine), not requested in prompts.
- macOS and Windows from day one, with CI, tests and contributor docs.
- **Fun to watch:** the team lives in a 2D pixel-art office. The manager and every worker are
  characters who walk to a desk when hired, show what they are doing, and leave when dismissed.

### Non-goals (v1)

- Our own agent loop or direct LLM API calls (the adapter interface leaves room for it).
- Cloud execution, multi-user servers, sandboxing (security is best effort, §8).
- Domain-specific workflows baked into the core. Domain knowledge lives in roles and project files.
- Large fixed hierarchies. One manager plus as many workers as the job needs.

## 2. Prior art

| Source                    | What we take                                                                                                                                                                                                                                                                                                                                                                                                                      | What we leave                                                     |
| ------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------- |
| get-shit-done             | one definition rendered into each CLI's native format; a fresh context per task; dependency waves; numbered decisions (`D-01`); `verify`/`done` per task; the checker assumes "tasks done, goal missed" and checks exists / real / wired / works; a stall guard (many reads, no action → stop); fix only what your change broke, give up after 3 tries; never swap a failed package for a similar name; specific one-line results | an automatic commit per agent, 30+ agents                         |
| claude-code-best-practice | the plan file as the contract between agents; reviewers **append, never rewrite**; review by a different model; short skill descriptions (they share a listing budget); a cap on agent turns                                                                                                                                                                                                                                      | —                                                                 |
| Claude-Code-Game-Studios  | a check that a worker produced what it promised; path-scoped rules; a checkpoint file to resume from; refusing whole-file reads of very large docs (answer with headings); its own finding that heavy up-front planning documents made results worse                                                                                                                                                                              | hooks that only warn (ours block), 49 agents, game-specific roles |
| gamestudio-subagents      | a decision-authority table (worker / manager / user); a ready/not-ready gate                                                                                                                                                                                                                                                                                                                                                      | rules enforced by prompts only, game-specific stages              |
| awesome-design-md         | the split `AGENTS.md` (how to build) vs `DESIGN.md` (how it looks)                                                                                                                                                                                                                                                                                                                                                                | shipping brand files                                              |
| clodfarm                  | usage read from the CLI's own rate-limit events, with reset times; pausing below the limit to leave the user headroom, resuming after reset; crash-safe resume; work lands only when the verify command passes; alerts when a run fails or hits a limit                                                                                                                                                                           | multi-account pooling, cloud deployment                           |

Two of these are game-development templates; we take only their **coordination patterns**, nothing
domain-specific. No code is copied; ideas are reimplemented. Anything ever adapted from an MIT
project will be credited in `THIRD_PARTY_NOTICES.md` (nothing is, so far).

## 3. Concepts

- **Workspace:** a project folder plus its settings. Each open workspace has its own **office**
  (manager, workers, approvals, activity); several offices run side by side, one tab each.
- **Office Manager:** exactly one per workspace, always running, with special tools. The user's only
  counterpart. It **never writes project files**: it reads, plans, hires, assigns, reviews and
  reports.
- **Role:** a job template a worker can be hired for: `coder`, `designer`, `artist`, `reviewer`,
  `tester`, `writer`, `researcher`… A role defines instructions, write scope, tool permissions and
  expected outputs. Built-in roles plus user roles.
- **Worker:** an instance of a role running on one CLI and model, hired by the manager.
- **Task:** work the manager gives a worker: goal, files, a `verify` command, a `done` criterion,
  dependencies. States: `planned → assigned → running → verifying → review → done`
  (+ `blocked`, `changes_requested`, `failed`).
- **Plan:** the document the manager derives from a request: requirements (`REQ-01`), decisions
  (`D-01`), tasks, waves, review findings. Nothing in it runs before the user approves it.
- **Approval:** a permission the app asks the user for: plan, hiring (if configured), commit, push,
  out-of-scope writes.
- **Policy:** the rule set built from app and workspace settings, enforced by the app (§7, §8).

## 4. User flow

```
User ── "Add CSV export to the reports page" ──▶ Manager (terminal)
                                                   │ reads the project, asks questions if needed
                                                   ▼
                                       Plan (REQ, D, tasks, waves)
                                                   │
User ◀──────── approval: [Approve plan / Request changes] ┘
   │ approved
   ▼
Manager hires coder (Claude) ×2 + tester (Codex)   ← defaults from settings
   │ assigns wave 1, follows progress, answers worker questions
   ▼
Worker finishes → finish gate: files changed? verify passed? report left?
   ▼
Manager hires reviewer (Gemini) → findings appended to the plan
   ▼
User ◀── summary + diff + [Approve / Request changes] (+ [Commit] if the policy allows)
```

- The **only terminal is the manager's.** Workers run headless; the user does not type to them.
- The user can watch: the worker list, live activity, the task board and diffs (read-only views).
  The only direct control over a worker is **emergency stop**.
- Restarting resumes from `STATE.md` and the plan.

## 5. Office Manager

### How it runs

- The manager is an **interactive CLI session in a PTY** (default: **Claude Code**, set in
  settings). The user talks to it in the app's embedded terminal (xterm.js).
- Workers run **headless** (Claude `-p --output-format stream-json`, Codex `exec --json`,
  Gemini `-p`). Their output is structured, so the app shows progress without parsing a TUI.
- The manager's context lives long, so it **does not do detailed work itself**. Each task starts in
  a **fresh worker session** (against context rot).

### Manager tools (the app's MCP server, manager only)

| Tool                                                                   | What it does                                                 | Policy check                                                          |
| ---------------------------------------------------------------------- | ------------------------------------------------------------ | --------------------------------------------------------------------- |
| `list_roles` / `list_workers`                                          | role catalog, current workers, state, cost                   | —                                                                     |
| `hire(role, overrides?)`                                               | creates a worker; CLI/model come from the role default       | worker limit, account limit, override permission, "ask before hiring" |
| `dismiss(worker)`                                                      | stops and removes a worker                                   | —                                                                     |
| `write_plan` / `update_plan`                                           | writes the plan file                                         | —                                                                     |
| `request_approval(kind, summary)`                                      | opens an approval in the **app UI** and waits for the answer | —                                                                     |
| `assign(worker, task)` / `cancel(task)`                                | gives / cancels a task                                       | plan approved? task within role scope?                                |
| `message(worker, text)` / `ask(worker, question)`                      | instruction to, or question for, a running worker            | —                                                                     |
| `read_report(task)` / `read_diff(task)`                                | worker output and changes                                    | —                                                                     |
| `commit(type, scope, subject, body?, files?)` / `push()` / `open_pr()` | the **app** runs the git operation                           | §7 git policy                                                         |

Approvals for the plan, commits and pushes are answered **in the app UI, not in the terminal**. The
app records the user's click; the manager's claim that "the user agreed" never counts.

### Worker tools

`report` (result + evidence), `ask_manager` (question, answered in the same turn), `propose`
(suggest out-of-scope work; the manager decides), `read_plan`, `read_skill`, `remember`/`recall`.
Workers never call each other; everything goes through the manager (hub and spoke, auditable).

### Decision authority (configurable)

| Decision                                      | Default authority                         |
| --------------------------------------------- | ----------------------------------------- |
| Start executing a plan                        | user                                      |
| Hire / dismiss a worker                       | manager (setting: "ask me before hiring") |
| Use a CLI/model other than the role default   | user (setting: allow the manager)         |
| Split / reorder tasks inside an approved plan | manager                                   |
| Change scope or goals                         | user                                      |
| Commit / push / PR                            | per §7                                    |

## 6. Settings

Precedence: **app settings > workspace settings > manager decisions.** The manager can never do
what a higher layer forbids. Workspace settings may only narrow app settings, or change them where
the app allows it.

### Role defaults (app settings)

```yaml
manager: { cli: claude, model: default }
roles:
  coder: { cli: claude, model: default }
  designer: { cli: claude, model: default }
  artist: { cli: codex, model: default }
  reviewer: { cli: gemini, model: default } # a different provider = a real second opinion
  tester: { cli: codex, model: default }
  writer: { cli: claude, model: default }
fallback: [claude, codex, gemini] # used when the default CLI is missing or logged out
```

### Manager limits

- At most N workers at once, per office.
- **No budget of our own: the account's limit is the budget.** Every agent runs on the user's own
  CLI login, and on a Claude plan `claude -p` draws from the same 5-hour and weekly limits as the
  interactive session (all open offices share them). Floorlead does not count dollars; it saves
  tokens (§15), shows each worker's token use, and when a CLI reports that the account's limit is
  reached, it stops assigning work, tells the manager and shows the user when the limit resets. An
  optional daily cap remains for API-key users.
- **Limits are per provider.** Claude, Gemini and Codex each have their own account and limits
  (Claude: 5-hour and weekly windows, reported with every answer; Gemini: a daily quota, known
  only when it runs out). A provider at its limit stops only the agents that run on it: its
  workers take no tasks, hiring falls back to the next CLI in `fallback`, and a run pauses only
  when the manager's own provider is out or over the headroom.
- Hiring: automatic / ask every time.
- CLI/model other than the default: forbidden / ask / allowed.
- Allowed roles.

### Project context files

- `AGENTS.md`: how to build and test the project; given to every worker (keep it under ~200 lines).
  The adapter renders it as `CLAUDE.md` / `GEMINI.md` into each worker's own config.
- `DESIGN.md` (optional): how the product should look; given to `designer`/`artist`, and the
  reviewer checks UI changes against its "Do's and Don'ts".
- Path-scoped rules (`rules/*.md` with `paths:` frontmatter).
- If the project already has these files, they are read from the project. Otherwise they live in the
  workspace folder outside the repo.

## 7. Git policy (app settings; a workspace may narrow it)

| Setting                              | Options                                                                             | Default          |
| ------------------------------------ | ----------------------------------------------------------------------------------- | ---------------- |
| Commit                               | `never` · `ask` (manager requests, user approves) · `auto` (after an approved task) | `ask`            |
| Push                                 | `never` · `ask` · `auto`                                                            | `never`          |
| Protected branches (never pushed to) | list, e.g. `main`, `master`, `release/*`                                            | `main`, `master` |
| Open PR (`gh`)                       | `never` · `ask`                                                                     | `never`          |
| Commit granularity                   | per task · per wave · once per plan                                                 | per task         |

Fixed rules (not settings):

- **Commits belong to the user.** Author and committer come from the user's own git config
  (`user.name`, `user.email`), and existing GPG/SSH signing config is respected. **No AI
  attribution**: no `Co-Authored-By` trailer, no agent or model name in the message.
- **Conventional Commits** are required: `type(scope)?: subject`, with
  `feat`, `fix`, `chore`, `docs`, `refactor`, `test`, `perf`, `build`, `ci`, `style`, `revert`.
  The `commit` tool validates the format and rejects anything else.
- **Workers and the manager never run git writes themselves** (commit, push, checkout, reset,
  rebase… are rejected by the guard). Only the app runs them: the manager asks through `commit` /
  `push`, the app checks the policy, asks for approval if needed, then runs the command itself.
- `--force`, `reset --hard` and history rewrites cannot be enabled by any setting.
- Every git operation is written to the audit log (who requested it, who approved it, which task).
- In worktree mode each writing worker has its own branch; merging follows the same policy.

## 8. Security model

This is **accident prevention, not a security boundary**, and the docs and UI say so.

Enforced at the PreToolUse hook for every CLI:

1. No git writes (§7).
2. A worker writes only inside its role's and its task's write scope; the manager writes no
   project files.
3. Writing a file locked by another worker is rejected, and the message says who holds it.
4. A reviewer cannot rewrite the plan, only append to its findings section.
5. If the hook server cannot be reached, the call is **denied** (fail closed).

Known limits (documented and tested): writes through interpreters (`python -c`, `node -e`),
obfuscated commands, CLI modes that skip hooks. For stronger isolation: worktree mode now, a
container mode later. Secrets are never written to disk (only environment variable names are
stored). No telemetry.

## 9. Tasks and quality gates

- **Task file:** `id`, `role`, `goal`, `files` (write scope), `depends_on`, `verify` (a command to
  run), `done` (acceptance criterion), `refs` (`REQ-…`, `D-…`).
- **Plan check:** before the plan goes to the user: does every REQ map to a task, do write scopes
  overlap, are there dependency cycles. The result is shown with the approval.
- **Waves:** independent tasks run in parallel; tasks with overlapping write scopes never share a
  wave.
- **Finish gate (Stop hook / end of stream):** a task moves to `review` only if (a) files in its
  scope changed, (b) `verify` passed, and (c) a `report` was left. Otherwise it goes back to the
  worker (at most N attempts), then becomes `failed` and the manager is told.
- **Review:** the manager hires the configured reviewer role (a different provider is recommended);
  findings are appended to the plan as `APPROVE / CONCERNS / REJECT`.
- **User acceptance:** the manager presents results per deliverable; the user approves or gives
  feedback.

## 10. Architecture

```
┌─────────────────────────── Electron ────────────────────────────┐
│ renderer (React): manager terminal · approvals · workers ·      │
│                   task board · diff review · settings            │
│        ▲ typed IPC (zod)                                         │
│ main: app shell · IPC router · notifications                     │
└───────────────────────────────┬──────────────────────────────────┘
┌───────────────────────────────▼─────── @floorlead/core (pure TS) ┐
│ manager service · hiring · scheduler (waves) · task gates         │
│ policy engine (settings, authority table, git policy)             │
│ guard · locks · plan model · event bus · audit log                │
└───┬──────────────────┬──────────────────┬────────────────┬────────┘
    │ AgentAdapter     │ Transport        │ Git port       │ Storage port
┌───▼───────────┐ ┌────▼──────────────┐ ┌─▼────────────┐ ┌─▼───────────┐
│ claude/codex/ │ │ hook + MCP server │ │ git CLI      │ │ JSON / MD   │
│ gemini        │ │ unix socket /     │ │ (commit,     │ │ (atomic)    │
│ pty + headless│ │ named pipe (Win)  │ │ push, gh)    │ │             │
└───────────────┘ └───────────────────┘ └──────────────┘ └─────────────┘
```

Principles:

1. **The core stays pure.** Electron, processes, the file system and git are injected as ports, so
   the core is unit-tested fast on every OS.
2. **The main process is the single source of truth.** The renderer listens to events and sends
   commands.
3. **Every message has a schema** (zod): IPC, hook events, MCP calls.
4. **Platform differences live in one module** (`packages/platform`): paths, sockets vs named pipes,
   process-tree kill, shell environment, symlinks vs junctions, line endings.
5. **Policy lives in one place.** The guard, the manager tools and the UI call the same decision
   functions.
6. **Offices share one hook channel.** One endpoint and token serve every open office; an agent
   goes by `<office id>/<agent id>` on it (e.g. `o2/coder-1`), and the router hands each event,
   approval and manager tool call to that office. Agent config folders are per office too.

### Agent adapter interface

```ts
interface AgentAdapter {
  id: string; // 'claude' | 'codex' | 'gemini' | ...
  detect(): Promise<Detection>; // installed, version, login state
  render(def: AgentDefinition, ws: Workspace): Promise<AgentConfig>; // shared definition → native files
  launch(cfg: AgentConfig, mode: 'pty' | 'headless'): Promise<AgentProcess>;
  send(proc: AgentProcess, prompt: string): Promise<void>;
  events(proc: AgentProcess): AsyncIterable<AgentEvent>; // stream + hook events → common events
  classifyTool(name: string): 'write' | 'shell' | 'read' | 'mcp' | 'other';
  usage?(ev: AgentEvent): UsageDelta | null;
}
```

- **Shared agent definition** (role file): Markdown + frontmatter (`tools`, `disallowedTools`,
  `writePaths`, `maxTurns`, `outputs`). The adapter renders it into Claude (system prompt, plugin
  dir, MCP config), Codex (`CODEX_HOME`, `AGENTS.md`, TOML) or Gemini (`GEMINI.md`, settings)
  format, **per agent, without touching the user's global CLI config**.
- **Contract tests:** recorded real events from each CLI version → expected common events.
- `pty` mode is required only for the manager; workers use `headless`.

### Built-in skills

Floorlead ships a few skills (Agent Skills format, `packages/skills/skills/<name>/SKILL.md`) that
carry the "how" of its workflow, so the standing prompts stay short (§15):

| Skill            | For              | Used when                                                            |
| ---------------- | ---------------- | -------------------------------------------------------------------- |
| `plan-work`      | manager          | turning a request into tasks and waves, before work starts           |
| `delegate-task`  | manager          | hiring and writing task messages workers can finish alone            |
| `check-results`  | manager          | judging reports, follow-ups, review, telling the user                |
| `work-lean`      | every worker     | reading code and running commands without wasting tokens             |
| `finish-task`    | every worker     | verifying, checking scope and writing the short final report         |
| `review-changes` | reviewer         | reviewing a change and giving APPROVE / CONCERNS / REJECT            |
| `follow-design`  | designer, artist | following (or starting) the project's `DESIGN.md` for visual changes |

`packages/skills` says who gets which skill. The adapter installs them per agent in its config
folder (Claude: a session-only plugin passed with `--plugin-dir`, so they appear as
`floorlead:<name>`); the user's own CLI config is never touched. Skills stay short (a test caps
them at 60 lines); details go into files a skill points to. User and workspace skills come later.

### Monorepo

```
apps/desktop/          Electron main + preload + renderer
packages/core/         domain model, manager, scheduler, policy, guard, locks
packages/adapters/     claude, codex, gemini
packages/transport/    hook and MCP bridge protocols, JSON-lines channel
packages/hook-shim/    dependency-free hook client and MCP bridge
packages/platform/     OS abstractions
packages/skills/       built-in skills and who gets which
docs/                  design, ADRs, user guide
```

Tooling: pnpm workspaces, TypeScript `strict`, Vitest, ESLint + Prettier, electron-vite,
electron-builder, Changesets, Conventional Commits (commitlint) for the repo itself.

## 11. Data and storage

```
<userData>/settings.json                app settings (roles, limits, git policy)
~/Floorlead/<workspace>/
  workspace.json                        workspace settings (narrowing only)
  AGENTS.md  DESIGN.md  rules/          (when the project has none)
  roles/                                workspace-specific roles
  STATE.md                              manager checkpoint (written under a lock)
  plans/<date-name>/
    PLAN.md                             REQ, D, waves, review findings
    tasks/T01-….md                      task files
    reports/  evidence/  log.md
  audit.log                             git operations, approvals, hiring
```

Writes are atomic (temp file + rename); schemas are versioned with migrations.

## 12. UI

```
┌──────────────────────────────┬──────────┐
│                              │ Approvals│
│      PIXEL-ART OFFICE        │ ──────── │
│  [manager]  [coder-1]        │ Workers  │
│      [tester-1]  [reviewer]  │ Activity │
├──────────────────────────────┴──────────┤
│ > manager terminal                      │
└─────────────────────────────────────────┘
```

- **One tab per open project.** Each tab shows its manager's state and a badge with its open
  approvals, so a background project that needs the user is visible. `+` opens another folder
  (an open one is switched to, not opened twice); closing a tab stops that office's agents. The
  open projects and the active tab come back on the next start.
- **Main stage = the pixel-art office.** The manager has its own desk; hired workers walk in and
  sit at a free desk, dismissed workers walk out. Each character shows its state (idle, working,
  waiting for approval, stopped) and a speech bubble with the current tool or last line of text.
  Clicking a character opens its details (role, CLI, model, task, report, cost).
- **Manager terminal:** docked under the office; the user's only conversation. It can be resized
  or maximized.
- **Side panel:** the approvals inbox (plan, hiring, commit, push) with diffs and summaries,
  workers with live activity, the task board (read-only) and the audit log.
- **Review:** diffs, revert per file or hunk, reports and evidence.
- **Settings:** role defaults, manager limits, git policy, CLI install/login check.

### Office view

- The office is **a view of the main process state** (workers, statuses, activity); it never
  drives agents. Everything it shows is also available in the side panel.
- Rendered on a canvas (PixiJS) in the renderer, 16×16 tiles. Code: `apps/desktop/src/renderer/src/office/`.
- One open-plan room: the manager's corner, rows of worker desks (more rows as the team grows) and
  a lounge. Hired workers walk in through the door to a free desk; dismissed ones walk out. Idle
  workers now and then take a coffee break in the lounge. Activity shows as speech bubbles.
- **Art is a swappable pack** (`office/artPack.ts`): the office as one picture and each
  character's idle/walk/sit frames. The picture's floor plan (where people walk and sit) is in
  `office/pictureOffice.ts`. Packs live in `apps/desktop/src/renderer/src/art/<pack>/`.
- **Art:** original pixel art drawn for the project (`art/`): the office picture, the four
  characters and the UI kit. No third-party art is used.

## 13. Roadmap

| Milestone               | Scope                                                                                                                                                 | Done when                                                                                             |
| ----------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| **M0 Skeleton**         | monorepo, tooling, CI (Windows + macOS, Linux for core), OSS files, empty window                                                                      | CI is green; `pnpm dev` opens on both OSes                                                            |
| **M1 Manager terminal** | platform module, Claude adapter (pty), hook channel, guard, policy engine core                                                                        | The user talks to a Claude manager in the app; git writes are denied                                  |
| **M2 Workers**          | headless mode, manager tools (`hire`, `assign`, `ask`, `read_report`), role defaults, approvals UI                                                    | The manager hires a Claude worker and finishes a task end to end                                      |
| **M2b Office**          | pixel-art office view (PixiJS), art-pack interface, original art pack, characters follow worker state                                                 | Hiring, working, approvals and dismissal are visible in the office                                    |
| **M3 Multi-provider**   | Codex + Gemini adapters, locks, waves, finish gate, review                                                                                            | Three CLIs work in one project in different roles without conflicts                                   |
| **M4 Git policy**       | `commit`/`push`/`open_pr` tools, Conventional Commits validation, audit log, diff review                                                              | Commits/pushes happen or are refused exactly per settings, under test                                 |
| **M4b Runs**            | autonomous runs (§16): run form, Stop-hook continuation, away policy, run branch + commits, checkpoints, limit pause/resume, breakers, morning report | A 2-hour unattended run finishes a planned feature on its own branch, pausing and resuming at a limit |
| **M5 First release**    | plan check, resume from `STATE.md`, `AGENTS.md`/`DESIGN.md`, worktree mode, setup wizard, original art pack                                           | First public release, unsigned                                                                        |
| Later                   | code signing, Linux package, API adapter, container mode                                                                                              | —                                                                                                     |

Status (2026-12-02):

- Done: M0, M1, M2, M2b (with the original art: the office picture, four characters, the UI kit);
  M4 (commit, push, open_pr, review panel with per-file diff and revert); M4b (runs, a per-task
  circuit breaker and an optional token cap per worker, per-provider usage limits with fallback);
  §15 levers 1-11 except the optional rtk rewrite (7); settings UI; setup check; user and
  workspace skills; plan check; project guides (AGENTS.md / DESIGN.md); multi-office tabs; the
  task board, scheduled runs and project notes (§16).
- M3: Gemini CLI adapter (checked against Gemini CLI 0.62; live: the hook channel works end to end,
  a full task is still to be run once the API quota allows), file locks, finish gate (as notes on the report, not automatic retries).
  Codex CLI adapter (written against the Codex CLI 0.173 docs: `codex exec --json`, hooks for
  PreToolUse/PostToolUse/Stop, the user's Codex home for sign-in only with `--ignore-user-config` and
  `-c` overrides); its live test (`FLOORLEAD_LIVE_CODEX=1`) is still to be run on a machine with Codex.
- Live-tested: a real unattended run (user, no git, ~20 min) and the plan → propose_run → run →
  commit → finish_run flow (automated, Claude Code). "Set up git" button; manager token use and
  limit detection from its transcript and terminal. On 2026-12-02 (Windows): a run from a brief
  (spec, two mockups, an icon folder) on its own branch with a commit per task, the task board
  with a real manager, a designer placing the brief's assets, and the NSIS installer (installing,
  the packaged app starting); on macOS a run with workers, and the DMG (installing, the manager's
  terminal in the installed app). Not yet live-tested: scheduled runs.
- Not done: worktree mode, hunk-level revert, rtk rewrite, signing; Codex not live-checked yet.

## 14. Open decisions

1. **Contribution sign-off:** DCO (proposed) or none.
2. **Default workspace mode:** shared folder + locks, or worktrees? Proposed: worktrees when the
   folder is a git repo, locks otherwise.
3. **Code signing** for the first release (Apple Developer ID + Windows certificate) or unsigned.
4. Verify that each CLI's headless mode fires the hooks we rely on (Codex and Gemini especially);
   if one does not, that adapter falls back to `pty` for workers.

## 15. Token economy

The account's limit is shared by every agent in every open office, so tokens are the resource
that runs out. Levers, roughly in order of payoff for this architecture:

1. **Short reports up the chain.** The manager's context lives longest, so it must not fill with
   worker output. A worker ends with a short structured report (result, files changed, verify
   outcome, open questions; a few hundred tokens at most). `wait` returns only that; the full text
   stays available through `read_report`. Tool output never reaches the manager.
2. **Fresh, small worker contexts.** Each task starts a fresh session by default (context rot and
   cost). Reusing a session is the exception, for a direct follow-up.
3. **The right model per role.** Role defaults include the model: search/explore, test-running and
   review roles default to a small model; the manager and coders to a strong one. Workers' own
   subagents get a small model too (`CLAUDE_CODE_SUBAGENT_MODEL`). Models are not switched inside a
   session (that throws away the prompt cache).
4. **Stable prompts for the prompt cache.** System prompts and role files are rendered
   deterministically (no timestamps, ids or ordering noise), so workers of one role share a cached
   prefix.
5. **Skills instead of long prompts.** Role and project knowledge ship as skills: only their name
   and description are in context until a worker needs one (progressive disclosure). `AGENTS.md`
   stays under ~200 lines. Skill bodies stay short; detail goes into files the skill points to.
6. **Don't read junk.** Each worker's generated settings deny reads of dependency and build folders
   (`node_modules`, `dist`, `build`, `.next`, lock files, large logs), configurable per workspace.
7. **Smaller command output.** Optional: when [rtk](https://github.com/rtk-ai/rtk) or a similar
   output compressor is installed, the PreToolUse hook rewrites supported commands to go through it
   (test runners, `git`, package managers). Never required.
8. **Terse worker prose.** Worker prompts ask for terse output (no restating the task, no
   narration). The manager talks to the user normally.
9. **Measure.** Token use per task and per worker comes from each CLI's usage data and is shown in
   the side panel, so the levers above can be checked rather than assumed.
10. **Large-file guard.** The PreToolUse policy refuses a whole-file read of a very large text file
    (size threshold in settings) and answers with its line count and headings, so the agent
    retries with a range. Enforced in the app, like every other rule.
11. **Turn cap and stall watch.** A worker task has a turn limit (`--max-turns` for Claude); the
    app also flags a worker that has made many reads in a row without editing or running
    anything, and the manager hears about it in the report.

Symbol-level code tools (e.g. an LSP-backed MCP server such as Serena) help on large codebases;
they are a candidate for a later, optional worker tool.

## 16. Autonomous runs

The user starts a run and walks away (an evening, a workout, the night). The team keeps working
without them until the goal is met, the time box ends or the account's limit runs out, and the
user comes back to a report and a branch of reviewed commits.

### Starting a run

There is no separate "run mode": a run is how an agreed plan gets carried out.

1. The user tells the manager what they want; the manager asks what it needs and drafts a plan
   (`plan-work`, checked with `check_plan`).
2. When the plan is agreed, the manager calls `propose_run(goal, plan)` and ends its turn. The plan
   appears on a **"Plan ready"** card in the app.
3. On the card the user picks how long the team may work ("until it is done", at most 12 h; or 1,
   2, 4 h; or until 07:00) and presses **Start run**, or **Request changes** with a note, which
   goes back to the manager, who revises and proposes again.
4. Started: the manager is told to begin (briefly; it wrote the plan) and works until the plan
   and the in-scope extra work are done, without asking the user anything.

- The manager must be running (the user starts it once and answers it if it asks anything, e.g. to
  trust the folder): a run never starts an agent nobody could answer.
- With git, the working tree must be clean (no uncommitted changes to tracked files) and the run
  gets its own branch. Without git the run changes files in place, with no branch or commits; the
  report lists the files the workers changed (as the hooks saw them).
- The run's state lives in `<userData>/runs/<workspace hash>/run.json`, its report in `REPORT.md`
  next to it. The headroom below the account's limits is an app setting (`runs`).
- **Scope for extra work** (decided: when the plan is done before the time is up, the team keeps
  going **inside the goal's scope**: missing tests, bugs it found, polish, docs. It adds no new
  features outside the goal, no new dependencies and no public interface changes).

### While it runs

- **The manager does not stop.** When the manager's CLI ends its turn, the Stop hook answers
  "continue" with the next step from the plan (Claude Code: `decision: "block"` with a reason)
  until the run is finished. Enforced by the app, not asked for in the prompt.
- **Nobody waits for the user** (decided). The policy's `ask` turns into `deny` for the run: the
  call is refused with "the user is away; it is listed for them", the item goes on the run's
  **"For you"** list, and the manager moves on to other work.
- **Commits** (decided): the app creates `floorlead/run-<date>-<n>` from the current branch and
  works there. Each task that passes its verify command (and, for risky tasks, review) becomes
  one Conventional Commit under the user's identity, made by the app with explicit file staging.
  Nothing is pushed. The user's branch is untouched until they merge.
- **Checkpoints.** After every finished task the app writes the run state (done, in progress,
  next, "For you" list). If the app or the machine restarts, the run resumes from it; finished
  tasks are not redone.
- **The machine stays awake** (Electron `powerSaveBlocker`) while a run is active.
- **The manager's own CLI prompts** are skipped during a run (what the policy allows goes ahead),
  since nobody is at the terminal; outside runs the user answers them as usual.
- **Run tools** for the manager: `note_for_user(what, why)` puts a decision on the "For you" list;
  `finish_run(summary)` ends the run when the goal and the in-scope work are done.
- If Floorlead closes during a run, the run is **interrupted**; next start offers "Resume run",
  which switches back to the run branch, starts a fresh manager session and tells it what was
  already committed.

### Limits

- The app reads usage from the CLIs while they work (Claude Code reports rate-limit status, with
  reset times, in its stream-json output).
- Headroom: the run pauses at a threshold below the limit (default 85% of the 5-hour window, 80%
  of the weekly one) so the user is not locked out when they come back. Configurable.
- **Paused, not stopped:** at the threshold or on a "limit reached" error the run waits until the
  reported reset time, then resumes from its checkpoint. The office shows the team asleep.

### Ending a run

A run ends when: the plan and the in-scope extra work are done; the time box is over (current
tasks finish, nothing new starts); the user stops it; or a **circuit breaker** trips: the same
task failed 3 times, nothing passed verification for N tasks in a row, or the run made no change
for a set time. A tripped breaker stops the run and says why.

Inside each worker task a smaller breaker (`CircuitBreaker` in core) watches the tool calls,
in runs and outside them:

- **Loops**: the same tool call with the same input three times in a row is refused, and the
  agent is told to try another way; five times (in a row, or seven among its last twenty
  calls) stops the task.
- **Error storms**: eight tool calls in a row that fail stop the task.
- **Runaway tasks**: more than 250 tool calls in one task stop it.

A stopped task is a report like any other: the manager reads why it stopped and decides what to
do next, and the activity log shows it as **Breaker**. A worker past the user's **token cap**
(`limits.workerTokenCap`, off by default) gets no new tasks; the manager dismisses it and hires a
fresh one if the work must go on.

### The task board

The manager passes the plan's task id with `assign` (`task_id: "T3"`); the office follows each
task from the worker's start to its report: to do, doing, done, or stuck when the report says it
did not finish (a task the user stopped goes back to to do). The Tasks panel shows the run's
plan, or the plan waiting on its card, in four columns. The statuses live in the office, not on
disk: after a restart the board starts again from to do.

### Scheduled runs

Settings → Scheduled runs: a project, a time, days of the week, a goal and the longest the run
may take. Every half minute the app checks what is due (within half an hour of its time, once a
day); it opens the project if needed, starts its manager and tells it to plan the goal and call
`propose_run`. The proposed plan starts as a run by itself once the manager has ended its turn,
as if the user had pressed Start. A schedule is skipped while a run is going. Floorlead must be
open at that time and the computer awake.

### Project notes

The manager keeps lasting facts about a project with `remember` (a rule, a pitfall, how it is
built or tested, what the user prefers). They live in the project as `.floorlead/memory.md`, one
dated line each, and go into the manager's and every worker's system prompt (newest first when
they do not all fit). The Notes panel lists them; the user adds and removes notes there, or edits
the file by hand.

### Coming back

- A **morning report**: what was done (per requirement), the commits, how each was verified, what
  failed and why, the "For you" list, and token use.
- The user reviews the branch, reverts what they don't want, merges, or continues the run.
- Optional notifications when a run ends, pauses for a limit or trips a breaker (desktop
  notification; ntfy/Slack later).

### In the office

The lights go down, the team works the night shift; at a limit pause they nap at their desks.

## 17. The brief

What the user brings to the work: a product manager's spec, a game design document, a UI artist's
mockups and exported assets. The user attaches them to the project; the team works from them.

- **Three kinds.** _Specs_ say what to build (PDF, Markdown, text). _References_ show how it should
  look (images). _Assets_ are files to use (anything; single files or whole folders). A dropped file
  gets its kind from its type; the user can change it.
- **Where.** Bound to the project: copied into `.floorlead/brief/<kind>/` with a manifest
  (`brief.json`) and an index the manager reads during a session (`BRIEF.md`). Kept out of git
  through `.git/info/exclude`, never the project's `.gitignore`. Each item has a note for the team
  and a switch: the user turns off what a run does not need.
- **Read once, cheaply.** On the way in: a PDF's page count, an image's size, and for a folder of
  assets a listing (paths, sizes, image sizes) so agents read the list instead of the files. Agents
  read long PDFs a few pages at a time.
- **Read-only.** Workers may read the brief and copy out of it; any edit, move or delete inside it
  is denied (the policy's `isReadOnly`).
- **The manager** gets the active items in its prompt (and `BRIEF.md` for what arrives later),
  turns the specs into the plan's requirements, names the items each task works from
  (`· brief: gdd, menu`) and keeps decisions from a spec with `remember`. The plan check flags
  items the brief does not have, and assets no task uses.
- **Assets go in first.** A designer task in the first wave places them (the `place-assets`
  skill): where the project keeps such files, in its naming style, copied not moved, with a table
  of where each one went that later tasks use. Placed assets are committed with the run; the brief
  is not.
- **Workers** get the active items in their prompt and read only what their task names.
- **The app**: a Brief window (Specs, References, Assets), drop files anywhere on the window,
  a file picker per kind; the proposal card says which items the plan uses and which none of its
  tasks does; task cards show their items.
- **Later**: a PDF's text extracted once (needs a PDF library), docx, Figma links, comparing the
  built UI with the references (screenshots), and telling the manager what changed when a spec is
  replaced.

## 18. The project map

On a large project every session, and every worker in it, used to start by exploring: listing
folders, reading manifests, finding where things live. The map does that once.

- **What:** a Markdown page of at most ~6k tokens with fixed sections: overview, build/test/run,
  layout, key parts, where things live, conventions, pitfalls. Facts with exact paths, no code.
- **Who writes it:** a `mapper` worker (role default: Claude on a mid-size model), started by the
  manager's `map_project` tool or the user's "Map the project" button. It changes nothing; its
  final message is the map, which the app checks (headings, length) and saves.
- **Where:** in the app's data folder (`<userData>/projects/<key>/PROJECT.md` and `map.json`),
  never in the project or in git (decided by the user). The key is the repository's first commit,
  so a moved or renamed folder keeps its map; without git, the folder path.
- **Fresh:** `map.json` keeps the commit it describes. Each manager session lists the files
  changed since (committed, uncommitted and new); the manager updates the map when they touch
  the work, and the mapper then reads only those files and returns the whole map updated.
- **Used:** the manager's prompt holds the map (or, without one, the instruction to map first);
  every worker's prompt holds it too, with the changed files, and tells it not to survey the
  project. The same text for every worker keeps the prompt cache warm.
- **The user** reads, edits (kept as theirs, same commit) and updates it in the Notes window's
  Project map tab.

## Decided

| Decision                 | Choice                                               |
| ------------------------ | ---------------------------------------------------- |
| Name                     | Floorlead                                            |
| Scope                    | general purpose, not tied to any domain              |
| Language                 | English only                                         |
| License                  | MIT                                                  |
| Platforms                | macOS + Windows desktop (Electron)                   |
| Agents                   | existing CLI agents (Claude Code, Codex, Gemini CLI) |
| User interface to agents | the manager's terminal only; workers headless        |
| Default manager          | Claude Code                                          |
| Commit identity          | the user's own git config; no AI attribution         |
| Commit format            | Conventional Commits, enforced                       |
| Main view                | pixel-art office, manager terminal docked below      |
| Art                      | original art, drawn for Floorlead (`art/`)           |
