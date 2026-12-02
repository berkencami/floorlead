# 2. Enforce policy through CLI hooks over a local channel

- Status: Accepted
- Date: 2026-11-26

## Context

Floorlead must stop agents from doing things the user did not allow (git writes, edits by the
manager), whatever CLI they run on. Prompts alone are not enough: a model can misread or ignore them.
Every supported CLI can run a command before each tool call and block the call through its exit code
or output.

## Decision

- Each agent CLI is configured, per agent and without touching the user's global config, to run the
  **hook shim** for its hook events (Claude Code: `--settings <file>` with `PreToolUse`,
  `PostToolUse`, `UserPromptSubmit`, `Stop`, `SessionStart`, `Notification`).
- The shim (`packages/hook-shim/hook-shim.cjs`) has no dependencies. It runs on the app's own runtime
  through a small launcher (`floorlead-node.cmd` on Windows, `floorlead-node` elsewhere) that sets
  `ELECTRON_RUN_AS_NODE=1`, because CLIs run hooks with a minimal PATH where `node` may be missing.
- The shim sends one JSON line per event to the app over a **named pipe** (Windows) or **unix
  socket** (macOS, Linux; with a temp-folder fallback when the path exceeds `sun_path`), with the
  agent id and a per-run random token from the agent's environment.
- The app's `HookRouter` checks the token, translates the payload with the agent's adapter, asks the
  policy (`decideToolUse` in `@floorlead/core`) and returns the CLI-specific answer for the shim to
  print.
- **Fail closed:** if the app cannot be reached, answers late or answers nonsense, the shim blocks
  tool requests with exit code 2. Other events pass, so a missing app never hangs an agent.
- Agents start without inherited session markers of an enclosing agent (`CLAUDECODE`,
  `CLAUDE_CODE_SESSION_*`, …), so a Floorlead started from a Claude Code terminal still gets
  independent agents.

## Consequences

- One policy implementation covers every CLI; adapters only translate formats.
- The shell checks are best effort (docs/DESIGN.md §8). The model's own instructions are a second,
  independent line: in testing, the manager refused git writes before the hook ever saw them.
- `ELECTRON_RUN_AS_NODE` must stay enabled in packaged builds (the `RunAsNode` fuse).
- `apps/desktop/test/live/manager.live.test.ts` checks the whole chain against the real Claude Code
  TUI in a pseudo-terminal; it runs only with `FLOORLEAD_LIVE=1`.
