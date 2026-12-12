// Shared helpers for the ho-ag guard hooks.
// Hook contract (Claude Code PreToolUse): the hook reads JSON on stdin;
// exit 0 = allow, exit 2 = block (stderr is shown to Claude as the reason).
import { readFileSync } from 'node:fs';
import path from 'node:path';

export const HANDOFF =
  'Do not rewrite the command to get around this guard. If it is really needed, ' +
  'show the user the exact command and what it does, and ask them to run it themselves.';

export function block(reason, { handoff = true } = {}) {
  process.stderr.write(`BLOCKED by ho-ag guard: ${reason}${handoff ? ' ' + HANDOFF : ''}\n`);
  process.exit(2);
}

// Fail closed: input we cannot parse is blocked, never silently allowed.
export function readInput() {
  try {
    return JSON.parse(readFileSync(0, 'utf8'));
  } catch {
    block('the guard hook could not parse its input.', { handoff: false });
  }
}

// Placeholder templates stay readable and editable; they must hold fake values only.
const DOTENV_TEMPLATE = /^\.env\.(example|sample|template|dist)$/;

// Strips quotes, backticks and punctuation that surround a word in prose or markdown,
// e.g. `.env.example`: -> .env.example, (.env.local) -> .env.local
export function normalizeToken(raw) {
  let t = String(raw).replace(/^[`'"(\[{]+/, '');
  // Trailing punctuation, in any mix: `.env`.  .env.example`:  (.env.local),
  // A sentence-ending dot is not part of the name; "." and ".." stay (they are paths).
  for (let prev = ''; prev !== t; ) {
    prev = t;
    t = t.replace(/[`'")\]},;:!?]+$/, '');
    if (!/^\.+\/?$/.test(t)) t = t.replace(/(?<=[^./])\.+$/, '');
  }
  return t;
}

// A token as a path: punctuation stripped, then `.` and `..` segments resolved, so
// `.claude/skills/../hooks/x` is seen as `.claude/hooks/x`. A trailing slash is kept.
export function normalizePath(raw) {
  const t = normalizeToken(raw);
  return t === '' ? '' : path.posix.normalize(t);
}

// Returns a reason string when the path looks like secret material, else null.
export function secretReason(rawPath) {
  const p = normalizePath(rawPath);
  if (p === '') return null;
  const base = p.split('/').pop();
  if (/^\.env/.test(base) && !DOTENV_TEMPLATE.test(base)) {
    return `"${p}" is a dotenv file (only .env.example/.sample/.template/.dist are allowed).`;
  }
  if (/\.(pem|key|p12|pfx|jks|keystore)$/i.test(base)) return `"${p}" looks like a key or certificate file.`;
  if (/^id_(rsa|ecdsa|ed25519|dsa)(\.pub)?$/.test(base)) return `"${p}" is an SSH key.`;
  if (base === 'credentials.json' || base === '.npmrc' || base === '.pgpass' || base === '.netrc') {
    return `"${p}" usually holds credentials.`;
  }
  if (/(^|\/)\.(ssh|aws|kube|gnupg)(\/|$)/.test(p)) return `"${p}" is inside a credentials folder.`;
  if (/(^|\/)secrets(\/|$)/.test(p)) return `"${p}" is inside a secrets folder.`;
  return null;
}

// The guard layer: what the agent must not be able to switch off. Single definition, used by
// every rule in both hooks.
//   folders under .claude/ whose whole content is protected: the hooks, and the scripts the
//   checks run (e.g. diff coverage);
//   single files under .claude/: settings and the verify-gate's command list.
const GUARD_DIRS = ['hooks', 'scripts'];
const GUARD_FILES = ['settings.json', 'settings.local.json', 'verify-commands', 'coverage-exclude'];
const dirs = GUARD_DIRS.join('|');
const files = GUARD_FILES.map((f) => f.replace(/\./g, '\\.')).join('|');
const GUARD_FILE_RE = new RegExp(String.raw`(^|/)\.claude/((${dirs})/|(${files})$)` +
  // the verify-gate's own state: its green-run marker and its session files
  String.raw`|(^|/)\.git/ho-ag-[\w.-]+$|(^|/)ho-ag-verify-gate(/|$)`);
const GUARD_DIR_RE = new RegExp(String.raw`(^|/)\.claude(/(${dirs}))?/?$`);

// File names that are only ever guard-layer files. Used when a `cd` went somewhere the hook
// cannot know (`cd "$DIR"`): a relative write to one of these names is treated as a guard write.
export const GUARD_BASENAMES = new Set([
  ...GUARD_FILES, 'ho-ag-verify-gate.pass', 'ho-ag-manifest', 'ho-ag-version',
  'bash-guard.mjs', 'file-guard.mjs', 'guard-lib.mjs', 'verify-gate.mjs', 'diff-coverage.mjs',
]);

// What the block messages name, so Claude reads the real scope of the guard.
export const GUARD_SCOPE = [...GUARD_DIRS.map((d) => `.claude/${d}/`), ...GUARD_FILES.map((f) => `.claude/${f}`),
  '.git/ho-ag-*', 'the verify-gate state folder'].join(', ');

// A file inside the guard layer (writing, moving or deleting it switches a guard off).
export function isGuardFile(rawPath) {
  return GUARD_FILE_RE.test(normalizePath(rawPath));
}

// `.claude` itself or one of the protected folders (deleting it removes the guard layer).
export function isGuardDir(rawPath) {
  return GUARD_DIR_RE.test(normalizePath(rawPath));
}

// Anything that is, or would put files into, the guard layer (cp/mv/ln destinations).
export function isGuardTarget(rawPath) {
  return isGuardFile(rawPath) || isGuardDir(rawPath);
}
