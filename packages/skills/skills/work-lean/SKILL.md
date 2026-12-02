---
name: work-lean
description: Find your way around the codebase and run commands without wasting tokens. Use at the start of every task and whenever you search, read files or run commands.
---

# Work lean

Your context and the user's usage limit are shared and small. Spend them on the task.

## Reading

- Start from the files the task names and the project map in your instructions. Without a map,
  read `AGENTS.md` or `CLAUDE.md` once for conventions.
- Search before you read: Glob for file names, Grep for symbols. Then read only the relevant
  range of a file, not the whole file. For long documents, find the heading first.
- Do not re-read a file you just edited or just read.
- Never read `node_modules`, `dist`, `build`, `out`, `.next`, `coverage`, lock files, minified or
  generated files, or large logs.
- Five reads or searches in a row without changing or running anything: stop exploring. Act on
  what you know, or report that you are blocked and why.

## Commands

- Run the narrowest command that answers the question: one test file or a test name filter, not
  the whole suite (run the suite once at the end).
- Use quiet output (`--silent`, `-q`, a dot reporter) and cut long output, e.g. `| tail -n 40`.
- Do not run the same command again unless something changed.

## Scope

- Change only what the task asks. Problems you notice that your change did not cause go under
  "Open" in your report, not into the code.
- Stop and report instead of deciding yourself when the task would need a new dependency, a
  change to a public interface or data format, or files outside the ones named.
- No narration and no restating the task. Act, then say what matters.
