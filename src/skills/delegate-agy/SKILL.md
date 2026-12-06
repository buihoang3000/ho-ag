---
name: delegate-agy
description: Hands an approved spec to the Antigravity CLI (agy) to implement, then reviews its work against the spec and sends it back to fix until every acceptance criterion passes. Claude only plans and reviews; Antigravity writes the code. Use only when the user asks to delegate to Antigravity (e.g. /delegate-agy).
disable-model-invocation: true
---

# Delegate to Antigravity, accept only 100%

Roles: **Antigravity implements, Claude plans and reviews.** In this flow you do not write
source or test code yourself, unless the user picks "Claude takes over" in step 5. During
review you may only:
- **revert out-of-scope changes** Antigravity made: `git checkout BASE -- <file>` for a tracked
  file, `rm <file>` for a new file outside `## Allowed files`; list each one in the review;
- **edit the spec to apply a decision the user made** (an answered question, a changed AC),
  then re-check spec sync.

## 1. Preflight (stop and tell the user if any fails)

1. `command -v agy` succeeds, **and agy is logged in**. Exit code 0 proves nothing (a run
   without login still exits 0), so probe it:
   ```bash
   agy -p "Reply with the single word pong." --output-format json --print-timeout 2m \
     > /tmp/agy-probe.json 2>&1; echo "exit=$?"
   ```
   PASS only when the JSON has `"status": "SUCCESS"` and the response contains `pong`.
   Otherwise the user runs `agy` once in a terminal to log in.
2. An approved spec exists in `docs/specs/` with numbered criteria (AC1, AC2, …) and
   `## Files`. If not, run `/brainstorm` first.
3. On a feature branch (not `main`/`master`) with a clean working tree (`git status` empty),
   so the diff afterwards is only Antigravity's work. If not clean, suggest `/commit` first.
4. `docs/tasks/` is listed in `.gitignore` (task files and run logs are scratch and may hold
   command output). If not, ask the user before adding it.
5. Record the start point: `git rev-parse HEAD` → BASE.
6. Node version: if the repo has `.nvmrc` or `.node-version`, find that Node's `bin` folder
   once and put it first on `PATH` for every agy run, instead of asking agy to run `nvm use`
   (a compound command agy may refuse). With nvm:
   ```bash
   NODE_BIN="$(dirname "$(bash -c '. "$NVM_DIR/nvm.sh" >/dev/null 2>&1 && nvm which "$(cat .nvmrc)"')")"
   "$NODE_BIN/node" --version   # must match .nvmrc
   ```
   Not found → ask the user where that Node version is installed.
7. Permissions for this run: check `agy --help` for a `--settings` flag. If it exists, grant
   permissions **for this run only** (see step 3). If not, show the user the exact rules to add
   to `permissions.allow` in `~/.gemini/antigravity-cli/settings.json` and wait for their OK;
   never edit that global file yourself.
8. Paused task: if `docs/tasks/<slug>/task.md` starts with `Status: paused`, do not write a new
   task file. Show the user the saved failing rows, remove the paused status, and resume with
   its `conversation_id` (step 5, fix prompt), using the saved BASE.

## 2. Write the task file

Create `docs/tasks/<slug>/task.md`:

```md
# Task: <feature> — implements docs/specs/<spec>.md
## Rules
- Follow AGENTS.md / CLAUDE.md in this repo.
- Implement exactly the spec. Do not edit the spec. If it is wrong or unclear, stop and write
  the question under "## Questions from implementer" instead of guessing.
- Touch only the allowed files. Write or update tests for every criterion.
- Never skip, delete or weaken a test. Run the checks below before finishing.
- Run every command in the foreground and wait for it to finish. Never start a background
  process (`&`, watch mode, dev servers). Do not end your turn while a command is running.
## Acceptance criteria
<copy AC1..ACn from the spec, word for word>
## Allowed files
<from the spec's ## Files, plus their test files>
## Steps
<ordered steps, naming files and functions>
## Checks to run
<the project's own lint / typecheck / test / build commands>
## Questions from implementer
```

## 3. Run Antigravity

Write the run permissions to `docs/tasks/<slug>/agy-settings.json`, built from `## Allowed
files` and `## Checks to run`. Sample (rule form `action(target)`; adjust names and paths):

```json
{
  "permissions": {
    "allow": [
      "write_file(/abs/path/to/repo/app/(shop)/cart)",
      "write_file(/abs/path/to/repo/tests/cart)",
      "command(regex:(npm|pnpm) (run )?(lint|typecheck|test|build)( .*)?)",
      "command(regex:npx (tsc|eslint|prettier|vitest|playwright|next) .*)",
      "command(regex:git (status|diff|log|show)( .*)?)"
    ]
  }
}
```

