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

## 3. On failure

- Caused by the current change and within scope: fix it, then re-run that layer and every
  layer after it.
- Not caused by the change (already broken, flaky, missing service): report the root cause and
  continue with the other layers. Do not fix it silently.
- Never delete, skip (`.skip`, `@Disabled`, `pytest.mark.skip`) or weaken a test to go green.
- Environment problem (no browser, no database, port in use): report the layer as
  `Not run` with the error and the command to run it elsewhere. Do not retry in a loop.

## 4. Report

```md
## Verified
- `pnpm lint`: passed
- `pnpm typecheck`: passed
- `pnpm test`: 142 passed, 0 failed
- `pnpm build`: passed
- Not run: e2e — no e2e script in package.json
```

Quote real numbers from the output. A layer with no command is "Not run", never faked.
