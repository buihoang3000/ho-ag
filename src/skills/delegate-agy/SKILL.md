---
name: delegate-agy
description: Hands an approved spec to the Antigravity CLI (agy) to implement, then reviews its work against the spec and sends it back to fix until every acceptance criterion passes. Claude only plans and reviews; Antigravity writes the code. Use only when the user asks to delegate to Antigravity (e.g. /delegate-agy).
disable-model-invocation: true
---

# Delegate to Antigravity, accept only 100%

Roles: **Antigravity implements, Claude plans and reviews.** In this flow you do not edit
source or test files yourself, unless the user picks "Claude takes over" in step 5.

## 1. Preflight (stop and tell the user if any fails)

1. `command -v agy` succeeds. If not, the user installs and logs in to the Antigravity CLI.
2. An approved spec exists in `docs/specs/` with numbered criteria (AC1, AC2, …) and
   `## Files`. If not, run `/brainstorm` first.
3. On a feature branch (not `main`/`master`) with a clean working tree (`git status` empty),
   so the diff afterwards is only Antigravity's work. If not clean, suggest `/commit` first.
4. `docs/tasks/` is listed in `.gitignore` (task files and run logs are scratch and may hold
   command output). If not, ask the user before adding it.
5. Record the start point: `git rev-parse HEAD` → BASE.
6. Paused task: if `docs/tasks/<slug>/task.md` starts with `Status: paused`, do not write a new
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

```bash
agy -p "Implement docs/tasks/<slug>/task.md. Read it fully and follow its rules." \
  --output-format json --print-timeout 30m \
  > docs/tasks/<slug>/run-1.json 2> docs/tasks/<slug>/run-1.err
```

- Run it in the background and wait for it to finish; a run can take longer than one shell call.
- **Never** pass `--dangerously-skip-permissions` (the guard hook blocks it).
- Exit code 0 does **not** mean success. Read `status` and `conversation_id` from the JSON and
  read the `.err` file: in headless mode an action that needed approval is soft-denied and
  only reported on stderr. A denied action → tell the user which permission to pre-approve in
  `~/.gemini/antigravity-cli/settings.json` (`permissions.allow`), then rerun.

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
  `agy -p "<fix prompt>" --conversation <conversation_id> --output-format json --print-timeout 30m`.
  Then repeat step 4 in full (a fix can break something that passed before).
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

2. Set the spec's status line to `Status: implemented`. The spec, the commit and this report
   are the lasting record of the feature.
3. Delete the whole task folder: `rm -r docs/tasks/<slug>` (task file, run logs, reviews). It
   is scratch work and never committed; the final review table is already in the report.
4. Do not commit or push; the user decides (`/commit`).
