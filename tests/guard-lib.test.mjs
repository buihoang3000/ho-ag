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
  ['apps/web/.claude/hooks/x.mjs', true, false],
  ['`.claude/settings.json`:', true, false],        // punctuation around the path
  ['.claude/verify-commands.example', false, false],
  ['.claude/skills/verify/SKILL.md', false, false],
  ['.claude/settingsXjson', false, false],          // dots are literal
  ['src/hooks/bash-guard.mjs', false, false],       // ho-ag sources stay editable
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
