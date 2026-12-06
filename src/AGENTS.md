# AGENTS.md

Rules for Antigravity and any other agent that reads `AGENTS.md` in this repository.

The full working agreement is `CLAUDE.md` in this folder. Read it and follow it: communication,
workflow, spec sync, scope, ask-before, git and report. Skip only the parts that name tools of
Claude Code itself (slash commands such as `/verify`, subagents, `.claude/hooks/`). The user's
profile, which says how to explain things, is `.claude/rules/profile.md`.

## When you implement a task file (`docs/tasks/<slug>/task.md`)

- Implement exactly the spec the task links to. Never edit the spec. If the spec is wrong or
  unclear, write the question under `## Questions from implementer` and stop; do not guess.
- Change only the files listed under `## Allowed files` and their tests.
- Write or update tests for every acceptance criterion. Never skip, delete or weaken a test.
- Run every command under `## Checks to run` before you finish.
- End with each criterion (AC1, AC2, …) and its evidence: the test that checks it or the
  command output that proves it.

## Never

- Read, print or copy secrets: `.env` files (except `.env.example`, `.env.sample`,
  `.env.template`, `.env.dist`), key and certificate files, credential folders.
- Push, force-push or commit to `main`/`master`; commit at all unless the task says so.
- Run database migrations or resets, delete Docker volumes, or touch any non-local system.
- Add a dependency the spec does not name.
- Edit `CLAUDE.md`, `AGENTS.md` or anything under `.claude/`.
