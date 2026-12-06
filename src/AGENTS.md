# AGENTS.md

Rules for any coding agent that reads `AGENTS.md` in this repository (Cursor, Codex,
Antigravity, …).

The full working agreement is `CLAUDE.md` in this folder. Read it and follow it: communication,
workflow, spec sync, scope, ask-before, git and report. Skip only the parts that name tools of
Claude Code itself (slash commands such as `/verify`, subagents, `.claude/hooks/`). The user's
profile, which says how to explain things, is `.claude/rules/profile.md`.

## When you implement a spec (`docs/specs/…`)

- Implement exactly the spec. If it is wrong or unclear, ask instead of guessing; when the
  spec changes, update it in the same change (see "Spec and code stay in sync" in `CLAUDE.md`).
- Write or update tests for every acceptance criterion. Never skip, delete or weaken a test.
- Run commands in the foreground and wait for them; do not start background processes.
- End with each criterion (AC1, AC2, …) and its evidence: the test that checks it or the
  command output that proves it.

## Never

- Read, print or copy secrets: `.env` files (except `.env.example`, `.env.sample`,
  `.env.template`, `.env.dist`), key and certificate files, credential folders.
- Push, force-push or commit to `main`/`master`; commit at all unless the task says so.
- Run database migrations or resets, delete Docker volumes, or touch any non-local system.
- Add a dependency the spec does not name.
- Edit `CLAUDE.md`, `AGENTS.md` or anything under `.claude/`.
