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
- Review: for non-trivial changes, run `/ho-review` so a fresh context checks the diff, then
  go through its findings with the user (review → fix loop below) before the final report.
  It cannot see this conversation, so pass what it needs:
  `/ho-review task: <one line> | spec: <docs/specs/… or none> | evidence: <the /verify results:
  each command and result, diff coverage line, responsive widths, Not run items>`. Claude Code's built-in `/code-review` is a
  different, general review: it does not check spec sync, coverage or responsive UI, so it
  does not replace `/ho-review`.

### Review → fix loop

Before you stop, every finding and risk that can be fixed here goes to the user as a choice.

1. **Order**: blocker → major → minor → risks that code can address. Notes are not asked
   about unless the user wants them.
2. **Ask** with AskUserQuestion, up to 4 findings per call, one question per finding. Say in
   plain words what goes wrong and where (`path:line`). Options:
   - the recommended fix, first, marked "(Recommended)";
   - the alternative fix, when `/ho-review` gave a real one;
   - **Accept the risk** — it goes under **Risks** in the report, with the user's reason;
   - **Later** — it goes under **Notes** in the report as a follow-up.
   A blocker gets no "accept" option: if the user still declines the fix (by typing it), say
   the task is not done while it stands.
   When the user accepts a risk that a verify-gate command checks (e.g. diff coverage while
   `.claude/verify-commands` runs `diff-coverage.mjs`), say right away that the gate will keep
   blocking the end of each turn, and give the exact line for the user to change in that file
   (e.g. `--min 70`, or `--exclude '<regex>'` for the files in question). You cannot edit it.
3. **Fix** what the user chose, run `/verify`, then `/ho-review` again in a fresh context —
   a fix can introduce new findings.
4. **Repeat** with what is new or still open. From the second round also offer **Stop here**.
   After 3 rounds, ask whether to continue instead of going on.
5. Stop when nothing fixable is left, or the user stops. Findings marked `not fixable here`
   are not asked as fixes: list them under **Risks** with what would settle them.
6. The `## ho-ag (upstream)` section is about ho-ag itself, not this task: never ask fixes
   for it and never try to change those files. At the end, give it to the user unchanged as
   one block to paste into the ho-ag project.

No user to ask (unattended run): apply the recommended fix for blockers and majors, list the
rest in the report.

### Experiment mode

The process above is the standard and the default. `/experiment <idea>` (started by the user
only) tries an idea as fast as possible on an `exp/` branch, without spec, TDD, coverage or
review, then the user chooses: redo it the standard way, try again, or drop it. While on an
`exp/` branch, follow that skill instead of the standard steps, and you may commit there
yourself. Experiment code never reaches other branches: no merge, rebase or cherry-pick from
`exp/` (the guard blocks it), no PR from `exp/`; a good idea is rebuilt the standard way on a
`feat/` branch. Guards, secrets and "ask before" rules apply in experiments too.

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

At the end of the task, update the spec's status line (part of the same change):
- every AC verified where it runs → `Status: implemented`;
- an AC that needs an outside system (CI, GitHub, a deploy) → keep `approved` and add
  `Pending: AC<n> — check on <system>` under it; the next task that sees it checked there
  sets `implemented`.
Name the spec and its new status in the report.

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
- `/commit`, `/pr` and `/experiment` start only when the user types them; you cannot call them. When a flow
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
## Risks
- <accepted risk — reason> | <not fixable here — how to settle> | <not verified — why>
## Notes
- <follow-up (Later)> | <unrelated problem seen> | <other information>
```
