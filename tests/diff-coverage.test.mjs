import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync, execFileSync } from 'node:child_process';
import { writeFileSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { SRC, gitRepo } from './helpers.mjs';

const SCRIPT = path.join(SRC, 'scripts', 'diff-coverage.mjs');
const run = (cwd, ...args) => spawnSync('node', [SCRIPT, ...args], { cwd, encoding: 'utf8' });
const write = (dir, rel, text) => {
  mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
  writeFileSync(path.join(dir, rel), text);
};
const lines = (n, word = 'x') => Array.from({ length: n }, (_, i) => `${word}${i + 1}`).join('\n') + '\n';
const lcov = (file, hits) =>
  `SF:${file}\n${Object.entries(hits).map(([l, h]) => `DA:${l},${h}`).join('\n')}\nend_of_record\n`;

// main has src/a.ts (10 lines) committed; the branch changes lines 3-6 of it.
function repo() {
  const dir = gitRepo({ branch: 'main', files: { 'src/a.ts': lines(10) } });
  execFileSync('git', ['checkout', '-q', '-b', 'feat/x'], { cwd: dir });
  write(dir, 'src/a.ts', lines(10).replace('x3\nx4\nx5\nx6\n', 'y3\ny4\ny5\ny6\n'));
  return dir;
}

describe('diff-coverage', () => {
  test('passes when changed executable lines reach the minimum', () => {
    const dir = repo();
    write(dir, 'coverage/lcov.info', lcov('src/a.ts', { 3: 1, 4: 2, 5: 1, 6: 0, 8: 0 }));
    const r = run(dir, '--report', 'coverage/lcov.info', '--min', '75');
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.match(r.stdout, /3\/4 changed lines covered = 75\.0%.*PASS/);
    assert.match(r.stdout, /src\/a\.ts: 6$/m);
  });

  test('fails below the minimum and lists uncovered lines as ranges', () => {
    const dir = repo();
    write(dir, 'coverage/lcov.info', lcov('src/a.ts', { 3: 1, 4: 0, 5: 0, 6: 0 }));
    const r = run(dir, '--report', 'coverage/lcov.info', '--min', '80');
    assert.equal(r.status, 1);
    assert.match(r.stdout, /1\/4 .* 25\.0% \(min 80%\) — FAIL/);
    assert.match(r.stdout, /src\/a\.ts: 4-6$/m);
  });

  test('lines the report does not list (comments, types) are not counted', () => {
    const dir = repo();
    write(dir, 'coverage/lcov.info', lcov('src/a.ts', { 3: 1, 1: 0, 2: 0 }));
    const r = run(dir, '--report', 'coverage/lcov.info');
    assert.equal(r.status, 0);
    assert.match(r.stdout, /1\/1 changed lines covered = 100\.0%/);
  });

  test('absolute lcov paths are matched to repo files', () => {
    const dir = repo();
    write(dir, 'coverage/lcov.info', lcov(path.join(dir, 'src/a.ts'), { 3: 1, 4: 1, 5: 1, 6: 1 }));
    const r = run(dir, '--report', 'coverage/lcov.info');
    assert.match(r.stdout, /4\/4 .* 100\.0%/);
  });

  test('new untracked source files count in full; test files never count', () => {
    const dir = repo();
    write(dir, 'src/b.ts', lines(2));
    write(dir, 'src/b.test.ts', lines(5));
    write(dir, 'coverage/lcov.info',
      lcov('src/a.ts', { 3: 1, 4: 1, 5: 1, 6: 1 }) + lcov('src/b.ts', { 1: 0, 2: 0 }) + lcov('src/b.test.ts', { 1: 0 }));
    const r = run(dir, '--report', 'coverage/lcov.info', '--min', '80');
    assert.equal(r.status, 1);
    assert.match(r.stdout, /4\/6 .* 66\.7%/);
    assert.match(r.stdout, /src\/b\.ts: 1-2$/m);
    assert.doesNotMatch(r.stdout, /b\.test\.ts/);
  });

  test('a changed file missing from the report fails, even when the rest is 100%', () => {
    const dir = repo();
    write(dir, 'src/c.ts', lines(3));
    write(dir, 'coverage/lcov.info', lcov('src/a.ts', { 3: 1, 4: 1, 5: 1, 6: 1 }));
    const r = run(dir, '--report', 'coverage/lcov.info');
    assert.equal(r.status, 1, r.stdout);
    assert.match(r.stdout, /not in the coverage report[\s\S]*src\/c\.ts/);
    assert.match(r.stdout, /Result: FAIL/);
  });

  test('a brand-new untested file fails when it is the only change', () => {
    const dir = gitRepo({ files: { 'src/a.ts': lines(2) } });
    write(dir, 'src/new-feature.ts', lines(20));
    write(dir, 'coverage/lcov.info', lcov('src/a.ts', { 1: 1 }));
    const r = run(dir, '--report', 'coverage/lcov.info');
    assert.equal(r.status, 1, r.stdout);
    assert.match(r.stdout, /src\/new-feature\.ts/);
  });

  test('a file in the report with no executable lines (types only) is measured and passes', () => {
    const dir = gitRepo({ files: { 'src/a.ts': lines(2) } });
    write(dir, 'src/types.ts', 'export type Id = string;\nexport interface Item { id: Id }\n');
    write(dir, 'coverage/lcov.info', 'SF:src/types.ts\nend_of_record\n');
    const r = run(dir, '--report', 'coverage/lcov.info');
    assert.equal(r.status, 0, r.stdout);
  });

  test('tool config, stories and the .claude/ tooling never count', () => {
    const dir = gitRepo({ files: { 'src/a.ts': lines(2) } });
    for (const f of ['.claude/hooks/bash-guard.mjs', '.claude/scripts/diff-coverage.mjs', 'next.config.mjs',
      'vitest.config.ts', 'eslint.config.js', 'src/Button.stories.tsx', '.storybook/main.ts']) write(dir, f, lines(5));
    write(dir, 'coverage/lcov.info', lcov('src/a.ts', { 1: 1 }));
    const r = run(dir, '--report', 'coverage/lcov.info');
    assert.equal(r.status, 0, r.stdout);
  });

  test('--exclude leaves out files that are deliberately not measured', () => {
    const dir = gitRepo({ files: { 'src/a.ts': lines(2) } });
    write(dir, 'src/generated/api.ts', lines(50));
    write(dir, 'coverage/lcov.info', lcov('src/a.ts', { 1: 1 }));
    assert.equal(run(dir, '--report', 'coverage/lcov.info').status, 1);
    const r = run(dir, '--report', 'coverage/lcov.info', '--exclude', '^src/generated/');
    assert.equal(r.status, 0, r.stdout);
  });

  test('JaCoCo XML is matched by package path', () => {
    const dir = gitRepo({ branch: 'main', files: { 'src/main/java/com/acme/Cart.java': lines(10) } });
    execFileSync('git', ['checkout', '-q', '-b', 'feat/x'], { cwd: dir });
    write(dir, 'src/main/java/com/acme/Cart.java', lines(10).replace('x4\nx5\n', 'y4\ny5\n'));
    write(dir, 'target/site/jacoco/jacoco.xml',
      '<?xml version="1.0"?><report name="x"><package name="com/acme"><sourcefile name="Cart.java">' +
      '<line nr="4" mi="0" ci="3" mb="0" cb="0"/><line nr="5" mi="2" ci="0" mb="0" cb="0"/>' +
      '</sourcefile></package></report>');
    const r = run(dir, '--report', 'target/site/jacoco/jacoco.xml', '--min', '80');
    assert.equal(r.status, 1);
    assert.match(r.stdout, /1\/2 .* 50\.0%/);
    assert.match(r.stdout, /Cart\.java: 5$/m);
  });

  test('no changed executable lines passes', () => {
    const dir = repo();
    execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@e', 'commit', '-qam', 'x'], { cwd: dir });
    execFileSync('git', ['checkout', '-q', 'main'], { cwd: dir });
    write(dir, 'coverage/lcov.info', lcov('src/a.ts', { 1: 0 }));
    const r = run(dir, '--report', 'coverage/lcov.info');
    assert.equal(r.status, 0);
    assert.match(r.stdout, /no changed executable lines/);
  });

  test('monorepo: lcov paths are relative to the package, not to the report folder', () => {
    const dir = gitRepo({ branch: 'main', files: { 'apps/web/src/a.ts': lines(3), 'apps/api/src/a.ts': lines(3) } });
    execFileSync('git', ['checkout', '-q', '-b', 'feat/x'], { cwd: dir });
    write(dir, 'apps/web/src/a.ts', lines(3).replace('x2', 'y2'));
    write(dir, 'apps/web/coverage/lcov.info', lcov('src/a.ts', { 1: 1, 2: 1, 3: 1 }));
    for (const [cwd, report] of [[dir, 'apps/web/coverage/lcov.info'], [path.join(dir, 'apps/web'), 'coverage/lcov.info']]) {
      const r = run(cwd, '--report', report);
      assert.equal(r.status, 0, `from ${cwd}: ${r.stdout}`);
      assert.match(r.stdout, /1\/1 changed lines covered = 100\.0%/);
    }
  });

  test('monorepo: the same relative path in another package is not confused with it', () => {
    const dir = gitRepo({ branch: 'main', files: { 'apps/web/src/a.ts': lines(3), 'apps/api/src/a.ts': lines(3) } });
    execFileSync('git', ['checkout', '-q', '-b', 'feat/x'], { cwd: dir });
    write(dir, 'apps/api/src/a.ts', lines(3).replace('x2', 'y2')); // change in api
    write(dir, 'apps/web/coverage/lcov.info', lcov('src/a.ts', { 1: 1, 2: 1, 3: 1 })); // report of web
    write(dir, 'apps/api/coverage/lcov.info', lcov('src/a.ts', { 1: 1, 2: 0, 3: 1 })); // report of api
    const r = run(dir, '--report', 'apps/web/coverage/lcov.info', '--report', 'apps/api/coverage/lcov.info');
    assert.equal(r.status, 1, r.stdout);
    assert.match(r.stdout, /apps\/api\/src\/a\.ts: 2$/m);
  });

  test('several reports after one --report (what a shell glob expands to)', () => {
    const dir = gitRepo({ branch: 'main', files: { 'apps/web/src/a.ts': lines(3), 'apps/api/src/a.ts': lines(3) } });
    execFileSync('git', ['checkout', '-q', '-b', 'feat/x'], { cwd: dir });
    write(dir, 'apps/web/src/a.ts', lines(3).replace('x2', 'y2'));
    write(dir, 'apps/api/src/a.ts', lines(3).replace('x3', 'y3'));
    write(dir, 'apps/web/coverage/lcov.info', lcov('src/a.ts', { 1: 1, 2: 1, 3: 1 }));
    write(dir, 'apps/api/coverage/lcov.info', lcov('src/a.ts', { 1: 1, 2: 1, 3: 1 }));
    const r = run(dir, '--report', 'apps/web/coverage/lcov.info', 'apps/api/coverage/lcov.info', '--min', '80');
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.match(r.stdout, /2\/2 changed lines covered = 100\.0%/);
    // through a real shell glob
    const g = spawnSync('bash', ['-c', `node ${SCRIPT} --report apps/*/coverage/lcov.info --min 80`], { cwd: dir, encoding: 'utf8' });
    assert.equal(g.status, 0, g.stdout + g.stderr);
  });

  test('a glob that matches nothing is skipped; nothing at all is an error', () => {
    const dir = gitRepo({ branch: 'main', files: { 'apps/web/src/a.ts': lines(3) } });
    execFileSync('git', ['checkout', '-q', '-b', 'feat/x'], { cwd: dir });
    write(dir, 'apps/web/src/a.ts', lines(3).replace('x2', 'y2'));
    write(dir, 'apps/web/coverage/lcov.info', lcov('src/a.ts', { 1: 1, 2: 1, 3: 1 }));
    // no packages/ folder: bash passes the pattern through unexpanded
    const g = spawnSync('bash', ['-c', `node ${SCRIPT} --report apps/*/coverage/lcov.info packages/*/coverage/lcov.info --min 80`], { cwd: dir, encoding: 'utf8' });
    assert.equal(g.status, 0, g.stdout + g.stderr);
    assert.match(g.stdout, /no file matches packages\/\*\/coverage\/lcov\.info — skipped/);
    const none = spawnSync('bash', ['-c', `node ${SCRIPT} --report libs/*/coverage/lcov.info`], { cwd: dir, encoding: 'utf8' });
    assert.equal(none.status, 2);
    assert.match(none.stderr, /no coverage report found/);
  });

  test('a stray path that does not follow --report is still an error', () => {
    const dir = repo();
    write(dir, 'coverage/lcov.info', lcov('src/a.ts', { 3: 1 }));
    assert.equal(run(dir, '--min', '80', 'coverage/lcov.info').status, 2);
  });

  test('the hint for unmeasured files points to .claude/coverage-exclude, not --exclude', () => {
    const dir = repo();
    write(dir, 'src/b.ts', lines(3));
    write(dir, 'coverage/lcov.info', lcov('src/a.ts', { 3: 1, 4: 1, 5: 1, 6: 1 }));
    const r = run(dir, '--report', 'coverage/lcov.info');
    assert.equal(r.status, 1, r.stdout + r.stderr);
    assert.match(r.stdout, /not in the coverage report/);
    assert.match(r.stdout, /ask the user to add a glob to \.claude\/coverage-exclude/);
    assert.doesNotMatch(r.stdout, /--exclude/);
  });

  test('.claude/coverage-exclude leaves files out and says which', () => {
    const dir = gitRepo({ branch: 'main', files: { 'apps/api/src/a.ts': lines(3) } });
    execFileSync('git', ['checkout', '-q', '-b', 'feat/x'], { cwd: dir });
    write(dir, 'apps/api/src/a.ts', lines(3).replace('x2', 'y2'));
    write(dir, 'apps/api/prisma/seed.ts', lines(20));          // needs a DB: no unit test loads it
    write(dir, 'apps/api/src/generated/client.ts', lines(50));
    write(dir, 'apps/api/coverage/lcov.info', lcov('src/a.ts', { 1: 1, 2: 1, 3: 1 }));
    assert.equal(run(dir, '--report', 'apps/api/coverage/lcov.info').status, 1, 'without the list: not measured → FAIL');
    write(dir, '.claude/coverage-exclude', '# files unit tests cannot reach\n**/prisma/seed.ts\n**/generated/**\n');
    const r = run(dir, '--report', 'apps/api/coverage/lcov.info');
    assert.equal(r.status, 0, r.stdout);
    assert.match(r.stdout, /Excluded by \.claude\/coverage-exclude:/);
    assert.match(r.stdout, /apps\/api\/prisma\/seed\.ts  \(\*\*\/prisma\/seed\.ts\)/);
    assert.match(r.stdout, /apps\/api\/src\/generated\/client\.ts/);
  });

  test('a missing report is a usage error, not a pass', () => {
    const dir = repo();
    const r = run(dir, '--report', 'coverage/lcov.info');
    assert.equal(r.status, 2);
    assert.match(r.stderr, /not found/);
  });
});
