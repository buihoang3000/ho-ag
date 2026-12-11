#!/usr/bin/env node
// Stop hook: Claude cannot end its turn while the project's verify commands fail.
//
// Opt-in per project: it does nothing unless `.claude/verify-commands` exists (one shell
// command per line, `#` starts a comment; start from `.claude/verify-commands.example`).
// Put only fast, local, deterministic checks there (lint, typecheck, unit tests, diff
// coverage) — not browser e2e.
//
// It runs on two events:
// - UserPromptSubmit: records a fingerprint of the code when the turn starts (prints nothing,
//   because stdout of this event would be added to Claude's context) and resets the
//   block counter for the new turn;
// - Stop: runs the commands only if this turn changed the code.
//
// Safety, because a Stop gate must never trap a session:
// - skips read-only turns: the code is the same as when the turn started (a question while
//   uncommitted changes exist does not run the checks), or the working tree is clean;
// - remembers a green run by the content it checked, so a commit or a second Stop on the same
//   code does not run everything again;
// - gives up after 3 blocks in one turn and lets Claude stop (and says so);
// - skips non-git folders; any error inside the hook itself lets Claude stop (fail open).
//
// Contract: event JSON on stdin; on Stop, exit 0 = may stop, exit 2 = keep working
// (stderr is shown to Claude).
import { readFileSync, writeFileSync, existsSync, mkdirSync } from 'node:fs';
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import path from 'node:path';

const MAX_BLOCKS = 3;
const COMMAND_TIMEOUT_MS = 5 * 60 * 1000;
// Claude Code kills the Stop hook after its `timeout` in settings.json (900 s). Stay below it so
// the gate finishes on its own and says what happened, instead of being killed silently.
const TOTAL_BUDGET_MS = Number(process.env.HO_AG_GATE_BUDGET_MS) || 14 * 60 * 1000;
const TAIL_LINES = 40;

function allowStop(note) {
  if (note) process.stderr.write(`verify-gate: ${note}\n`);
  process.exit(0);
}

try {
  main();
} catch (err) {
  allowStop(`internal error, not blocking (${err?.message ?? err})`);
}

