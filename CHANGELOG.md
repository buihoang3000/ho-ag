# Changelog

Versions follow SemVer: patch = fix in existing behavior, minor = new skill/agent/rule,
major = change that needs action in installed repos.

## 0.12.0 — 2026-12-13

A review of 0.11 found 20+ shell commands that wrote the guard layer without being blocked. The
cause was the design, not one rule: section 11 of `bash-guard` listed the commands that write
(rm, cp, sed -i, …) and matched paths as text, and the shell has more ways to write a file and to
spell a path than any list. This release turns the rule around and adds an optional OS-level
layer under it.

### Changed (security)
- **Rule 11 is now an allowlist.** A command that names the guard layer must be one that only
  reads it (`cat`, `grep`, `jq`, `diff`, `ls`, `git diff/log/show/status/add/commit`, `tar -c`,
  `zip`, `unzip -l`, `sed`/`awk`/`perl`/`sort` without in-place or `-o`, running a guard script
  such as `node .claude/scripts/diff-coverage.mjs`). Anything else is blocked: `curl -o`,
  `wget -O`, `sort -o`, `ditto`, `7z -o`, `awk -i inplace`, `ex`/`vim`, `touch`, `prettier
  --write`… Copies and unpacking are still judged by their destination only.
- **Paths are resolved the way the shell would**, then checked:
  - variables set earlier in the same command line (`D=.claude; rm $D/hooks/x`) and `$HOME`,
    `$PWD`, `$TMPDIR`, `$CLAUDE_PROJECT_DIR`;
  - braces and globs, expanded against the disk (`rm .cl*/h?oks/x`, `.claude/{hooks,x}`);
  - option values: `-o.claude/x`, `--opt=.claude/x`, and shortened GNU long options
    (`--target-dir=`, `--targ`, `--direct=`), a gap in 0.11.2's `-t` fix;
  - `git -C <dir>`: relative paths are resolved from `<dir>`.
- **Wrappers are looked through:** `env`, `timeout`, `nice`, `ionice`, `stdbuf`, `sudo`, `doas`,
  `setsid`, `flock`, `watch`, `caffeinate` (with the values their options take), on top of
  `command`/`exec`/`nohup`/`time`. `/bin/rm` is `rm`.
- **`xargs`/`parallel`** take their paths from stdin: blocked when the pipeline before them names
  `.claude`, otherwise asked (unless the command only reads, like `xargs wc -l`).
- **Inline scripts** (`python -c`, `node -e`, `perl -e`, sed and awk programs, heredocs fed to an
  interpreter) are blocked when they refer to the guard layer, including
  `path.join('.claude', 'hooks')`. Before, only `open(...)`/`writeFile(...)` were caught.
- **What cannot be worked out goes to the user** (a permission prompt with the reason): a path
  from `$(…)`, backticks or a variable from an earlier Bash call in a command that writes, a
  redirect to such a path, and relative paths after a `cd` the hook cannot follow.
- **`git checkout -f` / `git switch -f` / `--discard-changes`** while the guard layer has
  uncommitted changes are blocked, like `git reset --hard` (0.11.1). Switching to another commit
  in that state asks first (the other commit may bring an older guard). Creating a branch at the
  current commit (`checkout -b x`) and a committed, clean guard are unchanged.

### Added
- **`install.sh --sandbox`** (opt-in, per machine): turns on Claude Code's Bash sandbox in
  `.claude/settings.local.json` with `denyWrite` for the guard layer and the verify-gate's state
  (`scripts/merge-sandbox.mjs` keeps other settings; a file that is not JSON stops the install
  before anything is copied). The operating system then refuses the write, however the command
  is spelled. Costs and limits are in the README: writes only inside the project and the temp
  folder, new network hosts ask first, and Claude can still ask to run a command outside the
  sandbox (in `acceptEdits` that asks you).
- `bash-guard` can answer with a permission prompt (`permissionDecision: "ask"`) instead of
  allowing or blocking; a block anywhere in the same command still wins.
- Commands whose changes are inside a file the hook does not read now ask first:
  `git apply` / `git am` (a patch can rewrite `.claude/hooks/…`; reproduced), `patch`, and
  `tar -x` / `unzip` / `cpio -i` / `7z x` into a folder that holds `.claude`.
  `git apply --check`/`--stat`, `patch --dry-run`, `unzip -l/-t`, and unpacking into other
  folders are unchanged. (Was 0.11.3, not released on its own.)

