// Shared helpers for the ho-ag tests (node:test, no dependencies).
import { spawnSync, execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const SRC = path.join(ROOT, 'src');
export const HOOKS = path.join(SRC, 'hooks');

export const tmp = (prefix = 'ho-ag-') => mkdtempSync(path.join(tmpdir(), prefix));

// A throwaway git repo. `commit: false` leaves the branch unborn (no commits yet).
// `files` are written and committed first, e.g. { '.gitignore': 'docs/tasks/\n', 'src/a.ts': '' }.
export function gitRepo({ branch = 'feat/x', commit = true, files = {} } = {}) {
  const dir = tmp('ho-ag-repo-');
  const git = (...args) =>
    execFileSync('git', ['-c', 'user.name=test', '-c', 'user.email=test@example.com', ...args], {
      cwd: dir, stdio: 'ignore',
    });
  git('init', '-q', '-b', 'main');
  for (const [rel, content] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    writeFileSync(path.join(dir, rel), content);
  }
  if (commit) {
    if (Object.keys(files).length) git('add', '-A');
    git('commit', '-q', '--allow-empty', '-m', 'init');
  }
  if (branch !== 'main') git('checkout', '-q', '-b', branch);
  return dir;
}

// Runs a guard hook the way Claude Code does: JSON on stdin, verdict in the exit code.
export function runHook(hook, input, projectDir = tmp()) {
  const r = spawnSync('node', [path.join(HOOKS, `${hook}.mjs`)], {
    input: typeof input === 'string' ? input : JSON.stringify(input),
    env: { ...process.env, CLAUDE_PROJECT_DIR: projectDir },
    encoding: 'utf8',
  });
  return { code: r.status, stderr: r.stderr, stdout: r.stdout };
}

export const bash = (command) => ({ tool_name: 'Bash', tool_input: { command } });
export const file = (tool_name, tool_input) => ({ tool_name, tool_input });
