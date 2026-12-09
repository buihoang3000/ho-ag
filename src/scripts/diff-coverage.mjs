#!/usr/bin/env node
// Diff coverage: how many of the added or changed source lines are covered by tests.
//
//   node .claude/scripts/diff-coverage.mjs --report <file> [--report <file> ...]
//        [--base <git-ref>] [--min 80]
//
// Reports: lcov (Vitest, Jest, c8, coverage.py `--cov-report=lcov`) and JaCoCo XML (Spring).
// Base:    default is the merge-base with origin/HEAD, main or master; the diff includes
//          committed changes since then, uncommitted changes and new untracked files.
// Counted: lines the coverage report marks as executable, in changed source files.
//          Test files, type declarations and files the report does not know are not counted;
//          the last ones are listed as "not measured".
// Exit:    0 = at or above --min (or nothing to measure), 1 = below --min, 2 = usage error.
import { readFileSync, existsSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import path from 'node:path';

// ---------- arguments
const argv = process.argv.slice(2);
const reports = [];
let base = '';
let min = 80;
for (let i = 0; i < argv.length; i++) {
  const a = argv[i];
  if (a === '--report') reports.push(argv[++i]);
  else if (a === '--base') base = argv[++i];
  else if (a === '--min') min = Number(argv[++i]);
  else if (a === '-h' || a === '--help') { usage(0); }
  else { console.error(`unknown argument: ${a}`); usage(2); }
}
function usage(code) {
  console.error('usage: diff-coverage.mjs --report <lcov|jacoco.xml> [--report …] [--base <ref>] [--min 80]');
  process.exit(code);
}
if (reports.length === 0 || Number.isNaN(min)) usage(2);
for (const r of reports) {
  if (!r || !existsSync(r)) { console.error(`coverage report not found: ${r} — run the tests with coverage first.`); process.exit(2); }
}

const git = (...args) => execFileSync('git', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 256 * 1024 * 1024 });
const root = git('rev-parse', '--show-toplevel').trim();

// ---------- base
if (!base) {
  for (const ref of ['origin/HEAD', 'origin/main', 'origin/master', 'main', 'master']) {
    try {
      const mb = git('merge-base', 'HEAD', ref).trim();
      if (mb) { base = mb; break; }
    } catch { /* try next */ }
  }
  if (!base) { try { base = git('rev-parse', 'HEAD').trim(); } catch { base = ''; } }
}

// ---------- changed lines
const SOURCE = /\.(tsx?|jsx?|mjs|cjs|vue|svelte|py|java|kt)$/;
const NOT_COUNTED = /(\.d\.ts$|\.(test|spec)\.[^/]+$|(^|\/)(__tests__|__mocks__|e2e|tests?)\/|(^|\/)test_[^/]+\.py$|_test\.py$|(^|\/)src\/test\/|(^|\/)conftest\.py$)/;
const counted = (f) => SOURCE.test(f) && !NOT_COUNTED.test(f);

const changed = new Map(); // file -> Set(line)
const add = (file, line) => { if (!changed.has(file)) changed.set(file, new Set()); changed.get(file).add(line); };

