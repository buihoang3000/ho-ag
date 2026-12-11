---
name: experiment
description: Experiment mode — tries an idea as fast as possible on a throw-away exp/ branch to see whether it works, skipping the standard process (spec, TDD, tests, coverage, review), then lets the user redo it the standard way or drop it. Use only when the user asks for it (e.g. /experiment <idea>).
disable-model-invocation: true
argument-hint: "<the idea to try>"
---

# Experiment: find out fast, then redo properly or drop

The idea to try: $ARGUMENTS

The standard process in `CLAUDE.md` is the default. This mode exists to answer one question
quickly. Its code is **never** merged into real work: if the idea is good, it is redone the
standard way.

## Always, even here

- The guard hooks, secrets rules and "ask before" rules apply (no production systems, no
  commits to `main`, installing packages still asks).
- Reply in Vietnamese.

## 1. Hypothesis

Write one line from the user's request: `Muốn biết: <question> · Thành công khi: <what we
will see>`. Ask at most one question, and only if the request does not say what success looks
like.

## 2. Branch

1. `git status --porcelain`. Uncommitted changes on the current branch → ask the user:
   bring them into the experiment / stash them (`git stash`) / stop. Never decide yourself.
2. `git switch -c exp/<short-slug>` from the current branch. Note the current branch → BASE.

## 3. Build the fastest thing that answers the hypothesis

Skip on purpose: spec, TDD, `test-writer`, coverage, responsive checks, `/verify`,
`/ho-review`. Allowed: hard-coded data, mocks, a single file, copy-paste, `// TODO`. Keep it
as small as the question allows. You may commit on the `exp/` branch yourself, as often as
useful (`chore(exp): <what>`); never on any other branch.

When you commit, stage **only the files this experiment created or changed**
(`git add <paths>`), never `git add -A` or `git add .`: that would sweep the user's own
untracked files (e.g. `.claude/verify-commands`, local notes) onto the `exp/` branch, and they
would vanish from the working tree when switching back — and be lost if the branch is
deleted. Leave `.claude/` alone.

## 4. Check

Run just enough to answer the hypothesis — start the app, run the script, call the endpoint —
and show the user the evidence (output, screenshot, numbers). Say plainly whether the success
condition was met, partly met or not met.

## 5. Decide (ask the user)

Commit the experiment's own files on the `exp/` branch first (`chore(exp): …`, explicit paths),
so nothing is lost when switching.
Then ask with AskUserQuestion:

| Option | What you do |
|--------|-------------|
| **Làm chuẩn lại** (redo it the standard way) | Write `docs/experiments/<YYYY-MM-DD>-<slug>.md` (hypothesis, result, what worked, decisions, pitfalls). `git switch <BASE>`, `git switch -c feat/<slug>`, then run `/brainstorm` with that note as input and follow the standard process. The `exp/` code is a reference only: do not merge, rebase or cherry-pick it; any piece you reuse is rewritten test-first and reviewed. When the standard work is done, ask whether to delete the `exp/` branch. |
| **Thử tiếp** (another round) | Back to step 3 on the same branch. |
| **Bỏ** (drop it) | Ask whether to keep a short note (`docs/experiments/<date>-<slug>.md`: what was tried, why it was dropped) so it is not tried again blindly. `git switch <BASE>`, write the note there if wanted, then confirm with the user and `git branch -D exp/<slug>`. |

## Report

```md
## Experiment
Muốn biết: … · Thành công khi: …
Result: met | partly | not met — <evidence>
Branch: exp/<slug> (<kept | deleted>)
Decision: <redo standard (feat/<slug>) | another round | dropped>
## Notes
- <note file, if any>
```