### Tests
- Blocks are checked for their **reason**, not only the exit code, and allows are checked for
  not asking. This found one wrong result: `unzip -l` (list only) asked.
- A **bypass corpus** keeps every command found in the review (81 cases, including wrappers and
  backtick substitution, which had no test), plus everyday commands that must stay allowed.
- **Known gaps** are listed as `test.todo`: a script written to a file and then run, names built
  from pieces inside a script, project tools (`make`, `npm run …`) that write the guard, a
  checkout of a branch with an older committed guard, archive members with `../`.

## 0.11.2 — 2026-12-12

### Fixed (security)
- `cp`/`ln`/`install`/`mv -t DIR` and `--target-directory[=]DIR` (GNU coreutils: Linux, WSL,
  CI) named the destination first, but the guard only looked at the last argument, so
  `cp -t .claude/hooks evil.mjs` went through. The guard now reads the `-t` value (also inside a
  cluster such as `-rt`) as the destination, and with `-t` treats the last argument as a source
  — copying the guard *out* with `-t` stays allowed. `rsync -t` (keep times) is not affected.
- Unpacking an archive into the guard layer was not checked: `tar -x … -C .claude`,
  `--directory=`, `unzip … -d .claude/hooks`, or either one with the cwd inside `.claude`. Now
  blocked. Creating or listing archives (`tar -c`, `tar -t`, `unzip -l`) is unchanged.

### Changed
- `CLAUDE.md` (review → fix loop) said to offer `--exclude '<regex>'` for a gate that checks
  coverage, while the "Ask before" section says never to use `--exclude` and to give lines for
  `.claude/coverage-exclude`. Both now say `.claude/coverage-exclude`.
- `diff-coverage.mjs`: the hint for changed files missing from the report said
  `Generated files: --exclude <regex>`, pointing the agent at the flag it must not use. It now
  says to ask the user to add a glob to `.claude/coverage-exclude`; `--exclude` stays in the
  usage line, for CI. Reported by `/ho-review` upstream.

## 0.11.1 — 2026-12-12

### Fixed (security)
- Plain `git stash` and `git reset --hard` while the guard layer has uncommitted changes —
  typically right after updating ho-ag — put the **older committed guard** back: the one with
  holes already fixed, and maybe a `settings.json` without the gate. Until `git stash pop` (or
  for good, with reset) the agent ran under it. `bash-guard` now blocks `git stash` (also
  `push`, `-u`, `-a`) and `git reset --hard`/`--merge` while guard-layer files have uncommitted
  changes, and says to commit the ho-ag update first. `git stash push -- <paths>` that leave
  `.claude/` alone, and both commands on a committed guard, are unchanged. Asked as a question
  by `/ho-review` upstream.

## 0.11.0 — 2026-12-12

### Added
- **`.claude/coverage-exclude`**: one glob per line (`*`, `?`, `**`; a pattern without `/`
  matches the file name anywhere) for files unit tests cannot reach, such as a DB seed or
  generated code. `diff-coverage` reads it and prints every file it left out and why. The
  file belongs to the user: the guard and a deny rule keep the agent from writing it, so it
  cannot exclude an untested file to pass the 80% check; Claude may only suggest the line.
  Asked by `/ho-review` upstream (`prisma/seed.ts` failing without a long `--exclude`).

### Fixed (security)
- `bash-guard` started from the project folder on every call, but Claude Code keeps the
  shell's directory between Bash calls, so `cd .claude` in one call and
  `echo {} > settings.json` in the next got through. It now starts from the `cwd` the hook
  receives.

## 0.10.0 — 2026-12-12

### Removed
- **Experiment mode** (`/experiment`, added in 0.9.0). Reviewing it showed its risk sat in one
  place — exempting `exp/` branches from the verify-gate (the exemption lasted a whole session,
  survived deleted branch names, and depended on the hook seeing the `/experiment` prompt) —
  for a feature not used yet. Removed: the skill, the `exp/` branch rules in `bash-guard`, the
  gate exemption, the notes in `/commit` and `/pr`, and the `CLAUDE.md` section. The installer
  removes `.claude/skills/experiment/SKILL.md` when it is the unchanged 0.9.0 copy. A leftover
  `.git/ho-ag-experiments` in a project is unused and can be deleted.