function main() {
  let input = {};
  try { input = JSON.parse(readFileSync(0, 'utf8') || '{}'); } catch { /* fail open below */ }

  const project = path.resolve(process.env.CLAUDE_PROJECT_DIR || input.cwd || process.cwd());
  const cfg = path.join(project, '.claude', 'verify-commands');
  if (!existsSync(cfg)) allowStop();

  const commands = readFileSync(cfg, 'utf8')
    .split('\n').map((l) => l.trim()).filter((l) => l && !l.startsWith('#'));
  if (commands.length === 0) allowStop();

  const git = (...args) =>
    execFileSync('git', args, { cwd: project, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 256 * 1024 * 1024 });
  try { git('rev-parse', '--is-inside-work-tree'); } catch { allowStop(); }

  // Experiment mode (/experiment) works on exp/ branches and skips the standard checks on
  // purpose; its code is redone the standard way before it reaches real work.
  let branch = '';
  try { branch = git('branch', '--show-current').trim(); } catch { /* detached or no commits */ }
  if (branch.startsWith('exp/')) allowStop();

  // What would be checked: HEAD + uncommitted changes + untracked (not ignored) files.
  const status = git('status', '--porcelain');
  const session = String(input.session_id ?? 'unknown').replace(/[^\w.-]/g, '_').slice(0, 64);
  const stateDir = path.join(tmpdir(), 'ho-ag-verify-gate');
  const stateFile = path.join(stateDir, `${session}.json`);
  const readState = () => { try { return JSON.parse(readFileSync(stateFile, 'utf8')); } catch { return { blocks: 0 }; } };
  const saveState = (s) => { mkdirSync(stateDir, { recursive: true }); writeFileSync(stateFile, JSON.stringify(s)); };
  const event = input.hook_event_name ?? 'Stop';

  const contentHash = fingerprint(git, project, commands);

  if (event === 'UserPromptSubmit') {
    saveState({ blocks: 0, turnStart: contentHash });
    process.exit(0); // silent: stdout here would become part of Claude's context
  }

  if (status.trim() === '') { saveState({ ...readState(), blocks: 0 }); allowStop(); }

  const gitDir = path.resolve(project, git('rev-parse', '--git-dir').trim());
  const passFile = path.join(gitDir, 'ho-ag-verify-gate.pass');
  if (existsSync(passFile) && readFileSync(passFile, 'utf8').trim() === contentHash) allowStop();

  const state = readState();
  if (state.turnStart === contentHash) allowStop(); // this turn changed nothing
  if (state.blocks >= MAX_BLOCKS) {
    allowStop(`still failing after ${MAX_BLOCKS} attempts; letting Claude stop. Tell the user which check fails and why.`);
  }

  const shell = existsSync('/bin/bash') ? '/bin/bash' : '/bin/sh';
  const started = Date.now();
  for (const [i, command] of commands.entries()) {
    const left = TOTAL_BUDGET_MS - (Date.now() - started);
    if (left <= 1000) {
      saveState({ ...state, blocks: state.blocks + 1 });
      process.stderr.write(
        `verify-gate: ran out of its ${Math.round(TOTAL_BUDGET_MS / 60000)}-minute budget; ` +
        `${commands.length - i} check(s) did not run, starting with \`${command}\`. The turn is not ` +
        `verified. Tell the user: the checks in .claude/verify-commands are too slow for the gate — ` +
        `keep only fast ones there (lint, typecheck, unit tests) and leave build/e2e to /verify. ` +
        `Attempt ${state.blocks + 1} of ${MAX_BLOCKS}.\n`,
      );
      process.exit(2);
    }
    const timeout = Math.min(COMMAND_TIMEOUT_MS, left);
    const r = spawnSync(shell, ['-c', command], {
      cwd: project, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'],
      timeout, maxBuffer: 64 * 1024 * 1024,
      env: { ...process.env, CI: process.env.CI ?? '1', FORCE_COLOR: '0' },
    });
    if (r.status !== 0) {
      saveState({ ...state, blocks: state.blocks + 1 });
      const why = r.error?.code === 'ETIMEDOUT'
        ? `timed out after ${Math.round(timeout / 1000)}s${timeout < COMMAND_TIMEOUT_MS ? ' (the gate\'s total budget ran out)' : ''}`
        : `exit ${r.status ?? r.signal}`;
      const tail = `${r.stdout ?? ''}${r.stderr ?? ''}`.trimEnd().split('\n').slice(-TAIL_LINES).join('\n');
      process.stderr.write(
        `verify-gate: \`${command}\` failed (${why}). Do not finish yet: fix the cause, or if it ` +
        `cannot pass here, explain why to the user. Never skip, delete or weaken a test to get ` +
        `past this. Attempt ${state.blocks + 1} of ${MAX_BLOCKS}. Last output:\n${tail}\n`,
      );
      process.exit(2);
    }
  }

  writeFileSync(passFile, contentHash);
  saveState({ ...state, blocks: 0 });
  allowStop();
}

// Fingerprint of what the checks would see: HEAD, the command list, uncommitted changes and
// untracked (not ignored) files.
function fingerprint(git, project, commands) {
  const hash = createHash('sha256');
  try { hash.update(git('rev-parse', 'HEAD')); } catch { hash.update('no-commits'); }
  hash.update(commands.join('\n'));
  try { hash.update(git('diff', 'HEAD', '--binary')); } catch {
    hash.update(git('diff', '--cached', '--binary')); // no commits yet
    hash.update(git('diff', '--binary'));
  }
  for (const f of git('ls-files', '--others', '--exclude-standard', '-z').split('\0').filter(Boolean).sort()) {
    hash.update(`\0${f}\0`);
    try { hash.update(readFileSync(path.join(project, f))); } catch { /* unreadable: name only */ }
  }
  return hash.digest('hex');
}