if (base) {
  let file = null;
  for (const line of git('diff', '-U0', '--no-color', '--no-ext-diff', base).split('\n')) {
    if (line.startsWith('+++ ')) {
      file = line === '+++ /dev/null' ? null : line.slice(4).replace(/^b\//, '');
      continue;
    }
    const m = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@/.exec(line);
    if (m && file && counted(file)) {
      const start = Number(m[1]);
      const count = m[2] === undefined ? 1 : Number(m[2]);
      for (let n = start; n < start + count; n++) add(file, n);
    }
  }
}
for (const f of git('ls-files', '--others', '--exclude-standard', '-z').split('\0').filter(Boolean)) {
  if (!counted(f)) continue;
  const n = readFileSync(path.join(root, f), 'utf8').split('\n').length;
  for (let i = 1; i <= n; i++) add(f, i);
}

// ---------- coverage reports: path -> Map(line -> hits)
const coverage = new Map();
const put = (p, line, hits) => {
  if (!coverage.has(p)) coverage.set(p, new Map());
  const lines = coverage.get(p);
  lines.set(line, Math.max(lines.get(line) ?? 0, hits));
};

for (const report of reports) {
  const text = readFileSync(report, 'utf8');
  const reportDir = path.dirname(path.resolve(report));
  if (/^\s*<\?xml|<report\b/.test(text.slice(0, 500))) {
    // JaCoCo: <package name="com/acme"><sourcefile name="A.java"><line nr="3" mi="0" ci="2" .../>
    for (const pkg of text.matchAll(/<package name="([^"]*)">([\s\S]*?)<\/package>/g)) {
      for (const sf of pkg[2].matchAll(/<sourcefile name="([^"]+)">([\s\S]*?)<\/sourcefile>/g)) {
        const p = pkg[1] ? `${pkg[1]}/${sf[1]}` : sf[1];
        for (const l of sf[2].matchAll(/<line nr="(\d+)" mi="(\d+)" ci="(\d+)"/g)) put(p, Number(l[1]), Number(l[3]));
      }
    }
  } else {
    // lcov: SF:<path> … DA:<line>,<hits> … end_of_record
    let sf = null;
    for (const line of text.split('\n')) {
      if (line.startsWith('SF:')) {
        const raw = line.slice(3).trim();
        const abs = path.isAbsolute(raw) ? raw : path.resolve(reportDir, raw);
        const rel = path.relative(root, abs);
        sf = rel.startsWith('..') ? raw : rel.split(path.sep).join('/');
      } else if (line.startsWith('DA:') && sf) {
        const [ln, hits] = line.slice(3).split(',');
        put(sf, Number(ln), Number(hits));
      } else if (line.startsWith('end_of_record')) sf = null;
    }
  }
}

// A changed file matches the report entry with the same path, or the longest entry its path
// ends with (JaCoCo knows only package/File.java).
function linesFor(file) {
  if (coverage.has(file)) return coverage.get(file);
  let best = null;
  for (const p of coverage.keys()) {
    if ((file.endsWith('/' + p) || p.endsWith('/' + file)) && (!best || p.length > best.length)) best = p;
  }
  return best ? coverage.get(best) : null;
}

// ---------- compute
let total = 0, covered = 0;
const uncovered = [];   // [file, [lines]]
const notMeasured = [];
for (const [file, lines] of [...changed].sort(([a], [b]) => a.localeCompare(b))) {
  const cov = linesFor(file);
  if (!cov) { notMeasured.push(file); continue; }
  const miss = [];
  for (const n of [...lines].sort((a, b) => a - b)) {
    if (!cov.has(n)) continue; // not executable (comment, type, blank)
    total++;
    if (cov.get(n) > 0) covered++; else miss.push(n);
  }
  if (miss.length) uncovered.push([file, miss]);
}

const ranges = (ns) => {
  const out = [];
  for (let i = 0; i < ns.length; i++) {
    let j = i;
    while (j + 1 < ns.length && ns[j + 1] === ns[j] + 1) j++;
    out.push(i === j ? `${ns[i]}` : `${ns[i]}-${ns[j]}`);
    i = j;
  }
  return out.join(', ');
};

const baseName = base ? base.slice(0, 10) : '(no commits)';
if (total === 0) {
  console.log(`Diff coverage vs ${baseName}: no changed executable lines in the report.`);
} else {
  const pct = (covered / total) * 100;
  const ok = pct + 1e-9 >= min;
  console.log(`Diff coverage vs ${baseName}: ${covered}/${total} changed lines covered = ${pct.toFixed(1)}% (min ${min}%) — ${ok ? 'PASS' : 'FAIL'}`);
  if (uncovered.length) {
    console.log('Uncovered changed lines:');
    for (const [f, ns] of uncovered) console.log(`  ${f}: ${ranges(ns)}`);
  }
  if (notMeasured.length) {
    console.log('Not measured (changed source files missing from the coverage report — no test loads them, or the coverage config excludes them):');
    for (const f of notMeasured) console.log(`  ${f}`);
  }
  process.exit(ok ? 0 : 1);
}
if (notMeasured.length) {
  console.log('Not measured (changed source files missing from the coverage report — no test loads them, or the coverage config excludes them):');
  for (const f of notMeasured) console.log(`  ${f}`);
}
