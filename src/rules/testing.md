---
paths:
  - "**/*.{test,spec}.{ts,tsx,js,jsx,mjs}"
  - "**/{__tests__,e2e,tests,test}/**"
  - "**/src/test/**"
  - "**/test_*.py"
  - "**/*_test.py"
  - "**/conftest.py"
  - "**/{vitest,jest,playwright}.config.*"
  - "**/{pom.xml,build.gradle,build.gradle.kts,pyproject.toml}"
---

# Writing tests

How to write a test once you are in a test file. When to write which test is in `CLAUDE.md`
("Testing by change type").

## Every test

- **Arrange – Act – Assert**: set up, do one action, check the outcome.
- **Name it after the behavior**: `returns 401 when the token has expired`, not
  `test validateToken`.
- **One behavior per test.** Tests are independent: no shared mutable state, no order
  dependence; each test creates the data it needs.
- **Deterministic**: no real clock, network, randomness or external services. Fake time
  (`vi.useFakeTimers()`, `Clock` in Spring, `freezegun`), seed randomness, fake the network.
- **Mock at the boundary** (HTTP, database, file system, time, third-party SDKs), never the
  logic under test. A test that mocks the thing it tests passes while the code is broken.
- **Assert on what users or callers see**: rendered text and roles, the HTTP response, the
  stored row — not private state or how many times an internal function was called.
- Reuse the project's fixtures, factories and helpers before you build new ones.

## Frontend (React / Next.js)

- Testing Library queries in this order: `getByRole` (with `name`) → `getByLabelText` →
  `getByPlaceholderText` → `getByText` → `getByTestId` last. Interact with `userEvent`, not
  `fireEvent`. Wait with `findBy…` / `waitFor`, never fixed sleeps.
- Mock HTTP with **MSW** (`msw` handlers per test or per file), not by stubbing `fetch` or the
  API client: the component's real data code then runs.
- Server components and server actions: test the function or route handler directly; mock only
  the data layer it calls.
- Cover the states the user can see: loading, empty, error, success, and disabled/permission.

## Playwright (e2e)

- Locators by role or label (`getByRole('button', { name: 'Save' })`); `data-testid` last.
- Web-first assertions (`await expect(locator).toBeVisible()`), which retry; never
  `waitForTimeout`.
- Each test runs in its own browser context. Log in once in a setup project and reuse it
  with `storageState`, instead of logging in through the UI in every test.
- Responsive checks follow `.claude/rules/responsive.md`.

## Backend

- **Spring Boot**: `@WebMvcTest` + MockMvc for controllers (validation, status codes, JSON
  shape); plain JUnit 5 + Mockito for services; `@DataJpaTest` or `@SpringBootTest` with
  **Testcontainers** for queries and transactions — not H2, whose SQL differs from the real
  database. Roll back or clean up per test.
- **FastAPI**: `TestClient` / `httpx.AsyncClient` with `app.dependency_overrides` for auth and
  external services; a real database in a container (or the project's test database) with a
  transaction rolled back per test.
- **Node APIs**: call the handler or use `supertest`; real database in a container when the
  project has one.

## Coverage

- Changed lines: **at least 80% covered**, measured with
  `node .claude/scripts/diff-coverage.mjs --report <lcov or jacoco.xml> --min 80`. In a
  monorepo pass every package's report (`--report apps/*/coverage/lcov.info`).
  A changed source file that no test loads fails the check ("not in the coverage report").
  Configure coverage to include all source files (Vitest `coverage.include`, Jest
  `collectCoverageFrom`, coverage.py `source`) so such files are measured. Files unit tests
  cannot reach (a DB seed, generated code) are listed by the **user** in
  `.claude/coverage-exclude`, one glob per line; the script prints every file it left out.
- Whole project: follow the threshold in the project's own config (Vitest/Jest
  `coverageThreshold`, JaCoCo `check`, `--cov-fail-under`). Never lower it. If the project has
  none and is already at or above 80%, propose setting 80%; if it is below, propose the current
  value as the floor and raise it over time — do not set 80% on a project that is not there
  yet (every run would fail).
- Coverage is a floor, not the goal: cover behaviors and branches that matter. Never write a
  test that only executes lines without asserting anything.
- Generated code, type-only files and config may be excluded in the coverage config; say so
  when you exclude something.

## Flaky tests

A test that passes and fails on the same code is a bug. Find the cause (timing, shared state,
order, real network); do not add retries or longer timeouts to hide it. If you cannot fix it
now, report it — do not skip it silently.

## E2E in practice

**Before deciding e2e cannot run**, rule out the fixable causes once:
1. Playwright is pinned in `package.json` (`@playwright/test`). A bare `npx playwright` fetches
   a temporary copy and fails offline; if it is missing, ask the user to add it.
2. Browsers are installed (`npx playwright --version`, `ls ~/.cache/ms-playwright`); if not,
   `npx playwright install chromium` once (asks for approval).
3. Run with `--reporter=line --global-timeout=120000` so a hang fails fast.

**When the environment really cannot drive a browser**: probe once with one spec that passes
on CI; do not retry in a loop or rewrite specs to dodge the hang. Still write the e2e spec so
CI covers it, verify with the layers that do run, and report
`Not run: e2e — <probe evidence>; run <command> on CI or a dev machine`.

**On a shared environment** (staging, a shared dev database): tag what you create
(`e2e-` prefix or a dedicated test account), delete exactly that afterwards and nothing else,
and ask first if you cannot isolate it.
