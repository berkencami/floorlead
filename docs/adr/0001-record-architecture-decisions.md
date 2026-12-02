# 1. Record architecture decisions

- Status: Accepted
- Date: 2026-11-26

## Context

Design documents drift away from the code when decisions are only discussed in chat or in pull request
comments. Our previous project had exactly this problem: its plan said one thing and its code did another.

## Decision

We record significant decisions as Architecture Decision Records in `docs/adr/`, numbered
`NNNN-short-title.md`. Each record has a status (`Proposed`, `Accepted`, `Superseded by NNNN`), a date, the
context, the decision and its consequences. Records are not edited after they are accepted; a new record
supersedes an old one.

`docs/DESIGN.md` describes the current design and links to the records behind it.

## Consequences

- A pull request that changes a recorded decision must add a new record.
- The pull request template asks whether the design document or an ADR needs an update.
