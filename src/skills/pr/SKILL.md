---
name: pr
description: Pushes the current feature branch and opens (or updates) a GitHub pull request whose description follows the ho-ag standard — spec link, acceptance criteria mapped to tests, verification and diff-coverage results, review verdict, pending checks. Checks the GitHub CLI and its login first. Use only when the user asks for it (e.g. /pr).
disable-model-invocation: true
---

# Push and open a pull request

The user asked to push and open a PR; that is all this skill does. Do not merge, enable
auto-merge, approve, or change repository settings. Never force-push.

## 1. Preflight (stop and tell the user if any fails)

Read exit codes as `<cmd> > /tmp/pr-check.log 2>&1; echo "exit=$?"`, never through a pipe.

1. **GitHub CLI installed**: `gh --version`. Missing → the user installs it
   (`brew install gh`), then runs `gh auth login`.
2. **Logged in**: `gh auth status` exits 0. Not logged in → the user runs `gh auth login`
   themselves (never ask for or handle a token). If it reports missing scopes for this repo,
   the user runs `gh auth refresh -s repo`.
3. **The remote is on GitHub and reachable**: `gh repo view --json nameWithOwner,defaultBranchRef`
   succeeds. Note the default branch → BASE (usually `main`).
4. **On a feature branch**: `git branch --show-current` is not BASE, `main` or `master`.
   Otherwise stop and suggest a branch name. An `exp/` branch is an experiment: stop — its
   code is redone the standard way first (`/experiment`, "Làm chuẩn lại"), never opened as a
   PR.
5. **Everything is committed**: `git status --porcelain` is empty. Otherwise stop: "run
   `/commit` first" (you cannot start `/commit` yourself).
6. **Verified on this exact commit**: `/verify` ran in this session after the last change. If
   not, run `/verify` now. Then:
   - lint, typecheck, tests or build **failing** → stop: these are defects, they cannot be
     accepted;
   - **diff coverage below the minimum** is a threshold, not a defect: if the user accepted it
     in this session ("Accept the risk"), go on and list it in the PR under **Risks** with the
     numbers (e.g. `accepted: diff coverage 72% < 80% — <reason>`); with no decision yet, ask
     the user: add tests now (recommended) / accept with a reason / stop;
   - a `Not run` layer is allowed but goes into the PR and makes it a draft.
7. **Reviewed**: `/ho-review` ran on this diff (if not, run it now, passing `task:`, `spec:`
   and the `evidence:` from step 6 — it cannot see this conversation), and each finding was
   handled in the review → fix loop of `CLAUDE.md`:
   - **blocker** left → stop: a blocker cannot be accepted;
   - **major** the user accepted in this session ("Accept the risk") → go on; it goes into the
     PR under **Risks**, marked `accepted major`, with the user's reason;
   - **major** with no decision in this session (e.g. `/pr` runs in a new session) → ask the
     user with AskUserQuestion: fix it now (recommended) / accept the risk (give a reason) /
     stop. Never treat silence as acceptance;
   - minors and risks the user accepted → **Risks**; findings chosen as "Later" → **Notes**.
8. **Existing PR**: `gh pr view --json number,url,state,isDraft` for this branch.
   - open → you will push and update it (step 4);
   - merged or closed → stop and ask the user (new branch, or reopen);
   - none → you will create one.

## 2. Push

```bash
git push -u origin "$(git branch --show-current)"; echo "exit=$?"
```

This asks the user for approval (ask rule). Rejected as non-fast-forward → stop and explain
(someone else pushed); propose `git pull --rebase origin <branch>` and wait for the user's
OK. Never `--force` (denied) and never push BASE (blocked).

## 3. Write the PR

**Title** (Conventional Commits, English, ≤ 72 chars): one commit on the branch → its
subject; several → `<type>(<scope>): <summary>` covering them, using the most significant
type (`feat` > `fix` > `refactor` > `perf` > `test` > `docs` > `chore`). Add `!` for a
breaking change.

**Body**: write it to `/tmp/pr-body.md` from what this session actually ran — never invent
results. Leave out a section that does not apply and say why in one line.

```md
## Summary
<2–4 lines: what changes for the user or the API, and why>

## Spec
`docs/specs/<file>.md` — Status: <approved | implemented>   (or: no spec — <reason>)

## Acceptance criteria
| AC | Covered by | Result |
|----|-----------|--------|
| AC1 | `cart.test.tsx` › "adds an item" | ✅ |
| AC2 | e2e `checkout.spec.ts` | ⏳ CI |

## Verification
- `pnpm lint`: passed
- `pnpm typecheck`: passed
- `pnpm test`: 142 passed
- Diff coverage: 46/52 changed lines = 88.5% (min 80%)
- Responsive: 320 / 768 / 1440 passed   (or: Not run — <reason>)
- Not run: <layer> — <reason>

## Review
`/ho-review`: <approve | needs changes> — fixed: <n> · accepted: <n> (see Risks) · later: <n> (see Notes)

## Pending
- AC2 — check on CI
- <anything the user must check by hand>

## Risks
- accepted major — <finding, path:line> — <the user's reason>
- <migrations on existing data, breaking changes, other accepted risks with the reason>

## Notes
- <follow-ups, things reviewers should know>
```

No AI attribution anywhere (no "Generated with", no `Co-Authored-By`).

**Draft** when any of these hold: an AC is pending, a verification layer is `Not run`, or the
user asked for a draft. Otherwise ready for review.

## 4. Create or update

- **New PR**:
  ```bash
  gh pr create --base <BASE> --head "$(git branch --show-current)" \
    --title "<title>" --body-file /tmp/pr-body.md [--draft]; echo "exit=$?"
  ```
- **Existing open PR**: `gh pr edit <number> --title "<title>" --body-file /tmp/pr-body.md`.
  If it is a draft and nothing is pending any more, ask before `gh pr ready <number>`.

Both ask the user for approval (ask rules).

## 5. Report

```md
## PR
<url> — <created | updated>, <draft | ready for review>
## Pushed
<branch> → origin (<n> commits)
## Pending
- <what still has to pass on CI or be checked by hand>
```

If the `ship` plugin is installed, mention that `/steward` can watch the PR's CI and review
comments. Do not start it yourself.
