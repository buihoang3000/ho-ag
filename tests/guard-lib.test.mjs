// The single definition of the guard layer that both hooks use.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { isGuardFile, isGuardDir, isGuardTarget, GUARD_SCOPE } from '../src/hooks/guard-lib.mjs';

// [path, isGuardFile, isGuardDir]
const cases = [
  ['.claude', false, true],
  ['.claude/', false, true],
  ['.claude/hooks', false, true],
  ['./.claude/scripts', false, true],
  ['.claude/hooks/bash-guard.mjs', true, false],
  ['.claude/scripts/diff-coverage.mjs', true, false],
  ['.claude/settings.json', true, false],
  ['.claude/settings.local.json', true, false],
  ['.claude/verify-commands', true, false],
  ['.claude/coverage-exclude', true, false],
  ['apps/web/.claude/hooks/x.mjs', true, false],
  ['`.claude/settings.json`:', true, false],        // punctuation around the path
  ['.claude/verify-commands.example', false, false],
  ['.claude/skills/verify/SKILL.md', false, false],
  ['.claude/settingsXjson', false, false],          // dots are literal
  ['src/hooks/bash-guard.mjs', false, false],       // ho-ag sources stay editable
  // `..` segments are resolved before matching
  ['.claude/skills/../hooks/bash-guard.mjs', true, false],
  ['.claude/x/../settings.json', true, false],
  ['.claude/skills/../verify-commands', true, false],
  ['.claude/skills/../scripts/diff-coverage.mjs', true, false],
  ['.claude/skills/../hooks', false, true],
  ['.claude/hooks/x/..', false, true],
  ['.claude/hooks/..', false, true],                // = .claude itself
  ['/p/.claude/a/b/../../hooks/x.mjs', true, false],
  ['.claude/hooks/../skills/verify/SKILL.md', false, false], // leaves the guard layer: fine
  // the verify-gate's own state
  ['.git/ho-ag-anything', true, false],
  ['.git/ho-ag-verify-gate.pass', true, false],
  ['/tmp/ho-ag-verify-gate/abc.json', true, false],
  ['.git/config', false, false],
];

describe('guard layer definition', () => {
  test('block messages name the whole scope', () => {
    for (const part of ['.claude/hooks/', '.claude/scripts/', '.claude/settings.json', '.claude/settings.local.json', '.claude/verify-commands']) {
      assert.ok(GUARD_SCOPE.includes(part), part);
    }
  });
  for (const [p, file, dir] of cases) {
    test(`${p}: file=${file} dir=${dir}`, () => {
      assert.equal(isGuardFile(p), file);
      assert.equal(isGuardDir(p), dir);
      assert.equal(isGuardTarget(p), file || dir);
    });
  }
});
