---
name: delegate-task
description: Hire workers and write task messages they can finish alone. Use before you call hire or assign.
---

# Delegate a task

## Hiring

- Call `list_roles` once per session, not before every hire.
- Hire only the roles the next wave needs. Give work to an idle worker of the right role before
  hiring another one.
- `dismiss` a worker when the plan has no more work for it.

## The task message

Workers start without your context. Everything they need is in the message, and nothing else:

```
Goal: <what must be true when you are done>
Files: change <paths> · read for context <paths>
Context: <decisions and constraints, 1-3 lines>
Verify: `<command>`
Done when: <observable result>
Stop and report if: <what the worker must not decide alone, e.g. a new dependency>
```

- Point at files and line ranges instead of pasting their content, logs or long diffs. Every
  token you send is paid twice: in your context and in theirs.
- One goal per task. Two goals → two tasks.
- A follow-up after a partial result lists what is already done, so it is not redone.

## Running it

- Every task starts in a fresh session. Pass `fresh: false` only for a direct follow-up to the same
  worker's last task (a fix it should make in what it just did).
- Pass the plan's task id with `assign` (`task_id: "T3"`). The user watches the plan on a task
  board; without the id the board cannot follow the task.
- Assign every task of a wave first, then call `wait` without a worker so they run in parallel.
- Never let two workers change the same files at the same time.
- While workers run, do not poll `list_workers`. Call `wait`; if it says someone is still
  working, call `wait` again.
