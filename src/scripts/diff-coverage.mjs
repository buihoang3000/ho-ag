#!/usr/bin/env node
// Diff coverage: how many of the added or changed source lines are covered by tests.
//
//   node .claude/scripts/diff-coverage.mjs --report <file> [<file> ...] [--report <file> ...]
//        [--base <git-ref>] [--min 80] [--exclude <regex>]
//
// Reports: lcov (Vitest, Jest, c8, coverage.py `--cov-report=lcov`) and JaCoCo XML (Spring).
// Base:    default is the merge-base with origin/HEAD, main or master; the diff includes
//          committed changes since then, uncommitted changes and new untracked files.
// Counted: lines the coverage report marks as executable, in changed source files.
//          Not counted: tests, `.d.ts`, `*.config.*`, Storybook stories, `.claude/`, and the
//          globs in `.claude/coverage-exclude` (one per line, `#` comments; written by the user
//          only — the guard protects it — for files unit tests cannot reach, e.g. a DB seed).
// Not measured: a changed source file the report does not list at all — no test loads it,
//          or the coverage config leaves it out. This FAILS the check: an untested new file
//          must not pass. Fix: test it, or include it in the coverage config (Vitest
//          `coverage.include`, Jest `collectCoverageFrom`, coverage.py `source`) so it is
//          measured. A file with no runtime code (types only) is then reported with zero
//          executable lines and passes. Files unit tests cannot reach (DB seed, generated
//          code) go in `.claude/coverage-exclude`, which the user writes. --exclude <regex>
//          (matched against the repo path) is for CI pipelines that call the script directly.
// Exit:    0 = at or above --min and nothing unmeasured (or nothing to measure),
//          1 = below --min or a changed file is not measured, 2 = usage error.
import { readFileSync, existsSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import path from 'node:path';

// ---------- arguments
const argv = process.argv.slice(2);
const reports = [];
let base = '';
let min = 80;
let exclude = null;
let afterReport = false;
for (let i = 0; i < argv.length; i++) {
  const a = argv[i];
  if (a === '--report') { reports.push(argv[++i]); afterReport = true; continue; }
  else if (a === '--base') base = argv[++i];
  else if (a === '--min') min = Number(argv[++i]);
  else if (a === '--exclude') {
    try { exclude = new RegExp(argv[++i]); } catch { console.error(`invalid --exclude regex: ${argv[i]}`); process.exit(2); }
  }
  else if (a === '-h' || a === '--help') { usage(0); }
  // More paths right after --report are reports too, so a shell glob works:
  // --report apps/*/coverage/lcov.info  →  --report apps/web/… apps/api/…
  else if (afterReport && !a.startsWith('-')) { reports.push(a); continue; }
  else { console.error(`unknown argument: ${a}`); usage(2); }
  afterReport = false;
}
function usage(code) {
  console.error('usage: diff-coverage.mjs --report <lcov|jacoco.xml> [more reports…] [--base <ref>] [--min 80] [--exclude <regex>]');
  process.exit(code);
}
if (reports.length === 0 || Number.isNaN(min)) usage(2);
// A glob the shell could not expand (e.g. packages/*/… in a repo without packages/) stays as
// literal text: skip it. A plain path that does not exist is an error.
for (const r of reports.splice(0)) {
  if (r && existsSync(r)) reports.push(r);
  else if (/[*?[]/.test(r ?? '')) console.log(`note: no file matches ${r} — skipped`);
  else { console.error(`coverage report not found: ${r} — run the tests with coverage first.`); process.exit(2); }
}
if (reports.length === 0) {
  console.error('no coverage report found — run the tests with coverage first.');
  process.exit(2);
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
// Not application code: tests, type declarations, tool config, Storybook, agent tooling.
const NOT_COUNTED = new RegExp([
  String.raw`\.d\.ts$`, String.raw`\.(test|spec|stories)\.[^/]+$`,
  String.raw`(^|/)(__tests__|__mocks__|e2e|tests?)/`, String.raw`(^|/)src/test/`,
  String.raw`(^|/)test_[^/]+\.py$`, String.raw`_test\.py$`, String.raw`(^|/)conftest\.py$`,
  String.raw`(^|/)[^/]+\.config\.[^/]+$`, // next.config.mjs, vitest.config.ts, eslint.config.js, …
  String.raw`(^|/)\.(claude|storybook|husky)/`,
].join('|'));
// .claude/coverage-exclude: gitignore-like globs. `*` and `?` stay inside one folder, `**`
// crosses folders, a pattern without `/` matches the file name anywhere.
const globToRegExp = (g) => {
  const body = g.replace(/[.+^${}()|[\]\\]/g, '\\$&')
    .replace(/\*\*\//g, '\u0000').replace(/\*\*/g, '\u0001')
    .replace(/\*/g, '[^/]*').replace(/\?/g, '[^/]').replace(/\u0000/g, '(.*/)?').replace(/\u0001/g, '.*');
  return new RegExp(g.includes('/') ? `^${body.replace(/^\//, '')}$` : `(^|/)${body}$`);
};
const excludeFile = path.join(root, '.claude', 'coverage-exclude');
const userGlobs = existsSync(excludeFile)
  ? readFileSync(excludeFile, 'utf8').split('\n').map((l) => l.trim()).filter((l) => l && !l.startsWith('#'))
  : [];
const userExcludes = userGlobs.map((g) => [g, globToRegExp(g)]);
const excludedByUser = new Set();
const counted = (f) => {
  if (!SOURCE.test(f) || NOT_COUNTED.test(f) || (exclude && exclude.test(f))) return false;
  const hit = userExcludes.find(([, re]) => re.test(f));
  if (hit) { excludedByUser.add(`${f}  (${hit[0]})`); return false; }
  return true;
};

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
// A file listed in the report with no executable lines (types only) is measured: empty map.
const known = (p) => { if (!coverage.has(p)) coverage.set(p, new Map()); };
const put = (p, line, hits) => {
  known(p);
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
        known(p);
        for (const l of sf[2].matchAll(/<line nr="(\d+)" mi="(\d+)" ci="(\d+)"/g)) put(p, Number(l[1]), Number(l[3]));
      }
    }
  } else {
    // lcov: SF:<path> … DA:<line>,<hits> … end_of_record
    let sf = null;
    for (const line of text.split('\n')) {
      if (line.startsWith('SF:')) {
        sf = resolveSource(line.slice(3).trim(), reportDir);
        known(sf);
      } else if (line.startsWith('DA:') && sf) {
        const [ln, hits] = line.slice(3).split(',');
        put(sf, Number(ln), Number(hits));
      } else if (line.startsWith('end_of_record')) sf = null;
    }
  }
}

// lcov paths are relative to where the test tool ran (the package root for Vitest/Jest in a
// monorepo: `SF:src/a.ts` in apps/web/coverage/lcov.info means apps/web/src/a.ts), not to the
// report's folder. Try the report folder and each parent up to the repo root, then the current
// directory, and take the first that holds the file. Nothing found: keep the raw path, which
// still matches by suffix below.
function resolveSource(raw, reportDir) {
  const toRepo = (abs) => {
    const rel = path.relative(root, abs);
    return rel.startsWith('..') || path.isAbsolute(rel) ? null : rel.split(path.sep).join('/');
  };
  if (path.isAbsolute(raw)) return toRepo(raw) ?? raw;
  const bases = [];
  for (let dir = reportDir; ; dir = path.dirname(dir)) {
    bases.push(dir);
    if (dir === root || dir === path.dirname(dir)) break;
  }
  bases.push(process.cwd(), root);
  for (const base of bases) {
    const abs = path.resolve(base, raw);
    if (existsSync(abs)) { const rel = toRepo(abs); if (rel) return rel; }
  }
  return raw;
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
const pct = total ? (covered / total) * 100 : 100;
const coverageOk = pct + 1e-9 >= min;
const ok = coverageOk && notMeasured.length === 0;

if (total === 0 && notMeasured.length === 0) {
  console.log(`Diff coverage vs ${baseName}: no changed executable lines in the report — PASS`);
  for (const f of [...excludedByUser].sort()) console.log(`  excluded by .claude/coverage-exclude: ${f}`);
  process.exit(0);
}
if (total > 0) {
  console.log(`Diff coverage vs ${baseName}: ${covered}/${total} changed lines covered = ${pct.toFixed(1)}% (min ${min}%) — ${coverageOk ? 'PASS' : 'FAIL'}`);
} else {
  console.log(`Diff coverage vs ${baseName}: no measured changed lines.`);
}
if (uncovered.length) {
  console.log('Uncovered changed lines:');
  for (const [f, ns] of uncovered) console.log(`  ${f}: ${ranges(ns)}`);
}
if (notMeasured.length) {
  console.log(`FAIL — ${notMeasured.length} changed source file(s) not in the coverage report (no test loads them, or the coverage config leaves them out):`);
  for (const f of notMeasured) console.log(`  ${f}`);
  console.log('Fix: add tests that exercise them, or include them in the coverage config so they are measured ' +
    '(Vitest coverage.include, Jest collectCoverageFrom, coverage.py source). Files unit tests cannot reach ' +
    '(DB seed, generated code): ask the user to add a glob to .claude/coverage-exclude.');
}
if (excludedByUser.size) {
  console.log('Excluded by .claude/coverage-exclude:');
  for (const f of [...excludedByUser].sort()) console.log(`  ${f}`);
}
console.log(ok ? 'Result: PASS' : 'Result: FAIL');
process.exit(ok ? 0 : 1);
