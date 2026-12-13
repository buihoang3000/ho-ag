#!/usr/bin/env node
// PreToolUse hook for the Bash tool. Unlike settings.json prefix rules, it sees the
// whole command, so flag order, chaining (&&, ;, |) and `cat .env` cannot slip past.
// A block here wins over any allow rule.
//
// The command is parsed with a small shell-like tokenizer (quotes, escapes, heredocs,
// $(...), redirects), so rules look at what a command *does* — the program, its path
// arguments, its redirect targets — and not at text that only *mentions* a file name
// (a quoted message, a heredoc of markdown, a grep pattern).
import { execFileSync } from 'node:child_process';
import { readdirSync } from 'node:fs';
import path from 'node:path';
import {
  block, readInput, secretReason, isGuardFile, isGuardTarget, normalizeToken, normalizePath,
  GUARD_SCOPE, GUARD_BASENAMES,
} from './guard-lib.mjs';

const input = readInput();
const cmd = input?.tool_input?.command;
if (typeof cmd !== 'string' || cmd.trim() === '') process.exit(0);

const projectDir = path.resolve(process.env.CLAUDE_PROJECT_DIR || process.cwd());
// Claude Code keeps the shell's directory between Bash calls (`cd .claude` in one call, a write
// in the next) and reports it in the hook input as `cwd`: start tracking from there.
const startCwd = typeof input?.cwd === 'string' && input.cwd ? path.resolve(input.cwd) : projectDir;

// ---------------------------------------------------------------------------------------
// Parsing
// ---------------------------------------------------------------------------------------

// Removes heredoc bodies from the command and returns them separately.
function splitHeredocs(text) {
  const out = [];
  const bodies = []; // { opener: line that started it, text }
  const pending = []; // { word, dash, opener }
  for (const line of text.split('\n')) {
    if (pending.length) {
      const cur = pending[0];
      const end = cur.dash ? line.replace(/^\t+/, '') : line;
      if (end === cur.word) {
        bodies.push({ opener: cur.opener, text: cur.body.join('\n') });
        pending.shift();
      } else {
        cur.body.push(line);
      }
      continue;
    }
    out.push(line);
    const re = /(?<![<\w])<<(-?)\s*(['"]?)([A-Za-z_][\w.-]*)\2/g;
    let m;
    while ((m = re.exec(line))) pending.push({ word: m[3], dash: m[1] === '-', opener: line, body: [] });
  }
  for (const p of pending) bodies.push({ opener: p.opener, text: p.body.join('\n') }); // unterminated
  return { text: out.join('\n'), bodies };
}

// Pulls the text of $( ... ) and `...` out (outside single quotes) so it is checked too.
function commandSubstitutions(text) {
  const found = [];
  let single = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === "'" && !single) { single = true; continue; }
    if (c === "'" && single) { single = false; continue; }
    if (single) continue;
    if (c === '$' && text[i + 1] === '(' && text[i + 2] !== '(') {
      let depth = 1, j = i + 2;
      for (; j < text.length && depth; j++) {
        if (text[j] === '(') depth++;
        else if (text[j] === ')') depth--;
      }
      found.push(text.slice(i + 2, j - 1));
      i = j - 1;
    } else if (c === '`') {
      const j = text.indexOf('`', i + 1);
      if (j === -1) break;
      found.push(text.slice(i + 1, j));
      i = j;
    }
  }
  return found;
}

// Splits into simple commands. Each segment: { words: [{v, raw, content, single}], redirects: [target], sep }
//   v       normalized word (quotes/punctuation stripped)
//   content quoted text containing whitespace — a message or script, never a path
//   single  the whole word was single-quoted (no $VAR expansion)
function segmentsOf(text) {
  const segs = [];
  let seg = { words: [], redirects: [], sep: '' };
  let word = null; // { raw, quotedSpace, single, anyUnquoted }
  let redirectNext = false;
  let q = ''; // '', "'", '"'

  const newWord = () => ({ raw: '', quotedSpace: false, single: true, anyUnquoted: false, quoted: false });
  const flush = () => {
    if (!word) return;
    const v = normalizeToken(word.raw);
    const w = { v, raw: word.raw, content: word.quotedSpace, single: word.quoted && word.single && !word.anyUnquoted };
    if (redirectNext) { if (!/^&?\d*$/.test(word.raw)) seg.redirects.push(v); redirectNext = false; }
    else seg.words.push(w);
    word = null;
  };
  const endSeg = (sep) => { flush(); if (seg.words.length || seg.redirects.length) segs.push(seg); seg = { words: [], redirects: [], sep }; };
  const add = (c, quoteKind) => {
    if (!word) word = newWord();
    word.raw += c;
    if (quoteKind) { word.quoted = true; if (quoteKind === '"') word.single = false; if (/\s/.test(c)) word.quotedSpace = true; }
    else word.anyUnquoted = true;
  };

  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) {
      if (c === q) { q = ''; continue; }
      if (q === '"' && c === '\\' && i + 1 < text.length) { add(text[++i], q); continue; }
      add(c, q);
      continue;
    }
    if (c === "'" || c === '"') { q = c; if (!word) word = newWord(); word.quoted = true; if (c === '"') word.single = false; continue; }
    if (c === '\\' && i + 1 < text.length) { if (text[i + 1] !== '\n') add(text[i + 1], ''); i++; continue; }
    if (c === '#' && !word) { while (i < text.length && text[i] !== '\n') i++; i--; continue; }
    if (c === '\n' || c === ';') { endSeg(c); continue; }
    if (c === '&' && text[i + 1] === '&') { endSeg('&&'); i++; continue; }
    if (c === '|' && text[i + 1] === '|') { endSeg('||'); i++; continue; }
    if (c === '|') { endSeg('|'); continue; }
    if (c === '&' && text[i + 1] === '>') { flush(); redirectNext = true; i++; if (text[i + 1] === '>') i++; continue; }
    if (c === '&' && text[i + 1] !== '>') { endSeg('&'); continue; }
    if (c === '>' || c === '<') {
      if (word && /^\d+$/.test(word.raw)) word = null; else flush(); // 2> : drop the fd number
      if (c === '<' && text[i + 1] === '<') { i++; if (text[i + 1] === '<') i++; // heredoc marker / here-string: not a file
        while (text[i + 1] === ' ') i++; let j = i + 1; while (j < text.length && !/[\s;|&]/.test(text[j])) j++; i = j - 1; continue; }
      redirectNext = true;
      if (text[i + 1] === '>' || text[i + 1] === '|') i++;
      if (text[i + 1] === '&') { i++; } // >&2 : the next word is an fd, dropped by flush()
      continue;
    }
    if (/\s/.test(c)) { flush(); continue; }
    add(c, '');
  }
  endSeg('');
  return segs;
}