### Fixed (security) — found while reviewing experiment mode, independent of it
- **`cd` was not followed**, since 0.1: `cd .claude && echo {} > settings.json` or
  `cd .claude/hooks && rm bash-guard.mjs` switched guards off through relative paths.
  `bash-guard` now tracks the working directory across the command line (`cd`, `pushd`, `~`)
  and resolves relative paths before every guard and secret check; after a `cd` it cannot
  follow (`cd "$DIR"`, `cd -`, `popd`), a relative write to a guard-only file name
  (`settings.json`, `verify-commands`, hook and script names, `ho-ag-*`) is blocked.
- **git global options hid the subcommand**: `git -C . clean -fd`, `git -C . checkout -- .`
  and the like got through every git rule. Options before the subcommand (`-C`, `-c`,
  `--git-dir`, `--work-tree`, `--no-pager`, …) are now skipped first.
- `bash-guard`: a command inside `bash -c "…"` was analysed with a fixed depth of 1, so nested
  shells never reached the depth limit, and the unused `depth` parameter showed up as an ESLint
  warning in every project that lints `.claude/` (reported by `/ho-review` upstream).
- The verify-gate's own state — its green-run marker `.git/ho-ag-verify-gate.pass` and its
  session folder — was writable by the agent, so a green result could be forged. Both are now
  write-protected like the guard layer.

## 0.9.0 — 2026-12-11

### Added
- **Experiment mode** — `/experiment <idea>` (user-invoked only). The current process stays the
  standard and the default; an experiment answers one question as fast as possible:
  hypothesis in one line → `exp/<slug>` branch → the quickest build (no spec, TDD, tests,
  coverage or review; hard-coding and mocks are fine; Claude may commit on `exp/` itself) →
  just enough checking to show the result → the user decides: **Làm chuẩn lại** (note the
  learnings in `docs/experiments/`, new `feat/` branch from the base, `/brainstorm` with the
  note, standard process; the experiment code is a reference only), **Thử tiếp**, or **Bỏ**
  (optional note, delete the branch after confirming).
- Guards that keep experiment code out of real work, keyed on the `exp/` branch name:
  `bash-guard` blocks `git merge` / `rebase` / `cherry-pick` / `pull` of an `exp/` branch into
  a non-`exp/` branch (reading it with `diff`/`show` is fine); `/pr` refuses `exp/` branches;
  `verify-gate` does not gate `exp/` branches; `/commit` there uses `chore(exp):` and skips the
  `/verify` question.
- `CLAUDE.md`: "Experiment mode" section; guards, secrets and "ask before" still apply.
- Experiment commits stage only the experiment's own files, never `git add -A`: in a trial run,
  `-A` swept the user's untracked `.claude/verify-commands` onto the `exp/` branch, so it
  vanished (and the gate went off silently) after switching back.

## 0.8.6 — 2026-12-11

### Fixed
- `verify-commands.example`: the coverage lines only worked for a single package. In a pnpm
  monorepo the root has no vitest and each package writes its own `coverage/lcov.info`, so
  uncommenting them made the gate always fail. Added a monorepo variant: a `test:coverage`
  script per package, `pnpm -r --if-present run test:coverage`, and every package's report.
- `diff-coverage`: paths right after `--report` are all reports, so a shell glob works
  (`--report apps/*/coverage/lcov.info`) and new packages are picked up without editing. A
  glob that matches nothing (`packages/*/…` in a repo without `packages/`) is skipped with a
  note; no report at all is still an error.
  Reported (with repro) by `/ho-review`'s `## ho-ag (upstream)` section in a project.

## 0.8.5 — 2026-12-11

### Fixed (security)
- `git stash -u` / `--include-untracked` (and `-a` / `--all`, which also takes ignored files)
  removed an uncommitted guard layer from the disk until `git stash pop` — e.g. right after a
  first install of ho-ag. `bash-guard` now blocks them while guard-layer files are modified or
  untracked (or ignored, for `--all`), and says to commit the ho-ag install first. Plain
  `git stash` stays allowed by the hook: it keeps untracked files, the committed guard stays
  active, and the permission prompt still asks (it is not in the allow list). Raised as a
  question by `/ho-review`'s `## ho-ag (upstream)` section in a project.

## 0.8.4 — 2026-12-11

