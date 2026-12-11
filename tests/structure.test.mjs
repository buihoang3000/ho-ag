// Checks that the sources fit together: settings parse, hooks exist, skills and agents
// have valid frontmatter, and CLAUDE.md only names skills and agents that exist.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import path from 'node:path';
import { SRC } from './helpers.mjs';

const read = (...p) => readFileSync(path.join(...p), 'utf8');
const frontmatter = (text) => {
  const m = text.match(/^---\n([\s\S]*?)\n---\n/);
  if (!m) return null;
  return Object.fromEntries(
    m[1].split('\n').filter((l) => /^\w[\w-]*:/.test(l)).map((l) => {
      const i = l.indexOf(':');
      return [l.slice(0, i).trim(), l.slice(i + 1).trim()];
    }),
  );
};
const skills = readdirSync(path.join(SRC, 'skills')).filter((d) => existsSync(path.join(SRC, 'skills', d, 'SKILL.md')));
const agents = readdirSync(path.join(SRC, 'agents')).filter((f) => f.endsWith('.md'));

describe('settings.json', () => {
  const settings = JSON.parse(read(SRC, 'settings.json'));

  test('has deny, ask and allow lists', () => {
    for (const k of ['deny', 'ask', 'allow']) assert.ok(Array.isArray(settings.permissions[k]), k);
  });
  test('no rule appears in two lists', () => {
    const seen = new Map();
    for (const k of ['deny', 'ask', 'allow']) {
      for (const rule of settings.permissions[k]) {
        assert.ok(!seen.has(rule), `"${rule}" is in both ${seen.get(rule)} and ${k}`);
        seen.set(rule, k);
      }
    }
  });
  test('attribution is switched off', () => {
    assert.deepEqual(settings.attribution, { commit: '', pr: '' });
  });
  test('verify-gate runs on Stop and UserPromptSubmit and fails open without node', () => {
    for (const ev of ['Stop', 'UserPromptSubmit']) {
      const c = settings.hooks[ev][0].hooks[0].command;
      assert.match(c, /verify-gate\.mjs/, ev);
      assert.match(c, /\|\| exit 0/, ev);
    }
    assert.ok(existsSync(path.join(SRC, 'hooks', 'verify-gate.mjs')));
  });
  test('the gate config and check scripts cannot be edited by the agent', () => {
    for (const r of ['Edit(.claude/verify-commands)', 'Edit(.claude/scripts/**)']) {
      assert.ok(settings.permissions.deny.includes(r), r);
    }
  });
  test('verify-commands.example only points to scripts that exist', () => {
    for (const [, name] of read(SRC, 'verify-commands.example').matchAll(/\.claude\/scripts\/([\w.-]+)/g)) {
      assert.ok(existsSync(path.join(SRC, 'scripts', name)), name);
    }
  });
  test('every hook command points to a hook file that exists', () => {
    const commands = settings.hooks.PreToolUse.flatMap((h) => h.hooks.map((x) => x.command));
    assert.ok(commands.length >= 2);
    for (const c of commands) {
      const m = c.match(/\.claude\/hooks\/([\w.-]+\.mjs)/);
      assert.ok(m, `no hook path in: ${c}`);
      assert.ok(existsSync(path.join(SRC, 'hooks', m[1])), `missing src/hooks/${m[1]}`);
      assert.match(c, /exit 2/, 'hook command must block when node is missing');
    }
  });
});

