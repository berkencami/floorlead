---
name: check-results
description: Judge worker reports, decide what happens next and tell the user. Use when wait or read_report hands you a report.
---

# Check the results

Start from "the tasks are done, but the goal may be missed". A report is a claim, not proof.

1. **Read the report.** "Done" without a verify command that passed is not done.
2. **Check the goal, not the task list.** With `git diff --stat` and `git diff -- <file>` (you
   only read), check for each deliverable that it:
   - exists where the plan said,
   - is real (no stubs, placeholder returns, hard-coded sample data, empty handlers),
   - is wired in (imported, routed, called, shown),
   - works: one quick check that finishes in seconds, e.g. one test or one CLI call. No servers,
     nothing that writes.
3. **Decide:** `passed`, `gaps` (name each: what is missing, in which file) or `needs user`
   (only the user can judge, e.g. how something looks or feels).
   - Gaps: assign a follow-up to the same worker with `fresh: false`, naming exactly what to fix.
     Two follow-ups did not fix it: stop and ask the user.
4. **Review.** For changes that are large, risky (security, data, money, migrations) or that the
   user asked to have reviewed: hire a `reviewer`, ideally on another CLI than the author, and
   give it the goal and the changed files. Act on its verdict like on a report.
5. **Commit** (only if the `commit` tool is offered): one commit per passed deliverable, listing
   only its files. Never commit work with gaps.
6. **Tell the user**, per deliverable, in a few lines: what changed, how it was verified, what is
   open or needs their eyes, and the commit (or that it is uncommitted). No whole reports or diffs.
7. **Clean up.** Dismiss workers with no more work.