### Changed
- `/ho-review` still reviews ho-ag's own files in a real project (to find ho-ag's problems),
  but apart from the user's change: they go under `## ho-ag (upstream)`, never count for the
  verdict, never enter the fix loop, and are handed to the user as one block for ho-ag.
  Each issue must be **reproduced** (run the installed hook/script, show command and output,
  or quote two contradicting places) — the `..` report against `normalizeToken` was a false
  positive because the rules use `normalizePath`. By-design items (tests live in ho-ag, guard
  files write-protected, user-owned `verify-commands`, user-only `/commit` and `/pr`) are not
  findings.
- Installer writes `.claude/ho-ag-manifest`: every file ho-ag manages, so the reviewer knows
  which files are ho-ag's.

## 0.8.3 — 2026-12-11

### Fixed (security)
- Guard paths with `..` segments were matched as written, so `.claude/skills/../hooks/…`,
  `.claude/x/../settings.json` or `.claude/skills/../verify-commands` got past every guard rule
  except `rm -r`: `rm`, redirects, `mv`, `cp` into the layer, `sed -i`, and the Write/Edit tools
  in `file-guard`. `guard-lib.mjs` now resolves `.`/`..` (`normalizePath`, `path.posix.normalize`)
  before matching, for the guard layer and for secret files. Found by `/ho-review` in a project,
  which could not patch it there because the guard layer is write-protected — the intended path:
  fix in ho-ag, reinstall.

## 0.8.2 — 2026-12-11

### Fixed
- `/pr` contradicted the review → fix loop added in 0.8.0: it stopped on any open major, so a
  major the user had accepted ("Accept the risk") still blocked the PR and the option was
  useless. Now: a blocker stops; a major accepted in this session goes on and is listed in the
  PR under Risks as `accepted major` with the reason; a major with no decision in this session
  (e.g. `/pr` in a new session) is asked about — fix / accept with a reason / stop — never
  assumed. The PR's Review line counts fixed / accepted / later.
- `/ho-review` could not see the conversation (it runs in its own context) but was told to take
  the task and the evidence from it: every UI change got a major "no responsive evidence",
  coverage the same, and scope findings had no task to judge against. The caller now passes
  `task: | spec: | evidence:` (`$ARGUMENTS`, `argument-hint`); without a task the reviewer infers
  it and caps scope findings at minor; missing evidence is a Risk `not shown`, not a finding.
  The reviewer runs `diff-coverage` itself when a coverage report exists.
- `/ho-review` ignored new files not yet added to git; it now reads them in full.
- `/pr` stopped on a diff-coverage shortfall the user had accepted (the same contradiction as
  for majors). Failing lint/typecheck/tests/build still stop; an accepted coverage shortfall
  goes into the PR under Risks with the numbers; no decision yet → ask.
- Accepting a risk that the verify-gate checks (e.g. coverage) left the gate blocking every
  turn with no explanation. Claude now says so and gives the exact line for the user to change
  in `.claude/verify-commands`.
- Specs were never set to `Status: implemented` since `/delegate-agy` was removed in 0.3.0.
  `CLAUDE.md` §4 now sets it at the end of the task, or adds `Pending: AC<n>` lines.
- The `/pr` issue was found by `/ho-review` in a project, where a local patch to `.claude/skills/pr/SKILL.md` had
  been overwritten by the 0.8.1 install (kept as `.bak`). Fix ho-ag itself, not the installed
  copy: the installer replaces installed files on every update.

## 0.8.1 — 2026-12-11

Four bugs `/ho-review` found in ho-ag's own tooling, each reproduced before the fix.

### Fixed
- `diff-coverage`: relative lcov paths were resolved against the report's folder. Vitest/Jest
  write them relative to the package (`SF:src/a.ts` in `apps/web/coverage/lcov.info`), so in a
  monorepo every file looked "not measured" and the check failed at 100% coverage — `/verify`
  went red and an enabled gate kept Claude from finishing. Paths now resolve against the report
  folder and each parent up to the repo root, then the current directory, and only to a file
  that exists (so `apps/api/src/a.ts` is not mistaken for `apps/web/src/a.ts`).
- `bash-guard` (security): moving, renaming or disabling the guard *folders* was allowed —
  `mv .claude/hooks hooks-off`, `mv .claude …`, `chmod -R 000 .claude/hooks`,
  `rmdir .claude/scripts`, `find .claude/hooks -delete`, `git mv .claude/scripts …`. These rules
  now use `isGuardTarget` (files and folders); reading or copying the guard layer out still works.