describe('skills', () => {
  for (const dir of skills) {
    test(`${dir}: frontmatter name matches the folder and has a description`, () => {
      const fm = frontmatter(read(SRC, 'skills', dir, 'SKILL.md'));
      assert.ok(fm, 'missing frontmatter');
      assert.equal(fm.name, dir);
      assert.ok(fm.description && fm.description.length > 40, 'description too short');
    });
  }
  test('/commit, /pr and /experiment can only be started by the user', () => {
    for (const s of ['commit', 'pr', 'experiment']) {
      assert.equal(frontmatter(read(SRC, 'skills', s, 'SKILL.md'))['disable-model-invocation'], 'true', s);
    }
  });
  test('/ho-review is told to report in Vietnamese (it runs in its own context)', () => {
    assert.match(read(SRC, 'skills', 'ho-review', 'SKILL.md'), /write the report in Vietnamese/i);
  });
  test('/ho-review gives fix options, and CLAUDE.md asks the user about them', () => {
    const review = read(SRC, 'skills', 'ho-review', 'SKILL.md');
    assert.match(review, /`fix:`/);
    assert.match(review, /`alt:`/);
    assert.match(review, /not fixable here/);
    const claudeMd = read(SRC, 'CLAUDE.md');
    assert.match(claudeMd, /### Review → fix loop/);
    for (const option of ['(Recommended)', 'Accept the risk', 'Later', 'Stop here']) {
      assert.ok(claudeMd.includes(option), option);
    }
  });
  test('Risks and Notes are separate sections in every report template', () => {
    for (const [name, text] of [
      ['CLAUDE.md', read(SRC, 'CLAUDE.md')],
      ['ho-review', read(SRC, 'skills', 'ho-review', 'SKILL.md')],
      ['pr', read(SRC, 'skills', 'pr', 'SKILL.md')],
    ]) {
      assert.match(text, /^## Risks$/m, `${name}: ## Risks`);
      assert.match(text, /^## Notes$/m, `${name}: ## Notes`);
      assert.doesNotMatch(text, /Notes \/ [Rr]isks/, `${name}: still has a combined Notes / Risks`);
    }
  });
  test('/pr follows the review → fix loop: accepted majors go on, blockers stop, no decision asks', () => {
    const pr = read(SRC, 'skills', 'pr', 'SKILL.md');
    assert.doesNotMatch(pr, /open blockers or majors stop/i, '/pr must not ignore accepted majors');
    assert.match(pr, /a blocker cannot be accepted/i);
    assert.match(pr, /accepted major/);
    assert.match(pr, /Never treat silence as acceptance/);
    assert.match(read(SRC, 'CLAUDE.md'), /A blocker gets no "accept" option/);
  });
  test('/ho-review gets task and evidence as input, since it cannot see the conversation', () => {
    const review = read(SRC, 'skills', 'ho-review', 'SKILL.md');
    assert.match(review, /\$ARGUMENTS/);
    assert.match(frontmatter(review)['argument-hint'] ?? '', /task:.*spec:.*evidence:/);
    assert.doesNotMatch(review, /from the conversation\. Judge/, 'must not rely on the conversation');
    assert.match(review, /not shown/);
    assert.match(read(SRC, 'CLAUDE.md'), /\/ho-review task: .*\| spec: .*\| evidence:/s);
  });
  test('/ho-review reads new files that are not added yet', () => {
    assert.match(read(SRC, 'skills', 'ho-review', 'SKILL.md'), /git ls-files --others --exclude-standard/);
  });
  test('/pr: accepted coverage shortfall goes on, failing checks stop', () => {
    const pr = read(SRC, 'skills', 'pr', 'SKILL.md');
    assert.doesNotMatch(pr, /A failing layer stops the skill\./);
    assert.match(pr, /lint, typecheck, tests or build \*\*failing\*\* → stop/);
    assert.match(pr, /diff coverage below the minimum/);
  });
  test('CLAUDE.md warns when an accepted risk is enforced by the verify-gate', () => {
    assert.match(read(SRC, 'CLAUDE.md'), /gate will keep\s+blocking/);
  });
  test('something sets the spec status that /brainstorm defines', () => {
    assert.match(read(SRC, 'skills', 'brainstorm', 'SKILL.md'), /`implemented`/);
    assert.match(read(SRC, 'CLAUDE.md'), /`Status: implemented`/);
  });
  test('/ho-review reports ho-ag issues apart, reproduced, and outside the verdict', () => {
    const review = read(SRC, 'skills', 'ho-review', 'SKILL.md');
    assert.match(review, /\.claude\/ho-ag-manifest/);
    assert.match(review, /^## ho-ag \(upstream\)$/m);
    assert.match(review, /Reproduce before you report/);
    assert.match(review, /never count for the verdict/);
    assert.match(review, /tests live in the ho-ag repository/);
    assert.match(read(SRC, 'CLAUDE.md'), /ho-ag \(upstream\)` section is about ho-ag itself/);
  });
  test('experiment mode: exp/ branch, standard skipped, never merged, redo or drop', () => {
    const exp = read(SRC, 'skills', 'experiment', 'SKILL.md');
    assert.match(exp, /git switch -c exp\//);
    assert.match(exp, /Làm chuẩn lại/);
    assert.match(exp, /\*\*Bỏ\*\*/);
    assert.match(exp, /do not merge, rebase or cherry-pick/);
    assert.match(exp, /\$ARGUMENTS/);
    assert.match(exp, /never `git add -A`/, 'experiment commits must not sweep the user\'s untracked files');
    const claudeMd = read(SRC, 'CLAUDE.md');
    assert.match(claudeMd, /### Experiment mode/);
    assert.match(claudeMd, /standard and the default/);
    assert.match(read(SRC, 'skills', 'pr', 'SKILL.md'), /An `exp\/` branch is an experiment: stop/);
    assert.match(read(SRC, 'skills', 'commit', 'SKILL.md'), /chore\(exp\):/);
  });
  test('/ho-review runs on Opus in a fresh context', () => {
    const fm = frontmatter(read(SRC, 'skills', 'ho-review', 'SKILL.md'));
    assert.equal(fm.model, 'opus');
    assert.equal(fm.context, 'fork');
  });
});

describe('agents', () => {
  for (const f of agents) {
    test(`${f}: name, description, tools and a Sonnet/Opus model`, () => {
      const fm = frontmatter(read(SRC, 'agents', f));
      assert.ok(fm, 'missing frontmatter');
      assert.equal(fm.name, f.replace(/\.md$/, ''));
      assert.ok(fm.description && fm.tools);
      assert.match(fm.model, /^(sonnet|opus)$/);
    });
  }
  test('codebase-explorer is read-only', () => {
    const fm = frontmatter(read(SRC, 'agents', 'codebase-explorer.md'));
    assert.doesNotMatch(fm.tools, /\b(Write|Edit|Bash)\b/);
  });
});

describe('rules', () => {
  for (const f of readdirSync(path.join(SRC, 'rules')).filter((x) => x.endsWith('.md') && x !== 'profile.md')) {
    test(`${f}: has a paths list so it only loads for matching files`, () => {
      const text = read(SRC, 'rules', f);
      assert.match(text, /^---\npaths:\n(\s+- "[^"]+"\n)+---\n/, 'missing or malformed paths frontmatter');
    });
  }
  test('no project skill shadows a Claude Code built-in command', () => {
    for (const name of ['code-review', 'review', 'init', 'help', 'doctor', 'config', 'memory', 'plugin', 'mcp', 'hooks', 'permissions']) {
      assert.ok(!skills.includes(name), `src/skills/${name} has the same name as a built-in command`);
    }
  });
  test('responsive rule covers the widths the skills refer to', () => {
    const text = read(SRC, 'rules', 'responsive.md');
    for (const w of ['320', '375', '768', '1024', '1440']) assert.ok(text.includes(w), w);
  });
});

describe('CLAUDE.md', () => {
  const claude = read(SRC, 'CLAUDE.md');
  test('every /skill it names exists', () => {
    const BUILT_IN = ['code-review']; // Claude Code's own commands, named only to tell them apart
    for (const [, name] of claude.matchAll(/`\/([a-z][\w-]*)`/g)) {
      if (BUILT_IN.includes(name)) continue;
      assert.ok(skills.includes(name), `CLAUDE.md names /${name}, but src/skills/${name} does not exist`);
    }
  });
  test('every agent it names exists', () => {
    for (const name of ['codebase-explorer', 'web-researcher', 'test-writer']) {
      if (claude.includes(name)) assert.ok(agents.includes(`${name}.md`), name);
    }
  });
  test('every .claude/rules file it names exists', () => {
    for (const [, name] of claude.matchAll(/\.claude\/rules\/([\w-]+\.md)/g)) {
      assert.ok(existsSync(path.join(SRC, 'rules', name)), `CLAUDE.md names rules/${name}, which does not exist`);
    }
  });
  test('the profile rule it points to exists', () => {
    assert.ok(existsSync(path.join(SRC, 'rules', 'profile.md')));
  });
});
