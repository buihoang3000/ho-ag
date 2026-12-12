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

// Drops leading VAR=value assignments and simple wrappers so the real program comes first.
function program(words) {
  let i = 0;
  while (i < words.length && /^[A-Za-z_]\w*=/.test(words[i].raw)) i++;
  while (i < words.length && ['command', 'exec', 'nohup', 'time', 'builtin', 'xargs'].includes(words[i].v)) {
    i++;
    while (i < words.length && words[i].v.startsWith('-')) i++;
  }
  return words.slice(i);
}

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
    if (long && v === `--${long}`) { if (args[i + 1]) out.push(args[++i].v); continue; }
    if (long && v.startsWith(`--${long}=`)) { out.push(v.slice(long.length + 3)); continue; }
    if (v.startsWith('-') && !v.startsWith('--')) {
      const k = v.indexOf(short, 1);
      if (k < 0) continue;
      if (k === v.length - 1) { if (args[i + 1]) out.push(args[++i].v); } else out.push(v.slice(k + 1));
    }
  }
  return out;
}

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

function checkSegment(seg, next, heredocBodies, depth) {
  const ws = program(seg.words);
  if (ws.length === 0 && seg.redirects.length === 0) return;
  const bin = ws[0]?.v ?? '';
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
        const t = w.v;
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
  if (!targetDirs.length && ['cp', 'mv', 'ln', 'install', 'rsync'].includes(bin) && pathArgs.length &&
      gTarget(pathArgs[pathArgs.length - 1])) {
    guardBlock(`\`${bin}\` into the guard layer`);
  }
  // Unpacking an archive: the destination is -C/--directory (tar) or -d (unzip), else the cwd.
  const tarExtract = bin === 'tar' && (hasShort(flags, 'x') || flags.includes('--extract') || flags.includes('--get') ||
    /^[A-Za-z]*x[A-Za-z]*$/.test(args[0]?.v ?? ''));
  if (tarExtract || bin === 'unzip') {
    const dests = bin === 'tar' ? optValues(args, 'C', 'directory') : optValues(args, 'd', null);
    if ((dests.length ? dests : ['.']).some(gTarget)) guardBlock(`unpacking an archive into the guard layer with ${bin}`);
  }
  if (bin === 'mv' && touches) guardBlock('moving or renaming the guard layer (it would stop loading)');
  if (bin === 'find' && touches && args.some((w) => ['-delete', '-exec', '-execdir', '-ok', '-okdir'].includes(w.v))) {
    guardBlock('`find` that deletes or runs commands inside the guard layer');
  }
  if (bin === 'git' && ['checkout', 'restore', 'rm', 'mv', 'clean'].includes(plain[0]?.v) && touches) {
    guardBlock('git command that changes the guard layer');
  }
  if (bin === 'dd' && args.some((w) => w.v.startsWith('of=') && gFile(w.v.slice(3)))) guardBlock('dd into the guard layer');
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
    else checkScriptText(b.text);
  }
  const segs = segmentsOf(withoutBodies);
  if (depth === 0) {
    segCwd = startCwd;
    cwdKnown = true;
  }
  for (let i = 0; i < segs.length; i++) {
    const own = bodies.filter((b) => segs[i].words.some((w) => w.raw && b.opener.includes(w.raw))).map((b) => b.text);
    checkSegment(segs[i], segs[i + 1], own, depth);
    followCd(program(segs[i].words));
  }
  for (const sub of commandSubstitutions(withoutBodies)) analyze(sub, depth + 1);
}

analyze(cmd);
process.exit(0);
