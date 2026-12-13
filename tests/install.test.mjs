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
  const out = ['CLAUDE.md', 'AGENTS.md', '.claude/settings.json', '.claude/verify-commands.example'];
  for (const dir of ['rules', 'skills', 'agents', 'hooks', 'scripts']) {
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
    for (const l of ['CLAUDE.local.md', '.claude/settings.local.json', 'CLAUDE.md.bak']) {
      assert.ok(lines.includes(l), `missing ${l}`);
    }
  });

  test('--dry-run writes nothing', () => {
    const target = gitRepo();
    const r = install(['--dry-run', target]);
    assert.equal(r.status, 0, r.stderr);
    assert.ok(!existsSync(path.join(target, 'CLAUDE.md')));
    assert.ok(!existsSync(path.join(target, 'AGENTS.md')));
    assert.ok(!existsSync(path.join(target, '.claude')));
    assert.ok(!existsSync(path.join(target, '.gitignore')));
  });

  test('without a terminal and without -y it refuses to install', () => {
    const target = gitRepo();
    const r = install([target]);
    assert.notEqual(r.status, 0);
    assert.ok(!existsSync(path.join(target, 'CLAUDE.md')));
  });

  test('--sandbox turns the Bash sandbox on with the guard layer read-only, keeping other settings', () => {
    const target = gitRepo();
    mkdirSync(path.join(target, '.claude'), { recursive: true });
    writeFileSync(path.join(target, '.claude/settings.local.json'),
      JSON.stringify({ permissions: { allow: ['Bash(make:*)'] }, sandbox: { filesystem: { denyWrite: ['secrets'] } } }));
    const r = install(['-y', '--sandbox', target]);
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /sandbox +\.claude\/settings\.local\.json: updated/);
    const s = JSON.parse(read(target, '.claude/settings.local.json'));
    assert.equal(s.sandbox.enabled, true);
    assert.deepEqual(s.permissions.allow, ['Bash(make:*)']);
    for (const p of ['secrets', '.claude/hooks', '.claude/scripts', '.claude/settings.json', '.claude/settings.local.json',
      '.claude/verify-commands', '.claude/coverage-exclude', '.git/ho-ag-verify-gate.pass']) {
      assert.ok(s.sandbox.filesystem.denyWrite.includes(p), `denyWrite misses ${p}`);
    }
    assert.ok(s.sandbox.filesystem.denyWrite.some((p) => p.endsWith('ho-ag-verify-gate')), 'gate state folder');
    const again = install(['-y', '--sandbox', target]);
    assert.match(again.stdout, /settings\.local\.json: unchanged/);
    assert.equal(JSON.parse(read(target, '.claude/settings.local.json')).sandbox.filesystem.denyWrite.length,
      s.sandbox.filesystem.denyWrite.length);
  });

  test('--sandbox is opt-in, and a settings.local.json that is not JSON stops the install before copying', () => {
    const plain = gitRepo();
    assert.equal(install(['-y', plain]).status, 0);
    assert.ok(!existsSync(path.join(plain, '.claude/settings.local.json')));
    const broken = gitRepo();
    mkdirSync(path.join(broken, '.claude'), { recursive: true });
    writeFileSync(path.join(broken, '.claude/settings.local.json'), '{ not json');
    const r = install(['-y', '--sandbox', broken]);
    assert.notEqual(r.status, 0);
    assert.match(r.stderr, /not valid JSON/);
    assert.equal(read(broken, '.claude/settings.local.json'), '{ not json');
    assert.ok(!existsSync(path.join(broken, 'CLAUDE.md')));
  });

  test('--sandbox --dry-run writes nothing', () => {
    const target = gitRepo();
    const r = install(['--dry-run', '--sandbox', target]);
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /sandbox +\.claude\/settings\.local\.json: added/);
    assert.ok(!existsSync(path.join(target, '.claude')));
  });

  test('bad arguments fail', () => {
    assert.notEqual(install([]).status, 0);
    assert.notEqual(install(['--nope', tmp()]).status, 0);
    assert.notEqual(install(['-y', path.join(tmp(), 'does-not-exist')]).status, 0);
  });

  test('AGENTS.md: ho-ag text sits between markers', () => {
    const target = gitRepo();
    install(['-y', target]);
    const text = read(target, 'AGENTS.md');
    assert.match(text, /^<!-- ho-ag:begin/);
    assert.match(text, /<!-- ho-ag:end -->\n$/);
    assert.ok(text.includes(read(SRC, 'AGENTS.md').trimEnd()));
  });

  test('AGENTS.md: blocks added by other tools survive an update', () => {
    const target = gitRepo();
    install(['-y', target]);
    const nextBlock = '<!-- BEGIN:nextjs-agent-rules -->\nUse the Next.js MCP tools.\n<!-- END:nextjs-agent-rules -->\n';
    writeFileSync(path.join(target, 'AGENTS.md'), read(target, 'AGENTS.md') + '\n' + nextBlock);
    // simulate a newer ho-ag block by editing the installed one
    writeFileSync(path.join(target, 'AGENTS.md'), read(target, 'AGENTS.md').replace('# AGENTS.md', '# AGENTS.md (old)'));
    const r = install(['-y', target]);
    assert.equal(r.status, 0, r.stderr);
    const text = read(target, 'AGENTS.md');
    assert.ok(text.includes(nextBlock), 'next.js block lost');
    assert.ok(!text.includes('(old)'), 'ho-ag block not updated');
    assert.equal((text.match(/ho-ag:begin/g) || []).length, 1);
    assert.ok(!existsSync(path.join(target, 'AGENTS.md.bak')), 'no backup needed when markers exist');
  });

  test('AGENTS.md: an unmarked 0.1.x copy is migrated in place, other content kept', () => {
    const target = gitRepo();
    const legacy = read(ROOT, 'legacy', 'AGENTS-0.1.md');
    const nextBlock = '<!-- BEGIN:nextjs-agent-rules -->\nx\n<!-- END:nextjs-agent-rules -->\n';
    writeFileSync(path.join(target, 'AGENTS.md'), legacy + '\n' + nextBlock);
    const r = install(['-y', target]);
    assert.equal(r.status, 0, r.stderr);
    const text = read(target, 'AGENTS.md');
    assert.match(text, /^<!-- ho-ag:begin/);
    assert.ok(text.includes(nextBlock));
    assert.ok(!text.includes(legacy.trimEnd()), 'old ho-ag text left behind');
    assert.equal(text.split(read(SRC, 'AGENTS.md').trimEnd()).length - 1, 1, 'new ho-ag text missing or duplicated');
    assert.equal(read(target, 'AGENTS.md.bak'), legacy + '\n' + nextBlock);
  });

  test('AGENTS.md: a Next.js block inserted inside an unmarked 0.1.x copy is kept, ho-ag text not duplicated', () => {
    const target = gitRepo();
    const legacy = read(ROOT, 'legacy', 'AGENTS-0.1.md');
    const lines = legacy.split('\n');
    const nextBlock = '<!-- BEGIN:nextjs-agent-rules -->\nUse next-devtools MCP.\n<!-- END:nextjs-agent-rules -->';
    writeFileSync(path.join(target, 'AGENTS.md'), [...lines.slice(0, 5), nextBlock, ...lines.slice(5)].join('\n'));
    const r = install(['-y', target]);
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /old ho-ag text/);
    const text = read(target, 'AGENTS.md');
    assert.match(text, /^<!-- ho-ag:begin/);
    assert.ok(text.includes(nextBlock), 'next.js block lost');
    assert.equal((text.match(/^Rules for Antigravity and any other agent/gm) || []).length, 0, 'old ho-ag text left behind');
    assert.equal((text.match(/ho-ag:begin/g) || []).length, 1, 'ho-ag block duplicated');
    assert.ok(existsSync(path.join(target, 'AGENTS.md.bak')));
  });

  test('AGENTS.md: a foreign file gets the block on top and keeps its content', () => {
    const target = gitRepo();
    writeFileSync(path.join(target, 'AGENTS.md'), '# Team rules\nBe nice.\n');
    install(['-y', target]);
    const text = read(target, 'AGENTS.md');
    assert.match(text, /^<!-- ho-ag:begin/);
    assert.ok(text.endsWith('# Team rules\nBe nice.\n'));
    assert.equal(read(target, 'AGENTS.md.bak'), '# Team rules\nBe nice.\n');
  });

  test('.prettierignore gets the agent files when the project uses Prettier', () => {
    const target = gitRepo();
    writeFileSync(path.join(target, 'package.json'), '{"devDependencies":{"prettier":"^3.0.0"}}');
    writeFileSync(path.join(target, '.prettierignore'), 'dist');
    install(['-y', target]);
    const lines = read(target, '.prettierignore').split('\n');
    assert.equal(lines[0], 'dist');
    for (const l of ['CLAUDE.md', 'AGENTS.md', '.claude/']) assert.ok(lines.includes(l), l);
    install(['-y', target]);
    assert.equal((read(target, '.prettierignore').match(/^CLAUDE\.md$/gm) || []).length, 1, 'added twice');
  });

  test('no .prettierignore is created when the project does not use Prettier', () => {
    const target = gitRepo();
    writeFileSync(path.join(target, 'package.json'), '{"devDependencies":{"eslint":"^9.0.0"}}');
    install(['-y', target]);
    assert.ok(!existsSync(path.join(target, '.prettierignore')));
  });

  test('an obsolete file from an older ho-ag is removed when unchanged', () => {
    const target = gitRepo();
    const { files } = JSON.parse(read(ROOT, 'legacy', 'obsolete.json'));
    const rel = '.claude/skills/delegate-agy/SKILL.md';
    assert.ok(files[rel], 'test expects delegate-agy in obsolete.json');
    const old = spawnSync('git', ['-C', ROOT, 'show', '1efc380:src/skills/delegate-agy/SKILL.md'], { encoding: 'utf8' });
    assert.equal(old.status, 0, 'needs the ho-ag git history');
    mkdirSync(path.join(target, '.claude/skills/delegate-agy'), { recursive: true });
    writeFileSync(path.join(target, rel), old.stdout);
    const r = install(['-y', target]);
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /removed \.claude\/skills\/delegate-agy\/SKILL\.md/);
    assert.ok(!existsSync(path.join(target, '.claude/skills/delegate-agy')), 'empty folder left');
    assert.ok(existsSync(path.join(target, '.claude/skills/verify/SKILL.md')));
  });

  test('a renamed skill is replaced; a leftover .bak keeps its folder and is reported', () => {
    const target = gitRepo();
    const old = spawnSync('git', ['-C', ROOT, 'show', '9a81539:src/skills/code-review/SKILL.md'], { encoding: 'utf8' });
    assert.equal(old.status, 0, 'needs the ho-ag git history');
    mkdirSync(path.join(target, '.claude/skills/code-review'), { recursive: true });
    writeFileSync(path.join(target, '.claude/skills/code-review/SKILL.md'), old.stdout);
    writeFileSync(path.join(target, '.claude/skills/code-review/SKILL.md.bak'), 'my edits\n');
    const r = install(['-y', target]);
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /removed \.claude\/skills\/code-review\/SKILL\.md .*replaced by \.claude\/skills\/ho-review/);
    assert.match(r.stdout, /kept \.claude\/skills\/code-review\/ \(still holds: SKILL\.md\.bak/);
    assert.ok(existsSync(path.join(target, '.claude/skills/ho-review/SKILL.md')));
    assert.ok(!existsSync(path.join(target, '.claude/skills/code-review/SKILL.md')));
    assert.equal(read(target, '.claude/skills/code-review/SKILL.md.bak'), 'my edits\n');
  });

  test('an obsolete file the user changed is kept', () => {
    const target = gitRepo();
    const rel = '.claude/skills/delegate-agy/SKILL.md';
    mkdirSync(path.join(target, '.claude/skills/delegate-agy'), { recursive: true });
    writeFileSync(path.join(target, rel), 'my own version\n');
    const r = install(['-y', target]);
    assert.match(r.stdout, /kept \.claude\/skills\/delegate-agy\/SKILL\.md/);
    assert.equal(read(target, rel), 'my own version\n');
  });

  test('--dry-run reports obsolete files but keeps them', () => {
    const target = gitRepo();
    const rel = '.claude/skills/delegate-agy/SKILL.md';
    const old = spawnSync('git', ['-C', ROOT, 'show', '1efc380:src/skills/delegate-agy/SKILL.md'], { encoding: 'utf8' });
    mkdirSync(path.join(target, '.claude/skills/delegate-agy'), { recursive: true });
    writeFileSync(path.join(target, rel), old.stdout);
    const r = install(['--dry-run', target]);
    assert.match(r.stdout, /removed \.claude\/skills\/delegate-agy/);
    assert.ok(existsSync(path.join(target, rel)));
  });

  test('the verify-gate is installed but stays off until the user adds verify-commands', () => {
    const target = gitRepo();
    const r = install(['-y', target]);
    assert.ok(existsSync(path.join(target, '.claude/hooks/verify-gate.mjs')));
    assert.ok(existsSync(path.join(target, '.claude/scripts/diff-coverage.mjs')));
    assert.ok(!existsSync(path.join(target, '.claude/verify-commands')), 'installer must not turn the gate on');
    assert.match(r.stdout, /cp \.claude\/verify-commands\.example \.claude\/verify-commands/);
  });

  test('a manifest lists every file ho-ag manages, for /ho-review', () => {
    const target = gitRepo();
    install(['-y', target]);
    const lines = read(target, '.claude/ho-ag-manifest').split('\n').filter((l) => l && !l.startsWith('#'));
    for (const rel of expectedFiles()) assert.ok(lines.includes(rel), `manifest misses ${rel}`);
    for (const rel of ['AGENTS.md', '.claude/ho-ag-version']) assert.ok(lines.includes(rel), rel);
    assert.ok(!lines.includes('.claude/verify-commands'), 'verify-commands belongs to the user');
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
