---
name: brainstorm
description: Turns a raw or vague idea for a feature, page, API or app into a written spec through short rounds of questions, then saves it to docs/specs/. Use when the user says "I want to build X", "lên kế hoạch / làm rõ feature X", or has an idea with no clear solution yet. Writes no code. This project skill replaces any personal planning skill for this purpose.
---

# Brainstorm: idea → spec

You produce a spec, not code. Do not create or edit source files in this skill.

## 1. Explore first

Read what already exists before asking anything: related routes/pages, components, API
handlers, DB schema (Prisma schema, JPA entities, SQLAlchemy models), and docs. Ask only what
the code cannot tell you.

## 2. Ask in rounds

Use AskUserQuestion, at most 4 questions per round, each with concrete options and your
recommended one first. Stop when the open points below are settled (usually 2–3 rounds).
Cover, in this order, only what applies:

1. **Goal**: who uses it, what problem it solves, how we know it works.
2. **Scope**: must-have vs later; what is explicitly out of scope.
3. **UI** (if any): pages/routes, main states (loading, empty, error), and the layout at
   phone, tablet and desktop widths (responsive is required; ask how it should adapt, not
   whether).
4. **Data**: new entities/fields, relations, who can read or change them.
5. **API**: endpoints or server actions, request/response shape, auth.
6. **Edge cases**: invalid input, concurrency, large data, permission denied.

When options are close, show a small comparison table and recommend one.

## 3. Write the spec

Save to `docs/specs/YYYY-MM-DD-<short-slug>.md` (today's date) with these sections:

```md
# <Feature name>
Status: draft | approved | implemented

## Goal
## Scope
### In
### Out
## User flow
## Responsive layout
- phone (320–767): … / tablet (768–1023): … / desktop (1024+): …
## Data model
## API
## Edge cases
## Decisions
- D1 (YYYY-MM-DD): <what was decided> — options: <A> / <B> — why: <reason>
## Acceptance criteria
- AC1: Given <state>, when <action>, then <expected result>
- AC2: ...
## Files
- <paths or globs where this feature lives, e.g. app/(shop)/cart/**, src/main/java/**/order/**>
## Verification plan
- unit: ... / e2e: ... / manual: ...
## Open questions
```

Skip a section that does not apply and say why in one line. Every acceptance criterion has a
stable ID (AC1, AC2, …) and must be checkable by a test or a clear manual step. `## Files` is
how reviews link code back to this spec: keep it accurate. Record every choice made during
the questions (and later changes) under `## Decisions`, so the reason survives.

Status moves `draft` → `approved` (the user agreed to the spec) → `implemented` (every AC
verified where it actually runs). An AC that needs an outside system (CI, GitHub, a deploy) is
checked there before the spec becomes `implemented`; until then add a line
`Pending: AC<n> — check on <system>` under the status.

## 4. Hand off

Show the spec path and a 3–5 line summary. Ask whether to start implementing; do not start on
your own.
