#!/usr/bin/env node
// Turns on Claude Code's Bash sandbox for one project and keeps the guard layer read-only in it,
// by merging into .claude/settings.local.json (per machine, git-ignored). Used by
// `install.sh --sandbox`. The sandbox makes the operating system refuse writes from shell
// commands, however they are spelled — the layer under bash-guard, which only parses commands.
//
//   node merge-sandbox.mjs [--dry-run] <target-repo>
//
// Prints one word: added | updated | unchanged. Other settings in the file are kept; a file
// that is not valid JSON is left alone (exit 1).
import { readFileSync, writeFileSync, existsSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const args = process.argv.slice(2);
const dryRun = args[0] === '--dry-run';
if (dryRun) args.shift();
const [target] = args;
if (!target) {
  console.error('usage: merge-sandbox.mjs [--dry-run] <target-repo>');
  process.exit(1);
}

// Project-relative paths resolve against the project root in project settings files.
const DENY_WRITE = [
  '.claude/hooks',
  '.claude/scripts',
  '.claude/settings.json',
  '.claude/settings.local.json',
  '.claude/verify-commands',
  '.claude/coverage-exclude',
  '.git/ho-ag-verify-gate.pass',
  // the verify-gate's session state lives in the temp folder, which the sandbox lets commands write
  path.join(tmpdir(), 'ho-ag-verify-gate'),
];

const file = path.join(target, '.claude', 'settings.local.json');
let settings = {};
if (existsSync(file)) {
  try {
    settings = JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    console.error(`${file} is not valid JSON; left unchanged. Fix it and run again.`);
    process.exit(1);
  }
}
const before = JSON.stringify(settings);
settings.sandbox ??= {};
settings.sandbox.enabled = true;
settings.sandbox.filesystem ??= {};
const deny = settings.sandbox.filesystem.denyWrite ?? [];
for (const p of DENY_WRITE) if (!deny.includes(p)) deny.push(p);
settings.sandbox.filesystem.denyWrite = deny;

const result = !existsSync(file) ? 'added' : JSON.stringify(settings) === before ? 'unchanged' : 'updated';
if (!dryRun && result !== 'unchanged') {
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify(settings, null, 2) + '\n');
}
console.log(result);