- Block messages in both hooks name the whole protected scope (`GUARD_SCOPE` from
  `guard-lib.mjs`: hooks, scripts, settings, verify-commands), so Claude reads it correctly.
- `verify-gate`: Claude Code kills the Stop hook after 900 s while each check could take 300 s,
  so three slow checks got the gate killed silently. It now has a 14-minute total budget, gives
  each check at most what is left, and when the budget runs out it blocks with a clear message
  (which checks did not run, keep only fast ones in `verify-commands`).

## 0.8.0 — 2026-12-10

### Added
- **Review → fix loop** (`CLAUDE.md`): after `/ho-review`, Claude goes through every finding
  and fixable risk with the user before stopping — blocker → major → minor → risks, up to 4
  per AskUserQuestion call, each with the recommended fix, a real alternative, "Accept the
  risk" (recorded under Risks) and "Later" (a follow-up under Notes). Blockers cannot be accepted.
  Chosen fixes are applied, then `/verify` and a fresh `/ho-review` run again; new or open
  findings are asked about in the next round, with "Stop here" from round 2 and a check-in
  after 3 rounds. Unattended runs fix blockers and majors and list the rest.
- `/ho-review` gives each finding and risk a `fix:` and, when real, an `alt:`; things code
  cannot fix are marked `not fixable here` with how to settle them.

### Changed
- Reports separate **Risks** (could cause harm: accepted risks, not fixable here, not
  verified) from **Notes** (information: follow-ups chosen as "Later", style, observations
  outside the diff) — in the final report of `CLAUDE.md`, in `/ho-review` and in the `/pr`
  description. "Accept the risk" goes to Risks, "Later" to Notes.

## 0.7.1 — 2026-12-10

### Fixed
- `/ho-review` answered in English: it runs in its own context (`context: fork`) and sees only
  its English instructions, not the conversation. It now writes the report in Vietnamese,
  keeping the template's keywords (`Verdict`, `blocker`, `spec-drift`, …), paths and code in
  English so `/pr` can still read it.
- `CLAUDE.md`: the reply-in-Vietnamese rule covers reports from skills and subagents too;
  Claude passes them on in Vietnamese.

## 0.7.0 — 2026-12-10

### Changed (breaking)
- `/code-review` is now **`/ho-review`**. Newer Claude Code versions ship a built-in
  `/code-review`, so the two showed up side by side and either could be picked — by the user
  or by Claude following "run `/code-review`". The built-in one does not check spec sync,
  diff coverage or responsive UI. `CLAUDE.md`, `/pr` and the README now name `/ho-review`, and
  `CLAUDE.md` says the built-in review does not replace it.
- Installer removes the old `.claude/skills/code-review/SKILL.md` when it is an unchanged
  ho-ag version (`legacy/obsolete.json`); a copy you edited is kept and reported.

### Added
- Structure test: no project skill may share its name with a Claude Code built-in command.

## 0.6.3 — 2026-12-10

### Internal
- One definition of the guard layer in `guard-lib.mjs` (`GUARD_DIRS`, `GUARD_FILES`;
  `isGuardFile`, `isGuardDir`, `isGuardTarget`), used by every rule in both hooks, including
  the recursive-delete rule added in 0.6.2. No behavior change; `tests/guard-lib.test.mjs`
  pins the definition.

## 0.6.2 — 2026-12-10

### Changed
- `CLAUDE.md`: `.claude/verify-commands` only feeds the verify-gate; `/verify` finds and runs
  the project's own commands without it. When suggesting the gate, Claude gives the exact
  `cp` command and lines to paste. The file stays user-owned (the agent still may not write it).

### Fixed (security)
- `bash-guard`: when a project git-ignores `.claude/`, `rm -r .claude`, `rm -r .claude/hooks`
  and `rm -r .claude/scripts` were allowed (ignored folders count as scratch), which let the
  agent delete its own guard layer. Recursive deletes of `.claude`, `.claude/hooks` and
  `.claude/scripts` are now blocked whatever `.gitignore` says.

## 0.6.1 — 2026-12-09