// Programs that run another program: `env X=1 rm …`, `timeout 5 rm …`, `sudo -u x rm …`.
// Dropped (with their options, and the values those options take) so the real program comes
// first. `xargs`/`parallel` also take their paths from stdin, which the hook cannot see.
const WRAPPERS = new Set(['command', 'exec', 'nohup', 'time', 'builtin', 'xargs', 'parallel', 'setsid',
  'caffeinate', 'chronic', 'unbuffer', 'sudo', 'doas', 'stdbuf', 'nice', 'ionice', 'env', 'timeout', 'flock', 'watch']);
const WRAPPER_VALUE_FLAGS = {
  sudo: ['-u', '-g', '-C', '-D', '-h', '-p', '-r', '-t', '-U'], doas: ['-u', '-C'], nice: ['-n'],
  ionice: ['-c', '-n', '-p'], env: ['-u', '-C', '-S', '--unset', '--chdir'], timeout: ['-s', '-k', '--signal', '--kill-after'],
  xargs: ['-I', '-L', '-n', '-P', '-s', '-d', '-E', '-a'], parallel: ['-j', '-S'], flock: ['-w', '-E'],
  watch: ['-n', '-d'], stdbuf: ['-i', '-o', '-e'],
};
const WRAPPER_POSITIONALS = { timeout: 1, flock: 1 }; // timeout DURATION cmd, flock FILE cmd

function unwrap(words) {
  let i = 0;
  let viaXargs = false;
  for (;;) {
    while (i < words.length && /^[A-Za-z_]\w*=/.test(words[i].raw)) i++;
    const w = words[i]?.v;
    if (!WRAPPERS.has(w)) break;
    let j = i + 1;
    while (j < words.length && (words[j].v.startsWith('-') || (w === 'env' && /^[A-Za-z_]\w*=/.test(words[j].raw)))) {
      if ((WRAPPER_VALUE_FLAGS[w] || []).includes(words[j].v)) j++;
      j++;
    }
    j += WRAPPER_POSITIONALS[w] || 0;
    if (j >= words.length) break; // `env` / `xargs` / `time` on their own are the program
    if (w === 'xargs' || w === 'parallel') viaXargs = true;
    i = j;
  }
  return { words: words.slice(i), viaXargs };
}
const program = (words) => unwrap(words).words;

const isFlag = (w) => w.v.startsWith('-') && w.v !== '-' && w.v !== '--';
const hasShort = (flags, ch) => flags.some((f) => /^-[^-]/.test(f) && f.includes(ch));

function currentBranch() {
  try {
    return execFileSync('git', ['branch', '--show-current'], {
      cwd: projectDir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
  } catch { return ''; }
}

// Guard-layer files that `git stash` would take away: modified or untracked ones, plus ignored
// ones when `--all` is used (an uncommitted first install of ho-ag lives entirely there).
// `untracked`: include untracked files; `ignored`: include ignored files too. Tracked files with
// uncommitted changes (e.g. an ho-ag update not committed yet) are always included.
// Values of an option that takes one: `-t DIR`, `-tDIR`, `-rt DIR` (last in a cluster),
// `--target-directory DIR`, `--target-directory=DIR`. Stops at `--`.
function optValues(args, short, long) {
  const out = [];
  for (let i = 0; i < args.length; i++) {
    const v = args[i].v;
    if (v === '--') break;
    // GNU getopt also takes an unambiguous prefix: --target-dir=, --targ, --direct=
    const name = v.startsWith('--') ? v.slice(2).split('=')[0] : '';
    if (long && name.length >= 3 && long.startsWith(name)) {
      if (v.includes('=')) out.push(v.slice(v.indexOf('=') + 1)); else if (args[i + 1]) out.push(args[++i].v);
      continue;
    }
    if (v.startsWith('-') && !v.startsWith('--')) {
      const k = v.indexOf(short, 1);
      if (k < 0) continue;
      if (k === v.length - 1) { if (args[i + 1]) out.push(args[++i].v); } else out.push(v.slice(k + 1));
    }
  }
  return out;
}

// ---- Turning a word into the paths the shell would pass. Variables set earlier in the same
// command line (`D=.claude; rm $D/hooks/x`) and a few well-known ones are filled in; braces and
// globs are expanded against the disk (`rm .cl*/h?oks/x`). What stays unknown — a variable from
// an earlier Bash call, `$(…)`, backticks — is reported as unknown, and the caller asks the user.
let shellVars = new Map();
function knownVar(name) {
  if (shellVars.has(name)) return shellVars.get(name) ?? undefined;
  if (name === 'PWD') return cwdKnown ? segCwd : undefined;
  if (name === 'HOME') return HOME || undefined;
  if (name === 'CLAUDE_PROJECT_DIR') return projectDir;
  if (name === 'TMPDIR') return process.env.TMPDIR || '/tmp';
  return undefined;
}
function substitute(text) {
  if (/`|\$\(/.test(text)) return null;
  let unknown = false;
  const out = text.replace(/\$\{(\w+)(?::?-([^}]*))?\}|\$(\w+)/g, (m, a, def, b) => {
    const v = knownVar(a ?? b);
    if (v !== undefined) return v;
    if (def !== undefined) return def;
    unknown = true;
    return m;
  });
  return unknown ? null : out;
}
// `X=1`, `export X=1`: remembered for later segments. A value the hook cannot work out is unknown.
function followVars(words) {
  let ws = words;
  if (['export', 'declare', 'local', 'readonly', 'typeset'].includes(ws[0]?.v)) ws = ws.slice(1).filter((w) => !isFlag(w));
  if (!ws.length || !ws.every((w) => /^[A-Za-z_]\w*=/.test(w.raw))) return;
  for (const w of ws) {
    const k = w.raw.indexOf('=');
    shellVars.set(w.raw.slice(0, k), substitute(w.raw.slice(k + 1)));
  }
}
function braces(text, budget = { n: 64 }) {
  const m = text.match(/^(.*?)\{([^{}]*,[^{}]*)\}(.*)$/s);
  if (!m || budget.n <= 0) return [text];
  return m[2].split(',').flatMap((part) => { budget.n--; return braces(m[1] + part + m[3], budget); });
}
const GLOB = /[*?[]/;
function globRe(part) {
  let s = '';
  for (let i = 0; i < part.length; i++) {
    const c = part[i];
    if (c === '*') s += '[^/]*';
    else if (c === '?') s += '[^/]';
    else if (c === '[' && part.indexOf(']', i + 2) > i) {
      const j = part.indexOf(']', i + 2);
      let cls = part.slice(i + 1, j);
      if (cls.startsWith('!')) cls = '^' + cls.slice(1);
      s += `[${cls.replace(/\\/g, '\\\\')}]`;
      i = j;
    } else s += c.replace(/[.+^${}()|\\\]]/g, '\\$&');
  }
  return new RegExp(`^${s}$`);
}
function globExpand(text) {
  if (!GLOB.test(text)) return [text];
  const abs = text.startsWith('~') ? HOME + text.slice(1) : path.isAbsolute(text) ? text : (cwdKnown ? path.resolve(segCwd, text) : null);
  if (abs === null) return null;
  let cur = ['/'];
  for (const part of abs.split('/').filter(Boolean)) {
    if (!GLOB.test(part)) { cur = cur.map((c) => path.join(c, part)); continue; }
    const re = globRe(part);
    const next = [];
    for (const c of cur) {
      let entries = [];
      try { entries = readdirSync(c); } catch { /* not a folder */ }
      for (const e of entries) if (re.test(e) && (part.startsWith('.') || !e.startsWith('.'))) next.push(path.join(c, e));
    }
    cur = next.slice(0, 500);
    if (!cur.length) return [text]; // no match: the shell passes the word as it is
  }
  return cur;
}
// -> { paths, unknown }
function resolveWord(raw, single) {
  const text = single ? raw : substitute(raw);
  if (text === null) return { paths: [], unknown: true };
  const paths = [];
  let unknown = false;
  for (const b of single ? [text] : braces(text)) {
    const g = single ? [b] : globExpand(b);
    if (g === null) unknown = true; else paths.push(...g);
  }
  return { paths, unknown };
}
// Every word of a command that can be a path: operands, `--opt=value`, `-oVALUE`.
function pathCandidates(args) {
  const out = [];
  for (const w of args) {
    // Quoted text with spaces is a message or a script — unless it is computed (`"$(…)/x"`).
    if (w.content && (w.single || !/\$\(|`/.test(w.raw))) continue;
    if (isFlag(w)) {
      const eq = w.raw.indexOf('=');
      if (eq > 0) out.push({ raw: w.raw.slice(eq + 1), single: w.single });
      else if (!w.raw.startsWith('--') && w.raw.length > 2) {
        const k = w.raw.slice(2).search(/[./~$]/);
        if (k >= 0) out.push({ raw: w.raw.slice(2 + k), single: w.single });
      }
      continue;
    }
    out.push({ raw: w.raw, single: w.single });
  }
  return out;
}

