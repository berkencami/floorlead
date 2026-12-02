---
name: plan-work
description: Turn the user's request into a plan of worker tasks before any work starts. Use when a request needs more than one small change, touches several files or areas, or when it is unclear how to split the work.
---

# Plan the work

Keep planning light: a short plan in the chat, then work. More documents up front do not make
the result better.

1. **Understand.** Write the goal in one line and the requirements as `R1`, `R2`… (what must be
   true when done). Ask at most three short questions, and only ones whose answer changes the plan.
2. **Look, cheaply.** Start from the project map in your instructions; without one, call
   `map_project` first. Without either, read `AGENTS.md`, `CLAUDE.md` or the README for how it is
   built and tested, then the package manifest. Find files with Glob and Grep; read only what you need.
3. **Split.** Each task is one focused change one worker can finish in one sitting: role, goal,
   files it may change, a verify command, the requirements it covers. Every requirement is
   covered by a task.
4. **Order.** Tasks with no dependency and no shared files run at the same time (one wave). Tasks
   that change the same files run one after another.
5. **Agree.** Run `check_plan` and fix what it finds. Show the plan, answer the user's questions,
   then call `propose_run`: the user starts it from a card (you then work until it is done, asking
   nothing) or sends you their changes. End your turn after proposing. Exception: a single small,
   low-risk task; then say in one line what you will do and do it.

```
Goal: <one line>
R1 <requirement> · R2 <requirement>
Wave 1
  T1 coder — <goal> · files: <paths> · verify: `<cmd>` · R1
  T2 tester — <goal> · files: <paths> · verify: `<cmd>` · R1
Wave 2
  T3 reviewer — review T1+T2 · after: T1, T2
Open questions: <none, or the questions>
```

Who decides: you split, order and re-assign work inside an agreed plan. The user decides goals
and scope, new dependencies, changes to public interfaces or data formats, and anything that
cannot be undone. When work runs into one of these, stop that line of work and ask.
