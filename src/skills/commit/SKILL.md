---
name: commit
description: Creates git commits for the current changes using Conventional Commits in English, split into focused commits when the changes cover more than one concern. Use only when the user asks to commit (e.g. /commit).
disable-model-invocation: true
---

# Commit: focused Conventional Commits

The user asked to commit; that is the only thing to do here. Do not push, open a PR, or make
extra code changes.

## 1. Check the state

1. `git branch --show-current`: on `main`/`master`, stop and propose a branch name
   (`feat/…`, `fix/…`, `chore/…`, `refactor/…`, `docs/…`); create it only after the user agrees.
2. `git status` and `git diff` + `git diff --cached`: read every change.
3. Stop and tell the user if you see: secret values, `.env` files (templates are fine), debug
   leftovers (`console.log`, `debugger`, `print(`, `System.out.println`), commented-out code,
   or large generated/binary files that should be in `.gitignore`.
4. If code changed since the last green `/verify` in this session, ask whether to run
   `/verify` first or commit as is.

## 2. Group the changes

One commit = one concern. If the changes cover several concerns (a feature plus an unrelated
fix, a refactor plus a behavior change), propose the split as a short list of
`<type>: <message>` → files, and wait for the user's OK. A single concern: go straight on.

## 3. Write the message

```
<type>(<optional scope>): <imperative summary, lowercase, no period, ≤ 72 chars>

<optional body: why the change was made, not what the diff shows; wrap at 72>
```

| type       | when                                         |
|------------|----------------------------------------------|
| `feat`     | new behavior for the user                    |
| `fix`      | bug fix                                      |
| `refactor` | code change with no behavior change          |
| `test`     | tests only                                   |
| `docs`     | documentation only                           |
| `chore`    | tooling, deps, config                        |
| `perf`     | performance improvement                      |
| `style`    | formatting only                              |

Scope is the area touched (`auth`, `web`, `api`, `db`). Add `!` and a `BREAKING CHANGE:` footer
for breaking API or schema changes.

## 4. Commit

- Stage exactly the files of that commit (`git add <paths>`); never `git add -A` blindly.
- Never use `--no-verify`: if a pre-commit hook (husky, lint-staged) fails, fix the cause or
  report it.
- No AI attribution: no `Co-Authored-By` trailer, no model or tool name in the message.
- Never amend or rewrite commits that are already pushed.
- After committing, show `git log --oneline -n <count>`.