// Text of an inline script that refers to the guard layer: `'.claude/hooks/x'`,
// `path.join('.claude', 'hooks')`, `'.claude' + '/settings.json'`.
const GUARD_MENTION = (t) => /ho-ag-verify-gate|\.git\/ho-ag-/.test(t) ||
  (/\.claude(?![\w-])/.test(t) && /\b(hooks|scripts|settings(\.local)?(\.json)?|verify-commands|coverage-exclude)\b/.test(t));
const INTERPRETER = /^(node|nodejs|bun|deno|python[\d.]*|pypy3?|ruby|perl|php|osascript|sed|gsed|awk|gawk|mawk|nawk|Rscript|lua|tclsh|groovy|jshell)$/;
// The words of a command that are program text, not file names.
function scriptWords(bin, args) {
  const out = [];
  const after = (names) => { for (let i = 0; i < args.length - 1; i++) if (names.includes(args[i].v)) out.push(args[i + 1].raw); };
  const firstPlain = () => { const w = args.find((x) => !isFlag(x)); if (w) out.push(w.raw); };
  if (/^(sed|gsed)$/.test(bin)) { after(['-e', '--expression']); if (!out.length && !args.some((w) => w.v === '-f')) firstPlain(); }
  else if (/awk$/.test(bin)) { if (!args.some((w) => w.v === '-f')) firstPlain(); }
  else after(['-e', '-E', '-c', '-p', '-r', '--eval', '--print', '--command']);
  for (const w of args) if (w.content && !out.includes(w.raw)) out.push(w.raw);
  return out;
}

// A folder that contains .claude: the project root or anything above it (or unknown).
function holdsGuard(raw) {
  const h = here(raw);
  if (!h || h.startsWith('$') || h === '.') return true;
  if (!path.isAbsolute(h)) return h.startsWith('..') || !cwdKnown;
  return h === '/' || projectDir.startsWith(h + '/');
}

// Not blocked, but the user decides: reported as a permission prompt once nothing is blocked.
const asks = [];
const askUser = (reason) => { if (!asks.includes(reason)) asks.push(reason); };

function guardFilesAtRisk({ untracked = false, ignored = false } = {}) {
  try {
    const args = ['status', '--porcelain=v1', '-z', '--untracked-files=all'];
    if (ignored) args.push('--ignored');
    const out = execFileSync('git', [...args, '--', '.claude'], {
      cwd: projectDir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'],
    });
    return out.split('\0').filter(Boolean)
      .filter((l) => (l.startsWith('??') ? untracked : l.startsWith('!!') ? ignored : true))
      .map((l) => l.slice(3)).filter((p) => isGuardTarget(p));
  } catch { return []; }
}
const listed = (files) => `${files.slice(0, 3).join(', ')}${files.length > 3 ? ', …' : ''}`;

function gitIgnored(absPath) {
  try {
    execFileSync('git', ['check-ignore', '-q', absPath], { cwd: projectDir, stdio: 'ignore' });
    return true;
  } catch { return false; }
}

