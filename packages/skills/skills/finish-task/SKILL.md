---
name: finish-task
description: Check your work and write the final report the Office Manager reads. Use before you end any task, and also when you are blocked.
---

# Finish the task

1. **Verify.** Run the command the task names (or the tests for what you changed). Fix only
   failures your own change caused; after three attempts at the same failure, stop and report it.
2. **Check your scope.** `git status --short` (reading is allowed). Only the files you meant to
   change should be listed. Undo accidental edits by editing the file back; never use git to
   undo. Leave no new TODO or FIXME without saying why under Open.
3. **Report.** Your final message is the report, at most 150 words, in exactly this shape:

```
Result: done | partly done | blocked — <one specific line>
Changes: <path> — <why> (one line per file)
Verified: `<command>` → <outcome, e.g. 42 passed, 0 failed>
Open: <what is left, risks, questions for the manager; or "none">
```

- The Result line says what now works, e.g. "CSV export of the orders table, with escaping",
  not "export implemented".
- No logs, diffs or file contents in the report. The manager can read the files.
- Blocked: say what is missing and what you tried.
- A step was denied, or a package would not install: say which and why it was needed. Never
  switch to a similarly named package instead.
