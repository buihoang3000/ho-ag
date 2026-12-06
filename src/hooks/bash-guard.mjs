#!/usr/bin/env node
// PreToolUse hook for the Bash tool. Unlike settings.json prefix rules, it sees the
// whole command, so flag order, chaining (&&, ;, |) and `cat .env` cannot slip past.
// A block here wins over any allow rule. Patterns are deliberately broad:
// a false positive only means the user runs the command themselves.
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { block, readInput, secretReason, isGuardFile } from './guard-lib.mjs';

const cmd = readInput()?.tool_input?.command;
if (typeof cmd !== 'string' || cmd.trim() === '') process.exit(0);

const projectDir = process.env.CLAUDE_PROJECT_DIR || process.cwd();

// Rough, quote-unaware split into simple commands, then into words.
const segments = cmd.split(/\n|;|&&|\|\||\|/).map((s) => s.trim()).filter(Boolean);
const words = (seg) =>
  seg
    .split(/\s+/)
    .map((w) => w.replace(/^['"(]+|['")]+$/g, ''))
    .filter(Boolean);
const stripEnv = (ws) => {
  let i = 0;
  while (i < ws.length && /^[A-Za-z_]\w*=/.test(ws[i])) i++; // FOO=bar cmd ...
  return ws.slice(i);
};
const flagsOf = (ws) => ws.filter((w) => w.startsWith('-') && w !== '-' && w !== '--');
const hasShort = (flags, ch) => flags.some((f) => /^-[^-]/.test(f) && f.includes(ch));

function currentBranch() {
  try {
    return execFileSync('git', ['branch', '--show-current'], {
      cwd: projectDir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
  } catch {
    return '';
  }
}

for (const seg of segments) {
  const ws = stripEnv(words(seg));
  if (ws.length === 0) continue;
  const [bin, ...args] = ws;
  const flags = flagsOf(args);

  // 1. Push to main/master: explicit ref, --all/--mirror, or a bare push while on main.
  if (bin === 'git' && args.includes('push')) {
    const after = args.slice(args.indexOf('push') + 1);
    const refs = after.filter((w) => !w.startsWith('-')).slice(1); // first non-flag is the remote
    const toMain = refs.some((r) => /(^|:|\+)(refs\/heads\/)?(main|master)$/.test(r));
    if (toMain || after.includes('--all') || after.includes('--mirror')) {
      block('pushing to main/master. Push a feature branch and open a pull request.');
    }
    if (refs.length === 0 && ['main', 'master'].includes(currentBranch())) {
      block('bare `git push` while on main/master. Create a branch first (git checkout -b feat/...).');
    }
  }

  // 2. rm: recursive + force in any flag order, or recursive on a dangerous target.
  if (bin === 'rm') {
    const recursive = hasShort(flags, 'r') || hasShort(flags, 'R') || flags.includes('--recursive');
    const force = hasShort(flags, 'f') || flags.includes('--force');
    if (recursive && force) block(`recursive force delete (\`${seg}\`).`);
    if (recursive) {
      const targets = args.filter((w) => !w.startsWith('-'));
      const outside = targets.some((t) => {
        if (['/', '~', '~/', '$HOME', '..', '../', '*', '.', './'].includes(t)) return true;
        if (t.startsWith('~') || t.startsWith('$HOME')) return true;
        return path.isAbsolute(t) && !path.resolve(t).startsWith(path.resolve(projectDir) + path.sep);
      });
      if (outside) block(`recursive delete of a path outside the project (\`${seg}\`).`);
    }
  }

  // 3. Secret files, whatever the command (cat, grep, cp, base64, node -e ...).
  //    Lines that only touch .gitignore are fine (echo ".env" >> .gitignore).
  if (!seg.includes('.gitignore')) {
    for (const w of ws) {
      const reason = secretReason(w);
      if (reason) block(`command touches secret material: ${reason}`);
    }
  }

  // 4. Dumping environment variables or printing a secret-looking variable.
  if (bin === 'printenv' || (bin === 'env' && args.every((a) => a.startsWith('-'))) ||
      (bin === 'export' && (args.length === 0 || args.includes('-p'))) || (bin === 'set' && args.length === 0)) {
    block('dumping environment variables can print secrets.');
  }
  if (['echo', 'printf'].includes(bin) &&
      /\$\{?\w*(SECRET|TOKEN|PASSWORD|PASSWD|API_?KEY|PRIVATE_?KEY|CREDENTIAL)\w*\}?/i.test(seg)) {
    block('printing a secret-looking environment variable.');
  }

  // 5. git commands that throw away uncommitted work.
  if (bin === 'git') {
    const sub = args.find((w) => !w.startsWith('-'));
    if (sub === 'clean' && (hasShort(flags, 'f') || flags.includes('--force'))) {
      block('`git clean -f` deletes untracked files.');
    }
    if ((sub === 'checkout' || sub === 'restore') && !flags.includes('--staged') &&
        args.some((w) => w === '.' || w === './' || w === ':/')) {
      block(`\`git ${sub} .\` discards uncommitted changes.`);
    }
    if (sub === 'stash' && (args.includes('drop') || args.includes('clear'))) {
      block('`git stash drop/clear` deletes stashed work.');
    }
  }

  // 6. Docker commands that destroy volumes (database data lives there).
  if (bin === 'docker' || bin === 'docker-compose') {
    if (args[0] === 'volume' && ['rm', 'prune'].includes(args[1])) block('deleting Docker volumes destroys data.');
    if (args.includes('down') && (hasShort(flags, 'v') || flags.includes('--volumes'))) {
      block('`compose down -v` deletes the volumes and their data.');
    }
    if (args.includes('prune') && flags.includes('--volumes')) block('pruning with --volumes destroys data.');
  }

  // 8. Antigravity CLI must keep its own approvals: the ho-ag hooks cannot see what agy does.
  if (bin === 'agy' && args.some((a) => a.startsWith('--dangerously-skip-permissions'))) {
    block('`agy --dangerously-skip-permissions` lets Antigravity run any command unchecked. Pre-approve specific actions in ~/.gemini/antigravity-cli/settings.json instead.');
  }

  // 7. Database reset / drop tools used in this stack.
  if (/\bprisma\s+migrate\s+reset\b|\bprisma\s+db\s+push\b.*--force-reset|\bdrizzle-kit\s+drop\b|\balembic\s+downgrade\s+base\b|\bflyway:clean\b|\bflyway\s+clean\b/.test(seg)) {
    block(`database reset (\`${seg}\`) wipes data.`);
  }
}

// Whole-command checks (patterns may span a pipe).
if (/\b(curl|wget)\b[^|]*\|\s*(sudo\s+)?(ba|z)?sh\b/.test(cmd)) {
  block('piping a download straight into a shell.');
}
if (/\b(DROP\s+(TABLE|DATABASE|SCHEMA)|TRUNCATE\s+(TABLE\s+)?\w)/i.test(cmd)) {
  block('destructive SQL (DROP/TRUNCATE).');
}
if (/\bDELETE\s+FROM\s+[\w."]+\s*(;|"|'|$)/im.test(cmd)) {
  block('SQL DELETE without a WHERE clause.');
}
// 9. Changing the guard layer through the shell (reading it is fine).
if (cmd.split(/\s+/).some(isGuardFile) &&
    /(>|\btee\b|\bsed\s+-i|\bperl\s+-i|\bmv\b|\bcp\b|\brm\b|\bchmod\b|\bln\b|\btruncate\b|writeFile|\bopen\()/.test(cmd)) {
  block('changing the guard layer (.claude/hooks, .claude/settings*.json) through the shell.');
}

process.exit(0);
