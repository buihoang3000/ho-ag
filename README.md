# ho-ag

My own Claude Code baseline: the instructions, rules, skills, subagents and guard hooks that
Claude Code loads when it works in my projects; `AGENTS.md` gives other coding agents the
same rules.

## Layout

Sources live under `src/` (no `.claude` in the path, so the guard hooks never block editing
them). `install.sh` copies them into a target repo as `CLAUDE.md` + `.claude/`.

| Path            | Becomes in a target repo | What it is                                      |
|-----------------|--------------------------|-------------------------------------------------|
| `src/CLAUDE.md` | `CLAUDE.md`              | Working agreement, loaded every session         |
| `src/AGENTS.md` | `AGENTS.md`              | Same rules for other coding agents              |
| `src/rules/`    | `.claude/rules/`         | Extra rules (profile always; others on demand)  |
| `src/settings.json` | `.claude/settings.json` | Permissions (allow / ask / deny) + hook wiring |
| `src/hooks/`    | `.claude/hooks/`         | Node.js scripts that block dangerous actions    |
| `src/skills/`   | `.claude/skills/`        | Slash-command workflows (`/verify`, ...)        |
| `src/agents/`   | `.claude/agents/`        | Subagents for delegated work                    |
| `src/scripts/`  | `.claude/scripts/`       | Check scripts Claude runs (diff coverage)       |
| `src/verify-commands.example` | `.claude/verify-commands.example` | Template to turn on the verify-gate |
| `tests/`        | —                        | Tests for the hooks and installer               |
| `scripts/`      | —                        | Installer helpers (not installed)               |
| `legacy/`       | —                        | Old installed texts, so upgrades can find them  |

## Install into a repo

```bash
cd ~/Documents/ho-ag
./install.sh --dry-run ~/code/my-app   # preview
./install.sh ~/code/my-app             # install (asks to confirm; -y skips the question)
./install.sh --sandbox ~/code/my-app   # also turn on the Bash sandbox (see below)
```

What it does:

- Copies `src/` to `CLAUDE.md`, `AGENTS.md` (for other coding agents) and `.claude/` in the target.
- A file that already exists and differs is saved as `<file>.bak` first; identical files are
  skipped, so re-running after you change ho-ag is safe. Your own files in `.claude/` stay.
- `AGENTS.md` is shared with other tools (`next dev` can add its own blocks), so ho-ag only
  owns the text between `<!-- ho-ag:begin -->` and `<!-- ho-ag:end -->`; everything else in the
  file is kept on every install.
- Adds to `.gitignore`: `CLAUDE.local.md`, `.claude/settings.local.json` and the `.bak` files.
- Removes files an older ho-ag installed and no longer ships (listed in
  `legacy/obsolete.json`), but only when you did not change them.
- `--sandbox` (opt-in, per machine): turns on Claude Code's Bash sandbox in
  `.claude/settings.local.json` and makes the guard layer read-only there (`denyWrite`). The
  guard hooks parse commands and can be talked around by unusual shell; the sandbox makes the
  operating system refuse the write. Cost: shell commands can then only write inside the project
  and the temp folder, and new network hosts ask first — check builds that use a global store or
  cache (pnpm, Prisma) and database clients. Run `/sandbox` in Claude Code to see what it denies.
  The sandbox is not a hard boundary either: Claude can ask to rerun a command outside it, and in
  ho-ag's `acceptEdits` mode that asks you first.
- If the project uses Prettier, adds `CLAUDE.md`, `AGENTS.md` and `.claude/` to
  `.prettierignore` so formatting never rewrites the agent instructions.
- Writes the installed version to `.claude/ho-ag-version`.

Then commit `CLAUDE.md`, `AGENTS.md` and `.claude/` so every machine gets the same rules.

**Verify-gate (optional, per project).** A Stop hook that keeps Claude from finishing a turn
that changed code while your checks fail. Turn it on in your terminal (Claude may not):

```bash
cp .claude/verify-commands.example .claude/verify-commands   # then uncomment the checks
```

Put only fast local checks there (lint, typecheck, unit tests, `diff-coverage.mjs --min 80`).
It skips read-only turns, reuses a green result for unchanged code, and gives up after 3
blocks.
Requires Node.js (the guard hooks run on it). Bump `VERSION` and add a `CHANGELOG.md` entry when you change `src/`.

## Tests

```bash
npm test        # = node --test 'tests/*.test.mjs', no dependencies to install
```

| File | Checks |
|------|--------|
| `tests/bash-guard.test.mjs` | Every bash-guard rule, with a blocked and an allowed example each |
| `tests/file-guard.test.mjs` | Secret files, dotenv templates, guard-layer write protection |
| `tests/install.test.mjs` | Fresh install, re-run, `.bak` backups, `.gitignore`, `--dry-run`, refusals |
| `tests/structure.test.mjs` | settings.json, skill/agent frontmatter, names used in CLAUDE.md exist |

Run them after every change to `src/` or `install.sh`.

## Roadmap

- [x] 1. Skeleton + core `CLAUDE.md`
- [x] 2. `rules/profile.md` — who I am, how to explain things to me
- [x] 3. `settings.json` — permission baseline
- [x] 4. Guard hooks — `bash-guard.mjs`, `file-guard.mjs` (Node.js)
- [x] 5. Skills — `/brainstorm`, `/verify`, `/ho-review`, `/commit`, `/pr` (`/delegate-agy` removed in 0.3.0)
- [x] 6. Subagents — `codebase-explorer`, `web-researcher`, `test-writer`
- [x] 7. `install.sh` — install into another repo (+ `AGENTS.md` for other coding agents)
- [x] 8. Tests for hooks and installer (`npm test`)
- [x] 9. Stand-alone: no references to the original reference project