### Fixed
- `diff-coverage`: a changed source file missing from the coverage report (no test loads it)
  now **fails** the check instead of passing as "not measured" — an untested new file could
  pass the 80% rule before. Files listed in the report with no executable lines (types only)
  count as measured. New `--exclude <regex>` for generated code.
- `diff-coverage`: tool config (`*.config.*`), Storybook stories, `.storybook/`, `.husky/` and
  ho-ag's own `.claude/` files are not application code and are no longer counted (they would
  have failed every project once "not measured" started to count).
- `verify-gate`: "read-only turn" now means "this turn changed nothing", not "the working tree
  is clean". The gate records a fingerprint on `UserPromptSubmit` and skips the checks at
  `Stop` when the code is unchanged, so a question asked while uncommitted changes exist no
  longer runs the checks. The 3-block limit is per turn (it reset only per session before, so
  after giving up once the gate never blocked again). Works in repos without commits.

## 0.6.0 — 2026-12-09

### Added
- **`/pr`** (user-invoked only): pushes the feature branch and opens or updates a GitHub PR.
  Preflight: `gh` installed, `gh auth status` logged in, GitHub remote, feature branch,
  everything committed, `/verify` green and `/code-review` without blockers/majors on this
  commit. The PR body follows the ho-ag standard: summary, spec link, AC → test table,
  verification and diff coverage, review verdict, pending checks. Draft when an AC is
  pending or a layer was not run. Never merges or force-pushes; no AI attribution.
- Settings: `gh pr create/edit/ready` ask; `gh --version`, `gh auth status`, `gh repo view`,
  `gh pr view/list/checks` allowed (read-only).

### Changed
- `CLAUDE.md`: `/commit` and `/pr` are started by the user only; project skills come before
  plugins that cover the same step.

## 0.5.0 — 2026-12-09

### Added
- **verify-gate** (Stop hook, `hooks/verify-gate.mjs`): Claude cannot finish a turn that
  changed code while the commands in `.claude/verify-commands` fail. Off until the user creates
  that file (`cp .claude/verify-commands.example .claude/verify-commands`); the agent may not
  create or edit it, nor `.claude/scripts/`. Skips read-only turns, reuses a green result for
  unchanged content, gives up after 3 blocks per session, fails open on its own errors.
- **Diff coverage** (`scripts/diff-coverage.mjs`): share of added/changed source lines covered
  by tests, from lcov (Vitest, Jest, c8, coverage.py) or JaCoCo XML; lists uncovered ranges and
  "not measured" files; `--min 80` fails below 80%.
- **`rules/testing.md`** (loads in test files and test config): Arrange-Act-Assert, behavior
  names, deterministic tests, mock at the boundary; Testing Library query order and MSW;
  Playwright locators, web-first assertions, `storageState`; Spring `@WebMvcTest` and
  Testcontainers instead of H2; FastAPI `dependency_overrides`; coverage policy; flaky tests;
  e2e preflight, no-browser fallback, shared-environment data hygiene.
- **`CLAUDE.md` §3 Testing by change type**: test first (TDD) for business logic and bug fixes —
  see the test fail before the fix; bug-fix flow with pattern sweep and regression test;
  feature and refactor rules; changed lines ≥ 80% covered; never lower a coverage threshold.

### Changed
- `/verify` runs diff coverage (below 80% is a failed layer) and the project's own threshold.
- `/code-review`: regression test required for bug fixes; assertion-free tests and changed
  lines below 80% are major findings; a lowered threshold is a blocker.
- `test-writer` follows `rules/testing.md` and checks diff coverage of its tests.
- Installer copies `scripts/` and `verify-commands.example`, and shows how to turn the gate on.

### Coverage policy
- Changed lines: ≥ 80%, enforced by ho-ag (`/verify`, `/code-review`, and the gate if enabled).
- Whole project: the project's own threshold; 80% when the project is already there, otherwise
  the current value as a floor that only goes up.

## 0.4.0 — 2026-12-06

### Added
- `rules/responsive.md`: every frontend change must work from 320 px to desktop. Loads only
  when Claude works on UI files (`paths` frontmatter). Covers widths to check (320, 375, 768,
  1024, 1440), mobile-first breakpoints, layout/content/navigation/touch/zoom rules, a
  Playwright horizontal-overflow check and screenshots to look at.
- `/brainstorm`: specs get a `## Responsive layout` section; the UI questions ask how the
  layout adapts per width, not whether mobile is needed.
