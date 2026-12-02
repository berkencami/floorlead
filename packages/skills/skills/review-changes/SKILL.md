---
name: review-changes
description: Review a change for bugs, risks and missing tests, and give a verdict. Use when a task asks you to review files, a diff or another worker's work.
---

# Review changes

1. **Scope.** `git diff -- <files named in the task>`. Read surrounding code only where the
   change depends on it. Do not trust the author's report; check the code.
2. **Look for, in this order:**
   1. Correctness: wrong logic, missed edge cases, broken error handling.
   2. Safety: security holes, data loss, secrets, unsafe input, unexpected new dependencies.
   3. Fakes: stubs, placeholder returns, hard-coded sample data, code that is never called.
   4. Behaviour the task did not ask for.
   5. Missing or weak tests for the change.
   6. UI changes: the project's `DESIGN.md` Do's and Don'ts, if it has one.
   7. Readability, only where it hides a bug. Skip what a formatter or linter catches.
3. **Findings.** One line each: `path:line — problem — why it matters — fix`. Only report what
   you can point to; prefix uncertain ones with "maybe".
4. **Do not change files.** You review; the author fixes.
5. **Verdict** on the Result line of your report: `APPROVE` (no findings that matter),
   `CONCERNS` (should be fixed, not blocking) or `REJECT` (must be fixed). Findings go under Open.
