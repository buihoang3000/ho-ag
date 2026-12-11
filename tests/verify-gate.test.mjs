import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { writeFileSync, mkdirSync, readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { HOOKS, gitRepo, tmp } from './helpers.mjs';

const GATE = path.join(HOOKS, 'verify-gate.mjs');
const fire = (event, project, session) =>
  spawnSync('node', [GATE], {
    input: JSON.stringify({ hook_event_name: event, session_id: session, prompt: 'hi' }),
    env: { ...process.env, CLAUDE_PROJECT_DIR: project }, encoding: 'utf8',
  });
const stop = (project, session) => fire('Stop', project, session);
const prompt = (project, session) => fire('UserPromptSubmit', project, session);
const commands = (dir, text) => {
  mkdirSync(path.join(dir, '.claude'), { recursive: true });
  writeFileSync(path.join(dir, '.claude/verify-commands'), text);
};
// .claude/ is ignored like in a real install, so the config itself does not count as a change.
const project = () => gitRepo({ files: { '.gitignore': '.claude/\n', 'a.txt': 'a\n' } });

describe('verify-gate', () => {
  test('does nothing without .claude/verify-commands', () => {
    const dir = project();
    writeFileSync(path.join(dir, 'a.txt'), 'changed\n');
    assert.equal(stop(dir, randomUUID()).status, 0);
  });

  test('skips a read-only turn (clean working tree) even if a command would fail', () => {
    const dir = project();
    commands(dir, 'exit 1\n');
    assert.equal(stop(dir, randomUUID()).status, 0);
  });

  test('blocks when a command fails and shows its output', () => {
    const dir = project();
    commands(dir, '# comment\necho ok\necho "3 tests failed" && exit 1\n');
    writeFileSync(path.join(dir, 'a.txt'), 'changed\n');
    const r = stop(dir, randomUUID());
    assert.equal(r.status, 2);
    assert.match(r.stderr, /`echo "3 tests failed" && exit 1` failed \(exit 1\)/);
    assert.match(r.stderr, /3 tests failed/);
    assert.match(r.stderr, /Never skip, delete or weaken a test/);
  });

  test('allows stopping when every command passes, then reuses the green result', () => {
    const dir = project();
    const counter = path.join(tmp(), 'runs');
    commands(dir, `echo run >> ${counter}\n`);
    writeFileSync(path.join(dir, 'a.txt'), 'changed\n');
    const session = randomUUID();
    assert.equal(stop(dir, session).status, 0);
    assert.equal(stop(dir, session).status, 0);
    assert.equal(readFileSync(counter, 'utf8').trim().split('\n').length, 1, 'commands ran twice on the same content');
    writeFileSync(path.join(dir, 'a.txt'), 'changed again\n');
    assert.equal(stop(dir, session).status, 0);
    assert.equal(readFileSync(counter, 'utf8').trim().split('\n').length, 2, 'new content must be checked');
  });

  test('new untracked files count as changes', () => {
    const dir = project();
    commands(dir, 'exit 1\n');
    writeFileSync(path.join(dir, 'new.ts'), 'x\n');
    assert.equal(stop(dir, randomUUID()).status, 2);
  });

  test('gives up after 3 blocks in a session so it can never trap Claude', () => {
    const dir = project();
    commands(dir, 'exit 1\n');
    writeFileSync(path.join(dir, 'a.txt'), 'changed\n');
    const session = randomUUID();
    assert.equal(stop(dir, session).status, 2);
    assert.equal(stop(dir, session).status, 2);
    assert.equal(stop(dir, session).status, 2);
    const r = stop(dir, session);
    assert.equal(r.status, 0);
    assert.match(r.stderr, /still failing after 3 attempts/);
  });

  test('a question while uncommitted changes exist does not run the checks', () => {
    const dir = project();
    const counter = path.join(tmp(), 'runs');
    commands(dir, `echo run >> ${counter}; exit 1\n`);
    writeFileSync(path.join(dir, 'a.txt'), 'work in progress\n'); // left from earlier
    const session = randomUUID();
    const p = prompt(dir, session);
    assert.equal(p.status, 0);
    assert.equal(p.stdout, '', 'UserPromptSubmit must print nothing (stdout goes into the context)');
    assert.equal(stop(dir, session).status, 0, 'read-only turn must not be blocked');
    assert.throws(() => readFileSync(counter), 'commands must not run on a read-only turn');
  });

  test('a turn that changes code is checked even if the tree was already dirty', () => {
    const dir = project();
    commands(dir, 'exit 1\n');
    writeFileSync(path.join(dir, 'a.txt'), 'work in progress\n');
    const session = randomUUID();
    prompt(dir, session);
    writeFileSync(path.join(dir, 'a.txt'), 'changed in this turn\n');
    assert.equal(stop(dir, session).status, 2);
  });

  test('the block counter resets on the next user message', () => {
    const dir = project();
    commands(dir, 'exit 1\n');
    const session = randomUUID();
    prompt(dir, session);
    writeFileSync(path.join(dir, 'a.txt'), 'turn 1\n');
    for (let i = 0; i < 3; i++) assert.equal(stop(dir, session).status, 2);
    assert.equal(stop(dir, session).status, 0, 'gives up after 3');
    prompt(dir, session); // new turn
    writeFileSync(path.join(dir, 'a.txt'), 'turn 2\n');
    assert.equal(stop(dir, session).status, 2, 'a new turn that changes code is gated again');
  });

  test('works in a repo with no commits yet', () => {
    const dir = gitRepo({ commit: false });
    commands(dir, 'exit 1\n');
    writeFileSync(path.join(dir, '.gitignore'), '.claude/\n');
    writeFileSync(path.join(dir, 'a.txt'), 'x\n');
    assert.equal(stop(dir, randomUUID()).status, 2);
  });

  test('stops on its own within its total budget and says which checks did not run', () => {
    const dir = project();
    commands(dir, 'sleep 1\nsleep 1\necho third\n');
    writeFileSync(path.join(dir, 'a.txt'), 'changed\n');
    const r = spawnSync('node', [GATE], {
      input: JSON.stringify({ hook_event_name: 'Stop', session_id: randomUUID() }),
      env: { ...process.env, CLAUDE_PROJECT_DIR: dir, HO_AG_GATE_BUDGET_MS: '1500' }, encoding: 'utf8',
    });
    assert.equal(r.status, 2, 'out of budget is not a pass');
    assert.match(r.stderr, /budget/);
  });

  test('the total budget stays below the Stop hook timeout in settings.json', () => {
    const settings = JSON.parse(readFileSync(path.join(HOOKS, '..', 'settings.json'), 'utf8'));
    const hookTimeoutS = settings.hooks.Stop[0].hooks[0].timeout;
    const src = readFileSync(GATE, 'utf8');
    const m = /TOTAL_BUDGET_MS = Number\(process\.env\.HO_AG_GATE_BUDGET_MS\) \|\| (\d+) \* 60 \* 1000/.exec(src);
    assert.ok(m, 'TOTAL_BUDGET_MS not found');
    assert.ok(Number(m[1]) * 60 < hookTimeoutS, `${m[1]} min must be below ${hookTimeoutS}s`);
  });

  test('experiments (exp/ branches) are not gated', () => {
    const dir = gitRepo({ branch: 'exp/try-ws', files: { '.gitignore': '.claude/\n', 'a.txt': 'a\n' } });
    commands(dir, 'exit 1\n');
    writeFileSync(path.join(dir, 'a.txt'), 'quick hack\n');
    assert.equal(stop(dir, randomUUID()).status, 0);
  });

  test('fails open on bad input or outside a git repo', () => {
    const dir = tmp();
    commands(dir, 'exit 1\n');
    assert.equal(stop(dir, randomUUID()).status, 0);
    const r = spawnSync('node', [GATE], { input: 'not json', env: { ...process.env, CLAUDE_PROJECT_DIR: dir }, encoding: 'utf8' });
    assert.equal(r.status, 0);
  });
});
