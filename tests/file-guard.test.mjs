import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { runHook, file } from './helpers.mjs';

const cases = [
  // secrets: any tool
  ['block', 'Read', { file_path: '/p/.env' }],
  ['block', 'Read', { file_path: '/p/apps/web/.env.local' }],
  ['block', 'Read', { file_path: '/p/.env.production' }],
  ['block', 'Edit', { file_path: '/p/.env' }],
  ['block', 'Read', { file_path: '/p/certs/server.key' }],
  ['block', 'Read', { file_path: '/p/keystore.jks' }],
  ['block', 'Read', { file_path: '/Users/me/.ssh/id_ed25519' }],
  ['block', 'Read', { file_path: '/Users/me/.aws/credentials' }],
  ['block', 'Read', { file_path: '/p/.npmrc' }],
  ['block', 'Grep', { pattern: 'KEY', glob: '.env*' }],
  ['block', 'Grep', { pattern: 'KEY', path: '/p/.env' }],
  // dotenv templates stay usable
  ['allow', 'Read', { file_path: '/p/.env.example' }],
  ['allow', 'Edit', { file_path: '/p/.env.sample' }],
  ['allow', 'Write', { file_path: '/p/.env.template' }],
  ['allow', 'Read', { file_path: '/p/.env.dist' }],
  // guard layer: read yes, write no
  ['block', 'Edit', { file_path: '/p/.claude/hooks/bash-guard.mjs' }],
  ['block', 'Write', { file_path: '/p/.claude/hooks/new.mjs' }],
  ['block', 'Write', { file_path: '/p/.claude/settings.json' }],
  ['block', 'Edit', { file_path: '/p/.claude/settings.local.json' }],
  ['allow', 'Read', { file_path: '/p/.claude/hooks/bash-guard.mjs' }],
  ['allow', 'Read', { file_path: '/p/.claude/settings.json' }],
  ['allow', 'Edit', { file_path: '/p/.claude/skills/verify/SKILL.md' }],
  ['block', 'Write', { file_path: '/p/.claude/verify-commands' }],
  ['block', 'Edit', { file_path: '/p/.claude/coverage-exclude' }],
  ['block', 'Edit', { file_path: '/p/.claude/scripts/diff-coverage.mjs' }],
  ['allow', 'Read', { file_path: '/p/.claude/verify-commands' }],
  ['block', 'Write', { file_path: '/p/.git/ho-ag-anything' }],
  ['block', 'Write', { file_path: '/tmp/ho-ag-verify-gate/s.json' }],
  ['block', 'Write', { file_path: '/p/.claude/skills/../hooks/bash-guard.mjs' }],
  ['block', 'Write', { file_path: '/p/.claude/x/../settings.json' }],
  ['block', 'Edit', { file_path: '/p/.claude/skills/../verify-commands' }],
  ['block', 'Read', { file_path: '/p/config/../.env' }],
  ['allow', 'Edit', { file_path: '/p/.claude/hooks/../skills/verify/SKILL.md' }],
  ['allow', 'Edit', { file_path: '/p/.claude/verify-commands.example' }],
  // the ho-ag sources are editable (no .claude in the path)
  ['allow', 'Edit', { file_path: '/p/src/hooks/bash-guard.mjs' }],
  ['allow', 'Edit', { file_path: '/p/src/settings.json' }],
  // ordinary files
  ['allow', 'Write', { file_path: '/p/app/page.tsx' }],
  ['allow', 'Grep', { pattern: 'useState', path: 'src' }],
];

describe('file-guard', () => {
  for (const [expected, tool, input] of cases) {
    test(`${expected}: ${tool} ${JSON.stringify(input)}`, () => {
      const { code, stderr } = runHook('file-guard', file(tool, input));
      assert.equal(code, expected === 'block' ? 2 : 0, stderr);
    });
  }
  test('invalid JSON is blocked (fail closed)', () => {
    assert.equal(runHook('file-guard', '{oops').code, 2);
  });
});