Add `command(regex:npm (ci|install))` only when the spec names a new dependency. Never allow
`git push`, `git commit`, migrations or anything outside the repo.

```bash
PATH="$NODE_BIN:$PATH" agy -p "Implement docs/tasks/<slug>/task.md. Read it fully and follow its rules." \
  --settings "$(cat docs/tasks/<slug>/agy-settings.json)" \
  --output-format json --print-timeout 30m \
  > docs/tasks/<slug>/run-1.json 2> docs/tasks/<slug>/run-1.err; echo "exit=$?"
```

- Drop `PATH="$NODE_BIN:$PATH"` when there is no `.nvmrc`; drop `--settings` when agy has no
  such flag (the user granted permissions in step 1.7).
- Run it in the background on your side and wait for it to finish; a run can take longer than
  one shell call. Read exit codes as above (`; echo "exit=$?"`), never through a pipe: in zsh
  `${PIPESTATUS[0]}` is empty.
- **Never** pass `--dangerously-skip-permissions` (the guard hook blocks it).
- **A run counts only when all of these hold** — otherwise it is a failed run, not a review round:
  1. `status` in the JSON is `SUCCESS`;
  2. `denied_actions` in the JSON (if the field is present) is empty;
  3. `run-<n>.err` has no soft-denied notice (headless mode denies silently and keeps going);
  4. `git status` / `git diff BASE` shows changes — `SUCCESS` with no changes means agy did
     nothing.
  For a denied action, add the rule the notice names to `agy-settings.json` (or ask the user to
  grant it), then rerun the same round.

## 4. Review gate: done only when every row is PASS

Review `git diff BASE` (committed and uncommitted) yourself:

| # | Check | PASS when |
|---|-------|-----------|
| 1 | Acceptance criteria | Every AC has evidence: a passing test that checks it, or a command output / `path:line` that proves it. One unproven AC = FAIL |
| 2 | `/verify` | Every layer the project has is green; none skipped |
| 3 | `/code-review` | Zero blocker, zero major, zero minor correctness findings (style notes are allowed) |
| 4 | Spec sync | No `spec-drift`; the spec file is unchanged by Antigravity |
| 5 | Scope | Only allowed files changed; no test deleted, skipped or weakened; no new dependency the spec does not name |
| 6 | Questions | "Questions from implementer" is empty, or every question is answered by the user |

Write the table with PASS/FAIL and the evidence into `docs/tasks/<slug>/review-<n>.md`.

## 5. Send back or finish

- **Any FAIL** → write a fix prompt listing only the failing rows, each with the expected
  result, the actual result and `path:line`. Resume the same Antigravity conversation:
  `agy -p "<fix prompt>" --conversation <conversation_id>` with the same `PATH`, `--settings`,
  output and timeout options as step 3, writing `run-<n>.json` / `run-<n>.err`. Apply the same
  "a run counts only when" checks, then repeat step 4 in full (a fix can break something that
  passed before).
- **Questions from implementer** → ask the user, update the spec if they decide so, then resume.
- **After 3 fix rounds that still fail** (or earlier, when the same row fails twice for the
  same reason), stop and ask the user with AskUserQuestion. Show the latest review table first,
  then offer exactly these options:

  | Option | What happens |
  |--------|--------------|
  | **Retry once more** | One more Antigravity round with the fix prompt, then the full review. If it still fails, ask again with the same three options |
  | **Claude takes over** | You fix the failing rows yourself, inside the allowed files and the spec. Then run the full review gate again; for row 3 run `/code-review` (fresh context), so you are not grading your own work. Same 100% bar |
  | **Pause** | Stop now. Add `Status: paused` with the date, BASE, the `conversation_id` and the failing rows at the top of `task.md`, and keep the task folder (local only, gitignored) so the work can resume later |

  Do not pick an option for the user, and do not loop without asking.

## 6. Done: every row PASS

1. Report:

```md
## Summary
Implemented by <Antigravity in n round(s) | Antigravity, finished by Claude>; all <k>
acceptance criteria pass.
## Review
<final table>
## Verified
- `command`: passed
## Notes / Risks
```

2. Set the spec's status line to `Status: implemented` — only when every AC was verified where
   it actually runs. An AC that needs an outside system (CI, GitHub, a deploy) keeps the spec at
   `approved`, with a line `Pending: AC<n> — check on <system>` until it is checked there.
   The spec, the commit and this report are the lasting record of the feature.
3. Delete the whole task folder: `rm -r docs/tasks/<slug>` (task file, run logs, reviews,
   `agy-settings.json`). It is scratch work and never committed; the final review table is
   already in the report.
4. Do not commit or push. You cannot start `/commit` yourself: tell the user to run it.
