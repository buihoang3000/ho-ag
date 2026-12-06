# Changelog

Versions follow SemVer: patch = fix in existing behavior, minor = new skill/agent/rule,
major = change that needs action in installed repos.

## 0.1.1 — 2026-12-06

### Fixed
- Fewer "not verified yet" leftovers after exploring code:
  - `codebase-explorer` now keeps digging (imports, config, lockfile, tests) before it lists
    something as unknown, and labels each remaining unknown as `needs-run` (with the exact
    command) or `needs-user` (with the exact question).
  - `CLAUDE.md`: unverified points are Claude's to-do; it checks them itself and only reports
    what cannot be checked locally, with the reason and the command or question that settles it.

## 0.1.0 — 2026-12-06

First version: `CLAUDE.md`, `AGENTS.md`, profile rule, permission baseline, guard hooks
(`bash-guard`, `file-guard`), skills (`/brainstorm`, `/verify`, `/code-review`, `/commit`,
`/delegate-agy`), subagents (`codebase-explorer`, `web-researcher`, `test-writer`),
`install.sh` and tests.
