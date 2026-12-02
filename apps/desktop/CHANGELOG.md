# @floorlead/desktop

## 0.1.0

The first release. Unsigned: Windows SmartScreen and macOS Gatekeeper warn on first start.

### The office

- One Office Manager (Claude Code in a real terminal) that plans, hires workers, assigns tasks,
  follows them and reports back.
- Workers on Claude Code, Codex CLI and Gemini CLI, with a default CLI and model per role and a
  fallback order when a provider hits its limit.
- A pixel-art office: agents walk in when hired, sit at a desk, say what they are doing, show
  emotes (thinking, waiting, blocked, happy, asleep) and leave when dismissed.
- Several projects at once, each in its own tab.

### Work

- Plans in waves, checked before you see them (scopes, dependencies, brief references).
- Unattended runs on their own branch: a commit per verified task, a pause at usage limits and a
  resume when they reset, a circuit breaker for agents going round in circles, and a report at the
  end that can be opened again from the usage badge.
- Scheduled runs.
- The brief: specs, references and assets attached to a project, kept out of git and read-only to
  agents; a designer places the assets in the project.
- A task board, an activity feed, project notes and a review panel with per-file diff and revert.

### Safety

- Every tool call goes through the app: git writes only as the settings allow, workers only inside
  their scope and never on a file another worker holds, fail closed when the check cannot run.
- Floorlead never changes your CLI configuration.
