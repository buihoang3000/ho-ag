---
name: verify
description: Runs the project's own verification commands (lint, typecheck, unit tests, build, e2e) for Node/Next.js, Spring Boot and FastAPI projects and reports the evidence. Use before reporting a coding task as done, or when the user asks to verify. Do not re-run for a commit/push/PR request when nothing changed since the last green run.
---

# Verify: run the project's checks, report evidence

## 1. Find the commands

Use only commands the project defines; never invent one. Look in this order and stop at the
first source that covers a layer:

| Stack            | Where to look                                    | Typical layers                          |
|------------------|--------------------------------------------------|-----------------------------------------|
| Node / Next.js   | `package.json` scripts; lockfile picks the tool (`pnpm-lock.yaml` → pnpm, `yarn.lock` → yarn, else npm) | `lint`, `typecheck` (or `tsc --noEmit`), `test`, `build`, `e2e` |
| Spring Boot      | `mvnw` / `pom.xml`, `gradlew` / `build.gradle*`  | `./mvnw verify` or `./gradlew build`    |
| FastAPI / Python | `pyproject.toml`, `pytest.ini`, `ruff.toml`      | `ruff check`, `pytest`                  |
| Any              | CI config (`.github/workflows/`), `Makefile`, README | whatever CI runs                   |

In a monorepo, run the checks of every package the change touches, plus packages that import
from it.

## 2. Run every layer

Run each layer in full, not only the tests near the change: lint/format → typecheck → unit
tests → build → e2e. `next build` counts: it catches server/client component and route errors
that `tsc` misses. Run e2e under a time limit (`timeout 600 <cmd>`) so a hanging browser cannot
stall the session.

- **Responsive**: when the diff touches UI (components, pages, styles), run the overflow
  check and look at the screenshots described in `.claude/rules/responsive.md` for every page
  the change touches, and report each width. Needs the app running (dev server or `next
  start`) and Playwright; without them report `Not run: responsive — <reason>`.
- **Coverage of changed lines**: run the unit tests with coverage in lcov (Vitest/Jest/
  coverage.py) or JaCoCo XML (Spring), then
  `node .claude/scripts/diff-coverage.mjs --report <file> --min 80`. Report its line (covered /
  total, %), the uncovered ranges and any "not measured" files. Below 80% is a failed layer.
  Also run the project's own coverage threshold if it has one.
- **Exit codes**: send output to a file and read `$?` right after
  (`<cmd> > /tmp/verify-lint.log 2>&1; echo "exit=$?"`), then read the log. Never take the exit
  code through a pipe: the user's shell may be zsh, where `${PIPESTATUS[0]}` is empty, and
  `<cmd> | tail` reports the exit code of `tail`.
- **Next.js route types**: when typecheck is plain `tsc --noEmit` (not `next build`), run
  `npx next typegen` first if the project's Next.js has that command (15.5+). It writes the
  route types (`LayoutProps`, `PageProps`, typed routes); without it `tsc` checks against stale
  or missing `.next/types` and can pass locally while CI fails.

## 3. Clean run for changes that affect CI

Local caches hide errors (a leftover `.next/`, `tsconfig.tsbuildinfo`, `node_modules` from an
older lockfile). When the diff touches any of: `package.json` (scripts or dependencies), a
lockfile, CI config (`.github/workflows/`), build or tool config (`next.config.*`,
`tsconfig*.json`, ESLint/Prettier/Vitest/Playwright config), or files under `scripts/`, also run
the CI steps **in a fresh clone that carries the current changes**:

```bash
CLEAN="$(mktemp -d)/repo"
git clone -q . "$CLEAN"
git diff HEAD --binary > "$CLEAN.patch"
[ -s "$CLEAN.patch" ] && git -C "$CLEAN" apply "$CLEAN.patch"
git ls-files --others --exclude-standard -z | tar --null -T - -cf - | tar -xf - -C "$CLEAN"
```

Then, inside `$CLEAN`, run the CI workflow's steps in its order: its install command
(`npm ci`, `pnpm install --frozen-lockfile`, …), then each check. Use the Node version CI uses
(`.nvmrc` or the workflow's `node-version`). Report these results as "clean run".

## 4. On failure

- Caused by the current change and within scope: fix it, then re-run that layer and every
  layer after it.
- Not caused by the change (already broken, flaky, missing service): report the root cause and
  continue with the other layers. Do not fix it silently.
- Never delete, skip (`.skip`, `@Disabled`, `pytest.mark.skip`) or weaken a test to go green.
- Environment problem (no browser, no database, port in use): report the layer as
  `Not run` with the error and the command to run it elsewhere. Do not retry in a loop.

## 5. Report

```md
## Verified
- `pnpm lint`: passed
- `pnpm typecheck`: passed
- `pnpm test`: 142 passed, 0 failed
- `pnpm build`: passed
- Not run: e2e — no e2e script in package.json
```

Quote real numbers from the output. A layer with no command is "Not run", never faked.