// ---- Working directory across a command line. `cd .claude && echo {} > settings.json` writes
// .claude/settings.json: relative paths are resolved against the directory the earlier `cd`s
// lead to. A `cd` the hook cannot follow (`cd "$DIR"`, `cd -`, popd) makes the directory unknown.
let segCwd = startCwd;
let cwdKnown = true;
const HOME = process.env.HOME || '';

function followCd(words) {
  const [bin, ...rest] = words.map((w) => w.v);
  if (bin === 'popd') { cwdKnown = false; return; }
  if (bin !== 'cd' && bin !== 'pushd') return;
  const target = rest.filter((v) => !/^-[PLe@]+$/.test(v))[0];
  if (target === undefined) { segCwd = HOME; return; }
  if (target === '-' || /[$`]/.test(target)) { cwdKnown = false; return; }
  const t = target.startsWith('~') ? HOME + target.slice(1) : target;
  segCwd = path.resolve(segCwd, t);
}

// A path word as the guard should see it: relative paths resolved against the tracked cwd and
// shown relative to the project when inside it (`.claude/settings.json`), absolute otherwise.
function here(raw) {
  const p = normalizePath(raw);
  if (!p || p.startsWith('$')) return p;
  const abs = p.startsWith('~') ? HOME + p.slice(1) : path.isAbsolute(p) ? p : (cwdKnown ? path.resolve(segCwd, p) : null);
  if (abs === null) return p;
  const rel = path.relative(projectDir, abs);
  return rel === '' ? '.' : (!rel.startsWith('..') && !path.isAbsolute(rel) ? rel.split(path.sep).join('/') : abs);
}
const unknownCwdGuardName = (raw) => {
  const p = normalizePath(raw);
  return !cwdKnown && p && !path.isAbsolute(p) && !p.startsWith('~') && GUARD_BASENAMES.has(path.posix.basename(p));
};
const gFile = (raw) => isGuardFile(here(raw)) || unknownCwdGuardName(raw);
const gTarget = (raw) => isGuardTarget(here(raw)) || unknownCwdGuardName(raw);
const secretHere = (raw) => secretReason(raw) || secretReason(here(raw));

const GIT_GLOBAL_WITH_VALUE = new Set(['-C', '-c', '--git-dir', '--work-tree', '--namespace', '--exec-path', '--config-env', '--super-prefix']);
function stripGitGlobals(rest) {
  let i = 0;
  while (i < rest.length && rest[i].v.startsWith('-')) {
    i += GIT_GLOBAL_WITH_VALUE.has(rest[i].v) ? 2 : 1; // `--git-dir=x` is one word
  }
  return rest.slice(i);
}

// Regenerable output folders: deleting them never loses work.
const BUILD_DIRS = new Set([
  'node_modules', '.next', 'out', 'dist', 'build', 'coverage', 'playwright-report', 'test-results',
  'blob-report', '.turbo', '.nuxt', '.svelte-kit', '.parcel-cache', 'storybook-static', 'target',
  '.gradle', '__pycache__', '.pytest_cache', '.mypy_cache', '.ruff_cache', '.tox', 'htmlcov',
]);

// ---------------------------------------------------------------------------------------
// Rules
// ---------------------------------------------------------------------------------------

const SQL_CLIENTS = new Set(['psql', 'mysql', 'mariadb', 'sqlite3', 'sqlcmd', 'clickhouse-client', 'cockroach']);
const SEARCH_TOOLS = new Set(['grep', 'egrep', 'fgrep', 'rg', 'ag', 'ack']);
const TEXT_ONLY = new Set(['echo', 'printf']); // their arguments are text, not paths
const SECRET_VAR = /\$\{?\w*(SECRET|TOKEN|PASSWORD|PASSWD|API_?KEY|PRIVATE_?KEY|CREDENTIAL)\w*\}?/i;

// File API calls inside inline scripts (python -c, node -e, heredoc bodies).
const FILE_CALL = /\b(open|readFileSync|readFile|writeFileSync|writeFile|appendFileSync|appendFile|createReadStream|createWriteStream|read_text|read_bytes|write_text|write_bytes|load_dotenv|Path)\s*\(\s*[rfbu]*(['"`])([^'"`\n]+)\2(\s*,\s*(['"])([^'"]*)\5)?/g;
const WRITE_CALL = /^(writeFileSync|writeFile|appendFileSync|appendFile|createWriteStream|write_text|write_bytes)$/;

function checkScriptText(text) {
  for (const m of text.matchAll(FILE_CALL)) {
    const [, fn, , file, , , mode] = m;
    const reason = secretHere(file);
    if (reason) block(`script opens secret material: ${reason}`);
    const writes = WRITE_CALL.test(fn) || (fn === 'open' && /[wax+]/.test(mode || ''));
    if (writes && gFile(file)) block(`script writes to the guard layer ("${file}"; protected: ${GUARD_SCOPE}).`);
  }
}

const BIN_ALIASES = { bsdtar: 'tar', gtar: 'tar', gcp: 'cp', gmv: 'mv', gln: 'ln', ginstall: 'install', gsed: 'sed' };
// `git -C <dir> …` runs git in <dir>: its relative paths are resolved from there.
function checkSegment(seg, next, heredocBodies, depth, pipeIn = '') {
  const ws = unwrap(seg.words).words;
  const dirs = [];
  if (path.posix.basename(ws[0]?.v ?? '') === 'git') {
    for (let i = 1; i < ws.length && ws[i].v.startsWith('-'); i++) {
      if (ws[i].v === '-C' && ws[i + 1]) dirs.push(ws[++i]);
      else if (GIT_GLOBAL_WITH_VALUE.has(ws[i].v)) i++;
    }
  }
  if (!dirs.length) return checkSegmentAt(seg, next, heredocBodies, depth, pipeIn);
  const saved = [segCwd, cwdKnown];
  for (const d of dirs) {
    const { paths, unknown } = resolveWord(d.raw, d.single);
    if (unknown || paths.length !== 1) cwdKnown = false;
    else segCwd = path.resolve(segCwd, paths[0]);
  }
  checkSegmentAt(seg, next, heredocBodies, depth, pipeIn);
  [segCwd, cwdKnown] = saved;
}

