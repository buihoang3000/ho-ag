#!/usr/bin/env node
// Puts ho-ag's text into a file between markers, keeping everything else in the file.
// Used for AGENTS.md, which other tools also write to (e.g. `next dev` with
// experimental.agentFeedback adds its own blocks).
//
//   node merge-block.mjs [--dry-run] <target> <block-source> [legacy-file ...]
//
// Prints one word: added | updated | unchanged | migrated | prepended
//   migrated  = an old unmarked ho-ag copy (a legacy file) was found and replaced in place
//   prepended = the file had other content and no markers: ho-ag block added on top
// Writes <target>.bak before changing a file that had no markers yet.
import { readFileSync, writeFileSync, existsSync, copyFileSync } from 'node:fs';

const args = process.argv.slice(2);
const dryRun = args[0] === '--dry-run';
if (dryRun) args.shift();
const [target, blockSrc, ...legacy] = args;
if (!target || !blockSrc) {
  console.error('usage: merge-block.mjs [--dry-run] <target> <block-source> [legacy-file ...]');
  process.exit(1);
}

const BEGIN = '<!-- ho-ag:begin — managed by ho-ag install.sh; edit src/AGENTS.md in ho-ag, not here -->';
const END = '<!-- ho-ag:end -->';
const block = `${BEGIN}\n${readFileSync(blockSrc, 'utf8').trimEnd()}\n${END}\n`;

const write = (text, backup) => {
  if (dryRun) return;
  if (backup && existsSync(target)) copyFileSync(target, `${target}.bak`);
  writeFileSync(target, text);
};

if (!existsSync(target)) {
  write(block, false);
  console.log('added');
  process.exit(0);
}

const current = readFileSync(target, 'utf8');
const b = current.indexOf('<!-- ho-ag:begin');
const e = current.indexOf(END);

if (b !== -1 && e > b) {
  const next = current.slice(0, b) + block + current.slice(e + END.length).replace(/^\n/, '');
  if (next === current) { console.log('unchanged'); process.exit(0); }
  write(next, false);
  console.log('updated');
  process.exit(0);
}

// Blocks other tools manage, e.g. <!-- BEGIN:nextjs-agent-rules --> ... <!-- END:nextjs-agent-rules -->
const FOREIGN = /<!-- BEGIN:([\w.-]+) -->[\s\S]*?<!-- END:\1 -->\n?/g;

for (const file of legacy) {
  const old = readFileSync(file, 'utf8').trimEnd();
  const at = current.indexOf(old);
  if (at !== -1) {
    const after = current.slice(at + old.length).replace(/^\n/, '');
    write(current.slice(0, at) + block + after, true);
    console.log('migrated');
    process.exit(0);
  }
  // Another tool may have inserted its block in the middle of the old ho-ag text.
  const foreign = current.match(FOREIGN) || [];
  if (foreign.length) {
    const rest = current.replace(FOREIGN, '');
    const norm = (t) => t.replace(/\n{2,}/g, '\n\n');
    const restN = norm(rest);
    const oldN = norm(old);
    if (restN.includes(oldN)) {
      const leftover = restN.replace(oldN, '').trim();
      const kept = foreign.map((f) => f.trimEnd()).join('\n\n');
      write(block + '\n' + kept + '\n' + (leftover ? '\n' + leftover + '\n' : ''), true);
      console.log('migrated');
      process.exit(0);
    }
  }
}

write(block + '\n' + current, true);
console.log('prepended');
