import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { writeFileSync, mkdirSync, readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { HOOKS, gitRepo, tmp } from './helpers.mjs';

const GATE = path.join(HOOKS, 'verify-gate.mjs');
const stop = (project, session) =>
  spawnSync('node', [GATE], {
    input: JSON.stringify({ hook_event_name: 'Stop', session_id: session, stop_hook_active: false }),
    env: { ...process.env, CLAUDE_PROJECT_DIR: project }, encoding: 'utf8',
  });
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

  test('fails open on bad input or outside a git repo', () => {
    const dir = tmp();
    commands(dir, 'exit 1\n');
    assert.equal(stop(dir, randomUUID()).status, 0);
    const r = spawnSync('node', [GATE], { input: 'not json', env: { ...process.env, CLAUDE_PROJECT_DIR: dir }, encoding: 'utf8' });
    assert.equal(r.status, 0);
  });
});
