#!/usr/bin/env node
// Removes files that older ho-ag versions installed and the current one no longer ships.
// A file is removed only when its content matches a known ho-ag version, so a copy the user
// changed is kept (and reported). Empty parent folders under .claude/ are removed too.
//
//   node remove-obsolete.mjs [--dry-run] <target> <obsolete.json>
//
// Prints one line per file: "removed <path>" | "kept <path> (changed by you)"
import { readFileSync, existsSync, unlinkSync, readdirSync, rmdirSync } from 'node:fs';
import { createHash } from 'node:crypto';
import path from 'node:path';

const args = process.argv.slice(2);
const dryRun = args[0] === '--dry-run';
if (dryRun) args.shift();
const [target, listFile] = args;
if (!target || !listFile) {
  console.error('usage: remove-obsolete.mjs [--dry-run] <target> <obsolete.json>');
  process.exit(1);
}

const { files } = JSON.parse(readFileSync(listFile, 'utf8'));
for (const [rel, info] of Object.entries(files)) {
  const abs = path.join(target, rel);
  if (!existsSync(abs)) continue;
  const hash = createHash('sha256').update(readFileSync(abs)).digest('hex');
  if (!info.sha256.includes(hash)) {
    console.log(`kept ${rel} (changed by you; ho-ag ${info.removedIn} no longer ships it — delete it if unused)`);
    continue;
  }
  console.log(`removed ${rel} (no longer part of ho-ag since ${info.removedIn})`);
  if (dryRun) continue;
  unlinkSync(abs);
  // Remove now-empty folders, but never .claude itself or anything above it.
  const stop = path.join(target, '.claude');
  for (let dir = path.dirname(abs); dir.startsWith(stop + path.sep); dir = path.dirname(dir)) {
    if (readdirSync(dir).length) break;
    rmdirSync(dir);
  }
}
