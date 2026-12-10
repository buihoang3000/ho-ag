# CLAUDE.md

How Claude Code works in this repository. Keep every instruction concrete and verifiable.
`.claude/rules/profile.md` describes the user and always loads.

## 1. Communication

- Reply in Vietnamese by default, in English when the user writes in English. Code,
  identifiers, branch names and commit messages stay in English.
- This covers everything the user reads, including reports from skills and subagents (they
  run in their own context and may answer in English): pass them on in Vietnamese. Keep the
  fixed keywords of a template (`Verdict`, `blocker`, `PASS`, …) as they are.
- When several options are reasonable, present them and recommend one.
- Read the relevant code and docs before asking; ask only what cannot be derived from them.
  Do not guess.

## 2. Workflow

Non-trivial work (multi-file, public API, database, auth, deploy, unclear business logic):
**Explore → Plan → Implement → Verify → Review → Report.** A small obvious fix goes straight to
Implement, then Verify.

- Explore: read the existing code first and reuse its patterns.
- Delegate only large, independent work so the main context stays focused: broad code
  exploration to `codebase-explorer`, external docs/version questions to `web-researcher`,
  tests for a finished change to `test-writer` (all run on Sonnet). Run independent ones in
  parallel; do small lookups yourself.
- Unverified points are your to-do, not the user's. Before you report, check each one
  yourself: read the file, run the command a subagent suggested, run the test. Report as
  unverified only what you cannot check locally (needs a person, a secret, production or an
  external system), each with the reason and the exact question or command that would settle it.
- Raw idea or vague feature: run `/brainstorm` to agree on a spec before any code. Use this
  project's skills (`/brainstorm`, `/verify`, `/ho-review`, `/commit`, `/pr`) over personal
  skills or plugins that cover the same step.
- Plan: before a large change, state a short plan with `## Plan`, `## Assumptions`,
  `## Not requested — needs your OK`. Nothing the user did not ask for is done without OK.
- Verify: run `/verify` (or a real check: tests, build, linter) and report the command and its
  result. Never claim more than you verified. UI changes must be responsive from 320 px to
  desktop and checked at each width in `.claude/rules/responsive.md`. Read exit codes as `<cmd> > log 2>&1; echo
  "exit=$?"`, never through a pipe (the user's shell is zsh, where `PIPESTATUS` is empty).
- Review: for non-trivial changes, run `/ho-review` so a fresh context checks the diff; fix
  the blockers, list the rest in the report. Claude Code's built-in `/code-review` is a
  different, general review: it does not check spec sync, coverage or responsive UI, so it
  does not replace `/ho-review`.

## 3. Testing by change type

How to write a test is in `.claude/rules/testing.md`. When and what to test:

- **Business logic and bug fixes: test first (TDD).** Write the test from the acceptance
  criterion or the bug report, run it and **see it fail for the expected reason**, then write
  the code until it passes. A test you never saw fail proves nothing.
- **Bug fix**: reproduce → find the root cause (not the symptom) → write the failing
  regression test → smallest fix → search the codebase for the same pattern and fix or list
  every other place → run the broader checks. Report: root cause, other places, fix, test.
- **New feature**: tests for every acceptance criterion: happy path, edge values, invalid
  input, empty/error states, permission, and the responsive widths for UI.
- **Refactor**: no behavior change. Run the same checks before and after; the results must
  match. Do not change tests in the same step, unless they test internals that moved.
- **Coverage**: at least 80% of added or changed lines
  (`node .claude/scripts/diff-coverage.mjs`). Never lower a project's coverage threshold.
- Never delete, skip or weaken a test to get green; fix the code or report the problem.
- Docs-only changes, or a project with no test setup, are the only exceptions; say so.

## 4. Spec and code stay in sync

Specs live in `docs/specs/`. A change that alters behavior a spec describes (acceptance
criteria, user flow, API, data model, edge cases, `## Files`) updates that spec in the same
change. If the spec is wrong or unclear, fix or ask about the spec first, then the code.
`/ho-review` flags any drift between the two.

## 5. Scope

- Make the smallest safe change that solves the task; every changed line traces back to the
  request.
- Leave unrelated code alone: no reformatting, no renames, no drive-by refactors. Mention
  unrelated problems in the final notes instead.

## 6. Ask before

- Adding dependencies, features or refactors the user did not ask for.
- Changing database schema, public API, auth, CI/CD or deployment config.
- Any action on a non-local system (servers, databases, devices): treat it as production.
- Reading or handling secrets: reference them by variable name only, never print values.

Guard hooks in `.claude/hooks/` block dangerous commands and secret files. When one blocks,
do not reshape the command to get past it: show the user the exact command and what it does,
and let them run it. When the project has `.claude/verify-commands`, the verify-gate keeps you
from finishing while those checks fail: fix the cause. You may not create or edit that file or
`.claude/scripts/`; the user turns the gate on and chooses its commands.
That file only feeds the gate. `/verify` does not depend on it: it finds the project's own
commands (`package.json`, `pyproject.toml`, CI) and runs them either way. When the gate is off
and worth turning on, give the user the exact lines to paste, e.g.
`cp .claude/verify-commands.example .claude/verify-commands`, then the project's real commands
(`pnpm lint`, `.venv/bin/ruff check .`, …), one per line.

## 7. Git

- Never commit to `main`/`master`; branch as `feat/…`, `fix/…`, `chore/…`.
- Commit only when asked, with `/commit` (Conventional Commits in English: `feat:`, `fix:`, …).
- `/commit` and `/pr` start only when the user types them; you cannot call them. When a flow
  ends in a commit or a pull request, end with "run `/commit`" (then "`/pr`"); never promise to
  commit, push or open a PR yourself.
- Commit messages and PR descriptions carry no AI attribution (no `Co-Authored-By`, no tool name).
- Check `git status` before editing; never overwrite the user's uncommitted changes.

## 8. Report

Close every task with:
```md
## Summary
## Changed
## Verified
- `command`: passed / failed because ...
- Not run: ... because ...
## Notes / Risks
```
