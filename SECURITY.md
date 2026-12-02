# Security Policy

## Supported versions

Floorlead is in early development. Only the latest release receives security fixes.

## Reporting a vulnerability

Please **do not open a public issue**. Report it privately through
[GitHub's private vulnerability reporting](https://docs.github.com/en/code-security/security-advisories/guidance-on-reporting-and-writing-information-about-vulnerabilities/privately-reporting-a-security-vulnerability)
on this repository ("Security" tab → "Report a vulnerability").

Include what you found, how to reproduce it and the impact you expect. We aim to reply within a week.

## Scope

Floorlead runs third-party coding agents on your machine with your permissions. Its rules (no git
writes by agents, write scopes, file locks) are **accident prevention, not a security boundary**: an
agent that is determined to escape them can. See
[docs/DESIGN.md §8](docs/DESIGN.md#8-security-model) for the model and its known limits.

In scope: ways around these rules that we do not list as known limits, leaks of secrets (API keys are
never meant to be written to disk), and vulnerabilities in the app itself (IPC, renderer, updates).