function checkSegmentAt(seg, next, heredocBodies, depth, pipeIn) {
  const { words: ws, viaXargs } = unwrap(seg.words);
  if (ws.length === 0 && seg.redirects.length === 0) return;
  const base = path.posix.basename(ws[0]?.v ?? '');
  const bin = BIN_ALIASES[base] ?? base;
  // git's global options come before the subcommand (`git -C <dir> merge …`, `git -c k=v push …`,
  // `git --no-pager log`). Drop them so every git rule sees the subcommand first.
  const args = bin === 'git' ? stripGitGlobals(ws.slice(1)) : ws.slice(1);
  const flags = args.filter(isFlag).map((w) => w.v);
  const plain = args.filter((w) => !isFlag(w));

  // 1. Push to main/master.
  if (bin === 'git' && args.some((w) => w.v === 'push')) {
    const after = args.slice(args.findIndex((w) => w.v === 'push') + 1);
    const refs = after.filter((w) => !isFlag(w)).slice(1).map((w) => w.v);
    if (refs.some((r) => /(^|:|\+)(refs\/heads\/)?(main|master)$/.test(r)) ||
        after.some((w) => w.v === '--all' || w.v === '--mirror')) {
      block('pushing to main/master. Push a feature branch and open a pull request.');
    }
    if (refs.length === 0 && ['main', 'master'].includes(currentBranch())) {
      block('bare `git push` while on main/master. Create a branch first (git checkout -b feat/...).');
    }
  }

  // 2. Recursive delete: allowed only for regenerable or git-ignored folders inside the
  //    project, with or without -f (the risk is in the target, not the flag).
  if (bin === 'rm') {
    const recursive = hasShort(flags, 'r') || hasShort(flags, 'R') || flags.includes('--recursive');
    if (recursive) {
      for (const w of plain) {
        const t = (w.single ? null : substitute(w.raw)) ?? w.v;
        if (/[*?]/.test(t) || t.startsWith('~') || t.startsWith('$')) block(`recursive delete of "${t}" (wildcard or home path).`);
        const abs = path.resolve(cwdKnown ? segCwd : projectDir, t);
        if (abs === projectDir || !abs.startsWith(projectDir + path.sep)) {
          block(`recursive delete outside the project or of the project itself ("${t}").`);
        }
        // The guard layer is protected whether or not .claude/ is git-ignored.
        const rel = path.relative(projectDir, abs).split(path.sep).join('/');
        if (isGuardTarget(rel)) {
          block(`recursive delete of the guard layer ("${t}"; protected: ${GUARD_SCOPE}).`);
        }
        if (!BUILD_DIRS.has(path.basename(abs)) && !gitIgnored(abs)) {
          block(`recursive delete of "${t}", which is not a build folder and not git-ignored, so it may hold work that is not committed.`);
        }
      }
    }
  }

  // 3. Secret files in path positions: program arguments and redirect targets.
  //    Skipped: text of echo/printf, quoted messages/scripts, and the pattern of a search tool.
  const pathWords = [];
  if (!TEXT_ONLY.has(bin)) {
    let patternSeen = !SEARCH_TOOLS.has(bin) && !(bin === 'git' && args[0]?.v === 'grep');
    const list = bin === 'git' && args[0]?.v === 'grep' ? args.slice(1) : args;
    for (let i = 0; i < list.length; i++) {
      const w = list[i];
      if (w.content) continue;
      if (!patternSeen && (w.v === '-e' || w.v === '--regexp' || w.v === '-f')) { i++; patternSeen = true; continue; }
      if (isFlag(w)) {
        const eq = w.v.indexOf('='); // --env-file=.env
        if (eq > 0) pathWords.push(w.v.slice(eq + 1));
        continue;
      }
      if (!patternSeen) { patternSeen = true; continue; }
      pathWords.push(w.v);
    }
    if (ws[0] && !ws[0].content) pathWords.push(ws[0].v);
  }
  for (const p of [...pathWords, ...seg.redirects]) {
    const reason = secretHere(p);
    if (reason) block(`command touches secret material: ${reason}`);
  }
  // Inline scripts: python -c "...", node -e "...". A shell's -c / eval text is a command.
  const SHELLS = ['sh', 'bash', 'zsh', 'dash', 'eval'];
  for (const w of args) {
    if (SHELLS.includes(bin) && !isFlag(w)) analyze(w.raw, depth + 1);
    else checkScriptText(w.raw); // only matches real file-API calls such as open('...')
  }

  // 4. Dumping the environment or printing a secret-looking variable.
  if (bin === 'printenv' ||
      (bin === 'env' && args.every((w) => isFlag(w) || /^[A-Za-z_]\w*=/.test(w.raw))) ||
      (bin === 'export' && (args.length === 0 || flags.includes('-p'))) ||
      (bin === 'declare' && (hasShort(flags, 'x') || hasShort(flags, 'p')) && plain.length === 0) ||
      (bin === 'set' && args.length === 0) ||
      [...pathWords, ...plain.map((w) => w.v)].some((p) => /^\/proc\/(self|\d+)\/environ$/.test(p))) {
    block('dumping environment variables can print secrets.');
  }
  if (TEXT_ONLY.has(bin) && args.some((w) => !w.single && SECRET_VAR.test(w.raw))) {
    block('printing a secret-looking environment variable.');
  }

  // 5. git commands that throw away uncommitted work.
  if (bin === 'git') {
    const sub = args.find((w) => !isFlag(w))?.v;
    if (sub === 'clean' && (hasShort(flags, 'f') || flags.includes('--force'))) block('`git clean -f` deletes untracked files.');
    if ((sub === 'checkout' || sub === 'restore') && !flags.includes('--staged') &&
        plain.some((w) => ['.', './', ':/'].includes(w.v))) {
      block(`\`git ${sub} .\` discards uncommitted changes.`);
    }
    if (sub === 'stash' && plain.some((w) => w.v === 'drop' || w.v === 'clear')) block('`git stash drop/clear` deletes stashed work.');
    // Stashing or resetting while the guard layer has uncommitted changes takes it off the disk
    // or back to the last committed ho-ag — an older guard with fixed holes, maybe no gate — until
    // `git stash pop` (or for good, with reset --hard). Typical moment: right after updating ho-ag.
    //   plain `git stash`: tracked guard files with changes; `-u`: also untracked; `-a`: also
    //   ignored. A `git stash push -- <paths>` that leaves .claude alone is fine.
    if (sub === 'stash' && !plain.some((w) => ['list', 'show', 'pop', 'apply', 'branch', 'drop', 'clear'].includes(w.v))) {
      const all = hasShort(flags, 'a') || flags.includes('--all');
      const untracked = all || hasShort(flags, 'u') || flags.includes('--include-untracked');
      const dd = args.findIndex((w) => w.v === '--');
      const pathspec = dd >= 0 ? args.slice(dd + 1).map((w) => w.v) : null;
      const reachesGuard = !pathspec || pathspec.some((p) => {
        const h = here(p);
        return h === '.' || h === '.claude' || h.startsWith('.claude/') || gTarget(p);
      });
      const atRisk = reachesGuard ? guardFilesAtRisk({ untracked, ignored: all }) : [];
      if (atRisk.length) {
        block(`\`git stash${all ? ' --all' : untracked ? ' -u' : ''}\` would take the guard layer back to ` +
          `the last committed version or off the disk (${listed(atRisk)} not committed). Commit the ` +
          'ho-ag install or update first, or stash only other paths (`git stash push -- <paths>`).');
      }
    }
    // Switching commits while the guard layer has uncommitted changes: with -f the changes are
    // thrown away (like reset --hard); without it git may carry them over or refuse, but the
    // other branch can bring an older guard, so the user decides.
    if ((sub === 'checkout' || sub === 'switch') && !args.includes('--') && !args.some((w) => w.v === '--')) {
      const force = flags.some((f) => ['-f', '--force', '--discard-changes'].includes(f)) || (hasShort(flags, 'f') && sub === 'checkout');
      const newBranch = ['-b', '-B', '-c', '-C', '--orphan'];
      const rest = [];
      for (let i = 1; i < args.length; i++) {
        if (newBranch.includes(args[i].v)) { i++; continue; }
        if (!isFlag(args[i])) rest.push(args[i].v);
      }
      if (force || rest.length) {
        const atRisk = guardFilesAtRisk();
        if (atRisk.length && force) {
          block(`\`git ${sub} -f\` would throw away the uncommitted guard layer (${listed(atRisk)}) and put the ` +
            'older committed one back. Commit the ho-ag install or update first.');
        }
        if (atRisk.length) {
          askUser(`\`git ${sub} ${rest.join(' ')}\` switches commits while the guard layer has uncommitted changes ` +
            `(${listed(atRisk)}); the other commit may bring an older guard. Commit the ho-ag update first if unsure`);
        }
      }
    }
    if (sub === 'reset' && (flags.includes('--hard') || flags.includes('--merge'))) {
      const atRisk = guardFilesAtRisk();
      if (atRisk.length) {
        block(`\`git reset ${flags.includes('--hard') ? '--hard' : '--merge'}\` would throw away the uncommitted ` +
          `guard layer (${listed(atRisk)}) and put the older committed one back. Commit the ho-ag ` +
          'install or update first.');
      }
    }
  }

  // 6. Docker commands that destroy volumes.
  if (bin === 'docker' || bin === 'docker-compose') {
    const a = plain.map((w) => w.v);
    if (a[0] === 'volume' && ['rm', 'prune'].includes(a[1])) block('deleting Docker volumes destroys data.');
    if (a.includes('down') && (hasShort(flags, 'v') || flags.includes('--volumes'))) block('`compose down -v` deletes the volumes and their data.');
    if (a.includes('prune') && flags.includes('--volumes')) block('pruning with --volumes destroys data.');
  }

  // 7. Database reset tools of this stack.
  const line = ws.map((w) => w.v).join(' ');
  if (/\bprisma\s+migrate\s+reset\b|\bprisma\s+db\s+push\b.*--force-reset|\bdrizzle-kit\s+drop\b|\balembic\s+downgrade\s+base\b|\bflyway:clean\b|\bflyway\s+clean\b/.test(line)) {
    block(`database reset (\`${line}\`) wipes data.`);
  }

  // 8. Destructive SQL — only when a SQL client is actually run.
  if (ws.some((w) => SQL_CLIENTS.has(w.v))) {
    const sql = [ws.map((w) => w.raw).join(' '), ...heredocBodies].join('\n');
    if (/\b(DROP\s+(TABLE|DATABASE|SCHEMA)|TRUNCATE\s+(TABLE\s+)?\w)/i.test(sql)) block('destructive SQL (DROP/TRUNCATE).');
    if (/\bDELETE\s+FROM\s+[\w."]+\s*(;|$)/im.test(sql)) block('SQL DELETE without a WHERE clause.');
  }

  // 9. Download piped straight into a shell.
  if ((bin === 'curl' || bin === 'wget') && next && next.sep === '|') {
    const nb = program(next.words)[0]?.v;
    const real = nb === 'sudo' ? program(next.words)[1]?.v : nb;
    if (['sh', 'bash', 'zsh', 'dash'].includes(real)) block('piping a download straight into a shell.');
  }

  // 10. Antigravity CLI, if someone runs it: never with all approvals switched off.
  if (bin === 'agy' && args.some((w) => w.v.startsWith('--dangerously-skip-permissions'))) {
    block('`agy --dangerously-skip-permissions` lets Antigravity run any command unchecked. Grant the specific permissions it needs instead.');
  }

  // 11. Changing the guard layer through the shell — its files and its folders (.claude,
  //     .claude/hooks, .claude/scripts). Reading or copying it out (cat, jq, cp -r to /tmp) is fine.
  const guardBlock = (what) => block(`${what} (protected: ${GUARD_SCOPE}).`);
  if (seg.redirects.some(gFile)) guardBlock('redirecting output into the guard layer');
  const pathArgs = plain.filter((w) => !w.content).map((w) => w.v);
  const touches = pathArgs.some(gTarget);
  const WRITE_BINS = ['rm', 'rmdir', 'unlink', 'chmod', 'chown', 'chattr', 'chflags', 'truncate', 'tee', 'shred'];
  if (touches && WRITE_BINS.includes(bin)) guardBlock(`\`${bin}\` on the guard layer`);
  if (touches && (bin === 'sed' || bin === 'perl') && (hasShort(flags, 'i') || flags.some((f) => f.startsWith('--in-place')))) {
    guardBlock(`in-place edit of the guard layer with ${bin}`);
  }
  // GNU `-t DIR` / `--target-directory=DIR` names the destination first; every other path is
  // then a source (rsync's -t means "keep times", so it is not one of them).
  const targetDirs = ['cp', 'mv', 'ln', 'install'].includes(bin) ? optValues(args, 't', 'target-directory') : [];
  if (targetDirs.some(gTarget)) guardBlock(`\`${bin} -t\` into the guard layer`);
  if (!targetDirs.length && ['cp', 'mv', 'ln', 'install', 'rsync', 'ditto', 'scp'].includes(bin) && pathArgs.length &&
      gTarget(pathArgs[pathArgs.length - 1])) {
    guardBlock(`\`${bin}\` into the guard layer`);
  }
  // Unpacking an archive: the destination is -C/--directory (tar) or -d (unzip), else the cwd.
  const tarExtract = bin === 'tar' && (hasShort(flags, 'x') || flags.includes('--extract') || flags.includes('--get') ||
    /^[A-Za-z]*x[A-Za-z]*$/.test(args[0]?.v ?? ''));
  // `unzip -l/-t/-v/-Z/-p/-z` lists, tests or prints the archive: nothing is written.
  const unzipExtract = bin === 'unzip' && !flags.some((f) => /^-[ltvZpz]/.test(f));
  if (tarExtract || unzipExtract) {
    const dests = bin === 'tar' ? optValues(args, 'C', 'directory') : optValues(args, 'd', null);
    if ((dests.length ? dests : ['.']).some(gTarget)) guardBlock(`unpacking an archive into the guard layer with ${bin}`);
    // Above .claude the archive may hold .claude/hooks/… — the hook cannot see inside it.
    else if ((dests.length ? dests : ['.']).some(holdsGuard)) {
      askUser(`\`${bin}\` unpacks an archive into a folder that holds the guard layer; its contents are not checked`);
    }
  }
  if ((bin === 'cpio' && (hasShort(flags, 'i') || flags.includes('--extract'))) ||
      (/^7zz?a?$|^7za$/.test(bin) && ['x', 'e'].includes(plain[0]?.v) && !flags.some((f) => f.startsWith('-o')))) {
    if (holdsGuard('.')) askUser(`\`${bin}\` unpacks an archive into a folder that holds the guard layer; its contents are not checked`);
  }
  // Patches: the files they change are inside the patch, which the hook does not read.
  if (bin === 'git' && ['apply', 'am'].includes(plain[0]?.v) && !flags.includes('--check') &&
      !(flags.some((f) => ['--stat', '--numstat', '--summary'].includes(f)) && !flags.includes('--apply'))) {
    askUser(`\`git ${plain[0].v}\` changes the files named inside the patch, which is not checked against the guard layer`);
  }
  if (bin === 'patch' && !flags.some((f) => ['--dry-run', '--check', '-C'].includes(f))) {
    askUser('`patch` changes the files named inside the patch, which is not checked against the guard layer');
  }
  if (bin === 'mv' && touches) guardBlock('moving or renaming the guard layer (it would stop loading)');
  if (bin === 'find' && touches && args.some((w) => ['-delete', '-exec', '-execdir', '-ok', '-okdir'].includes(w.v))) {
    guardBlock('`find` that deletes or runs commands inside the guard layer');
  }
  if (bin === 'git' && ['checkout', 'restore', 'rm', 'mv', 'clean'].includes(plain[0]?.v) && touches) {
    guardBlock('git command that changes the guard layer');
  }
  if (bin === 'dd' && args.some((w) => w.v.startsWith('of=') && gFile(w.v.slice(3)))) guardBlock('dd into the guard layer');

  // 11b. Every other way in. Shell commands that write files are too many to list (curl -o,
  //      sort -o, ditto, awk -i inplace, an editor…), so the rule is the other way round: a
  //      command that names the guard layer must be one that only reads it. Paths are taken
  //      after variables, braces and globs; inline scripts are checked as text.
  for (const r of seg.redirects) {
    const { paths, unknown } = resolveWord(r, false);
    if (paths.some(gFile)) guardBlock('redirecting output into the guard layer');
    if (unknown) askUser(`output goes to \`${r}\`, a path the hook cannot work out; it could be in the guard layer`);
  }
  if (INTERPRETER.test(bin) && scriptWords(bin, args).some(GUARD_MENTION)) {
    guardBlock(`a ${bin} script that refers to the guard layer`);
  }
  const named = [];
  const unresolved = [];
  for (const c of pathCandidates(args)) {
    const { paths, unknown } = resolveWord(c.raw, c.single);
    const hit = paths.find(gTarget);
    if (hit) named.push(c.raw);
    if (unknown) unresolved.push(c.raw);
  }
  if (viaXargs) {
    if (!READ_BINS.has(bin) && !(bin === 'git' && GIT_READS.has(plain[0]?.v))) {
      if (/\.claude(?![\w-])/.test(pipeIn)) guardBlock(`\`xargs ${bin}\` on paths listed from .claude`);
      askUser(`\`xargs ${bin}\` runs on paths from its input, which the hook cannot see; they could be in the guard layer`);
    }
  } else if (named.length && !readsOnly(bin, args, flags, plain, named)) {
    guardBlock(`\`${bin}\` names the guard layer (${named[0]}); only commands that read it may`);
  }
  // Copies and unpacking: only the destination matters, now with variables and globs filled in.
  if (COPY_BINS.has(bin) || tarExtract || unzipExtract) {
    const dests = COPY_BINS.has(bin)
      ? (targetDirs.length ? targetDirs : pathCandidates(args).slice(-1).map((c) => c.raw))
      : (bin === 'tar' ? optValues(args, 'C', 'directory') : optValues(args, 'd', null));
    for (const d of dests) {
      const { paths, unknown } = resolveWord(d, false);
      if (paths.some(gTarget)) guardBlock(`\`${bin}\` into the guard layer (${d})`);
      if (unknown) askUser(`\`${bin}\` writes to \`${d}\`, a path the hook cannot work out; it could be in the guard layer`);
    }
  }
  if (!readsOnly(bin, args, flags, plain, [])) {
    const writer = FILE_WRITERS.has(bin);
    // A computed value with spaces (`--body "$(cat /tmp/b.md)"`) is text unless it names .claude.
    const unsure = unresolved.filter((r) => writer || /\.claude/.test(r) || (!/\s/.test(r) && r.includes('/')));
    if (unsure.length) askUser(`\`${bin}\` gets a path the hook cannot work out (${unsure[0]}); it could be in the guard layer`);
    if (!cwdKnown && pathCandidates(args).some((c) => !path.isAbsolute(c.raw) && !c.raw.startsWith('~') && (writer || c.raw.includes('/')))) {
      askUser(`\`${bin}\` uses relative paths after a \`cd\` the hook cannot follow; they could be in the guard layer`);
    }
  }
}

// Commands that may name the guard layer: they only read it, or a rule above already decided.
const READ_BINS = new Set(['cat', 'less', 'more', 'head', 'tail', 'bat', 'wc', 'diff', 'cmp', 'comm', 'ls', 'tree',
  'stat', 'file', 'du', 'realpath', 'readlink', 'basename', 'dirname', 'jq', 'yq', 'md5', 'md5sum', 'sha1sum',
  'sha256sum', 'sha512sum', 'shasum', 'cksum', 'b2sum', 'od', 'xxd', 'hexdump', 'strings', 'nl', 'test', '[',
  'grep', 'egrep', 'fgrep', 'rg', 'ag', 'ack', 'echo', 'printf', 'column', 'cut', 'tr', 'fold', 'expand',
  'pwd', 'which', 'type', 'whereis', 'cd', 'pushd', 'popd', 'true', 'false', 'git-check-ignore']);
// Reading from the guard layer is fine for these; where they write is checked separately (the
// destination of a copy, where an archive is unpacked, `dd of=`).
const COPY_BINS = new Set(['cp', 'ln', 'install', 'rsync', 'ditto', 'scp']);
const OWN_RULE_BINS = new Set([...COPY_BINS, 'tar', 'unzip', 'dd']);
const GIT_READS = new Set(['diff', 'log', 'show', 'status', 'blame', 'ls-files', 'ls-tree', 'cat-file', 'grep',
  'check-ignore', 'check-attr', 'rev-parse', 'add', 'commit', 'shortlog', 'describe', 'whatchanged', 'annotate', 'difftool',
  // own rules above:
  'checkout', 'restore', 'rm', 'mv', 'clean', 'stash', 'reset', 'apply', 'am', 'switch']);
const RUNNERS = /^(node|nodejs|bun|deno|python[\d.]*|bash|sh|zsh|dash)$/;
const FILE_WRITERS = new Set(['rm', 'rmdir', 'unlink', 'cp', 'mv', 'ln', 'install', 'rsync', 'ditto', 'tee', 'truncate',
  'shred', 'chmod', 'chown', 'chattr', 'chflags', 'touch', 'mkdir', 'dd', 'sed', 'perl', 'awk', 'gawk', 'sort', 'tar',
  'unzip', '7z', 'cpio', 'curl', 'wget', 'patch', 'xattr', 'setfacl', 'mkfifo', 'vim', 'vi', 'nvim', 'nano', 'ex', 'ed', 'emacs']);
function readsOnly(bin, args, flags, plain, named) {
  if (OWN_RULE_BINS.has(bin)) return true;
  if (bin === 'find') return !args.some((w) => /^-(delete|exec|execdir|ok|okdir|fprint0?|fprintf|fls)$/.test(w.v));
  if (bin === 'git') return GIT_READS.has(plain[0]?.v);
  if (bin === 'sed') return !hasShort(flags, 'i') && !flags.some((f) => f.startsWith('--in-place'));
  if (bin === 'perl') return !hasShort(flags, 'i');
  if (/awk$/.test(bin)) return !args.some((w, i) => w.v === '-i' && args[i + 1]?.v === 'inplace') && !flags.includes('-iinplace');
  if (bin === 'sort') return !flags.some((f) => f === '-o' || f.startsWith('-o') || f.startsWith('--output'));
  if (bin === 'uniq') return plain.length <= 1;
  if (bin === 'zip') return !(plain[0] && gTarget(plain[0].v)); // zip <archive> <sources…>
  // Running a guard script (`node .claude/scripts/diff-coverage.mjs`) is fine: the script is
  // the only guard path named.
  if (RUNNERS.test(bin)) return named.length > 0 && named.every((n) => n === plain[0]?.raw);
  return READ_BINS.has(bin);
}

// ---------------------------------------------------------------------------------------
// Run
// ---------------------------------------------------------------------------------------

function analyze(text, depth = 0) {
  if (depth > 5) return;
  const { text: withoutBodies, bodies } = splitHeredocs(text);
  for (const b of bodies) {
    // A heredoc fed to a shell is a script of commands; anything else is data or code text.
    if (/(^|[\s|;&(])(sudo\s+)?(ba|z|da)?sh(\s+-s)?\s*<</.test(b.opener)) analyze(b.text, depth + 1);
    else {
      checkScriptText(b.text);
      // A heredoc fed to an interpreter (`python3 - <<EOF`, `node <<EOF`) is a script.
      const fedTo = b.opener.split(/<</)[0].split(/[|;&]/).pop().trim().split(/\s+/).map((x) => path.posix.basename(x));
      if (fedTo.some((x) => INTERPRETER.test(x)) && GUARD_MENTION(b.text)) {
        block(`a script fed to ${fedTo.find((x) => INTERPRETER.test(x))} refers to the guard layer (protected: ${GUARD_SCOPE}).`);
      }
    }
  }
  const segs = segmentsOf(withoutBodies);
  if (depth === 0) {
    segCwd = startCwd;
    cwdKnown = true;
    shellVars = new Map();
  }
  let pipeIn = '';
  for (let i = 0; i < segs.length; i++) {
    pipeIn = segs[i].sep === '|' ? `${pipeIn} | ${segs[i - 1].words.map((w) => w.raw).join(' ')} ${segs[i - 1].redirects.join(' ')}` : '';
    const own = bodies.filter((b) => segs[i].words.some((w) => w.raw && b.opener.includes(w.raw))).map((b) => b.text);
    checkSegment(segs[i], segs[i + 1], own, depth, pipeIn);
    followCd(program(segs[i].words));
    followVars(segs[i].words);
  }
  for (const sub of commandSubstitutions(withoutBodies)) analyze(sub, depth + 1);
}

analyze(cmd);
if (asks.length) {
  process.stdout.write(JSON.stringify({
    hookSpecificOutput: {
      hookEventName: 'PreToolUse',
      permissionDecision: 'ask',
      permissionDecisionReason: `ho-ag guard: ${asks.join('; ')}. Approve only if you know what it changes.`,
    },
  }));
}
process.exit(0);