- `/verify`: UI diffs get the responsive check per page and width, or `Not run` with a reason.
- `/code-review`: responsive checklist; a UI change without evidence at 320/768/1440 is a
  major finding.
- `test-writer`: responsive Playwright tests for UI changes.
- Structure tests: every non-profile rule has a `paths` list; rule files named in `CLAUDE.md`
  exist.

## 0.3.0 — 2026-12-06

### Removed
- `/delegate-agy` and the hand-off flow to the Antigravity CLI. Claude implements, with
  `test-writer` and `/code-review` keeping the same review bar.
- Mentions of it in `CLAUDE.md`, the `task file` section of `AGENTS.md`, the `agy` ask rule in
  `settings.json`, and `docs/tasks/` in the `.gitignore` lines the installer adds.

### Changed
- `AGENTS.md` is now written for any coding agent (Cursor, Codex, Antigravity, …): how to
  implement a spec, evidence per AC, foreground commands.

### Kept on purpose
- The guard still blocks `agy --dangerously-skip-permissions` (hook and deny rule), in case
  the CLI is run by hand.

### Installer
- Removes files an older ho-ag installed and no longer ships (`legacy/obsolete.json`), only
  when their content is a known ho-ag version; a file you changed is kept and reported.
  Upgrading from 0.2.0 removes `.claude/skills/delegate-agy/`.

## 0.2.0 — 2026-12-06

Lessons from the first real project that used ho-ag.

### Guard hooks
- `bash-guard` now parses the command like a shell (quotes, escapes, heredocs, `$(...)`,
  redirects). Rules look at the program, its path arguments and redirect targets, not at text
  that only mentions a file name. Fixes false blocks on: `cat .claude/settings.json 2>/dev/null`,
  heredocs of markdown that mention `` `.env.example`: ``, Python scripts that edit `.md` files
  mentioning `.env.local`, `grep -rn API_URL src` (no longer seen as an environment dump).
- Still blocked, now also through scripts: `open('.env')` in `python -c` or heredocs,
  `readFileSync('.env')` in `node -e`, `--env-file=.env`, `$(cat .env)`, `cat < .env`,
  `bash -c "…"` and heredocs fed to a shell, writes to the guard layer from scripts, `cp`/`tee`
  into `.claude/`.
- Recursive delete is judged by the target, not the `-f` flag: build output (`node_modules`,
  `.next`, `playwright-report`, `test-results`, `coverage`, `dist`, …) and git-ignored folders
  (`docs/tasks/…`) can be deleted; tracked or not-ignored folders are blocked with or without
  `-f`.
- Destructive SQL is checked only when a SQL client actually runs.

### /delegate-agy
- Preflight probes the agy login (a run without login still exits 0).
- Permissions per run with `--settings` and a sample allowlist, instead of editing the global
  settings file; the global file is only changed by the user.
- A run counts only with `status: SUCCESS`, empty `denied_actions`, no soft-denied notice and a
  non-empty diff.
- The task prompt requires foreground commands; `PATH` points at the `.nvmrc` Node version.
- Says what Claude may do in review: revert out-of-scope files, edit the spec on the user's
  decision.

### Other skills and agents
- `/verify`: clean-clone run of the CI steps when scripts, lockfile, CI or build config change;
  exit codes read without pipes (zsh); `next typegen` before `tsc --noEmit`.
- `/commit`: checks git identity first; how to stage part of a file or a lockfile.
- `/brainstorm`: `## Decisions` section; status rule — `implemented` only after ACs that need
  CI/GitHub are checked there (`Pending:` line until then).
- `/code-review`: runtime claims need evidence from logs, never from the reviewer's own shell.
- `test-writer`: typechecks and lints its test files.
- `web-researcher`: resolves open points before reporting; labels the rest
  `needs-run` / `needs-user` / `unsourced`.
- `CLAUDE.md`: `/commit` and `/delegate-agy` are started by the user only; exit-code rule.

### Installer
- `AGENTS.md` content lives between `ho-ag:begin` / `ho-ag:end` markers; other tools' blocks
  are kept. An unmarked 0.1.x copy is migrated, even when another tool inserted its
  `<!-- BEGIN:… -->` block in the middle of it.
- Adds `CLAUDE.md`, `AGENTS.md`, `.claude/` to `.prettierignore` when the project uses Prettier.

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
