import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync, mkdirSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { ROOT, SRC, tmp, gitRepo, runHook, bash } from './helpers.mjs';

const INSTALL = path.join(ROOT, 'install.sh');
const install = (args, opts = {}) =>
  spawnSync('bash', [INSTALL, ...args], { encoding: 'utf8', input: '', ...opts });
const read = (...p) => readFileSync(path.join(...p), 'utf8');

// Every file the installer should place, derived from src/ so the test follows new files.
function expectedFiles() {
  const out = ['CLAUDE.md', 'AGENTS.md', '.claude/settings.json'];
  for (const dir of ['rules', 'skills', 'agents', 'hooks']) {
    const walk = (d) => {
      for (const name of readdirSync(d)) {
        const full = path.join(d, name);
        if (statSync(full).isDirectory()) walk(full);
        else if (name !== '.gitkeep' && name !== '.DS_Store') {
          out.push(path.join('.claude', dir, path.relative(path.join(SRC, dir), full)));
        }
      }
    };
    if (existsSync(path.join(SRC, dir))) walk(path.join(SRC, dir));
  }
  return out;
}

describe('install.sh', () => {
  test('fresh install copies every source file and stamps the version', () => {
    const target = gitRepo();
    const r = install(['-y', target]);
    assert.equal(r.status, 0, r.stderr);
    for (const rel of expectedFiles()) {
      assert.ok(existsSync(path.join(target, rel)), `missing ${rel}`);
    }
    assert.equal(read(target, 'CLAUDE.md'), read(SRC, 'CLAUDE.md'));
    assert.match(read(target, '.claude/ho-ag-version'), new RegExp(`version=${read(ROOT, 'VERSION').trim()}`));
  });

  test('re-running changes nothing', () => {
    const target = gitRepo();
    install(['-y', target]);
    const r = install(['-y', target]);
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /0 added, 0 updated/);
    assert.equal((read(target, '.gitignore').match(/# ho-ag/g) || []).length, 1, 'gitignore block added twice');
  });

  test('an existing file that differs is backed up; own files are kept', () => {
    const target = gitRepo();
    writeFileSync(path.join(target, 'CLAUDE.md'), '# my old rules\n');
    mkdirSync(path.join(target, '.claude/skills/mine'), { recursive: true });
    writeFileSync(path.join(target, '.claude/skills/mine/SKILL.md'), 'mine\n');
    const r = install(['-y', target]);
    assert.equal(r.status, 0, r.stderr);
    assert.equal(read(target, 'CLAUDE.md.bak'), '# my old rules\n');
    assert.equal(read(target, 'CLAUDE.md'), read(SRC, 'CLAUDE.md'));
    assert.equal(read(target, '.claude/skills/mine/SKILL.md'), 'mine\n');
  });

  test('gitignore lines are added once, even without a trailing newline', () => {
    const target = gitRepo();
    writeFileSync(path.join(target, '.gitignore'), 'node_modules/');
    install(['-y', target]);
    const lines = read(target, '.gitignore').split('\n');
    assert.equal(lines[0], 'node_modules/');
    for (const l of ['docs/tasks/', 'CLAUDE.local.md', '.claude/settings.local.json', 'CLAUDE.md.bak']) {
      assert.ok(lines.includes(l), `missing ${l}`);
    }
  });

  test('--dry-run writes nothing', () => {
    const target = gitRepo();
    const r = install(['--dry-run', target]);
    assert.equal(r.status, 0, r.stderr);
    assert.ok(!existsSync(path.join(target, 'CLAUDE.md')));
    assert.ok(!existsSync(path.join(target, '.claude')));
    assert.ok(!existsSync(path.join(target, '.gitignore')));
  });

  test('without a terminal and without -y it refuses to install', () => {
    const target = gitRepo();
    const r = install([target]);
    assert.notEqual(r.status, 0);
    assert.ok(!existsSync(path.join(target, 'CLAUDE.md')));
  });

  test('bad arguments fail', () => {
    assert.notEqual(install([]).status, 0);
    assert.notEqual(install(['--nope', tmp()]).status, 0);
    assert.notEqual(install(['-y', path.join(tmp(), 'does-not-exist')]).status, 0);
  });

  test('the installed hooks work in the target repo', () => {
    const target = gitRepo();
    install(['-y', target]);
    const r = spawnSync('node', [path.join(target, '.claude/hooks/bash-guard.mjs')], {
      input: JSON.stringify(bash('cat .env')),
      env: { ...process.env, CLAUDE_PROJECT_DIR: target }, encoding: 'utf8',
    });
    assert.equal(r.status, 2, r.stderr);
  });
});
