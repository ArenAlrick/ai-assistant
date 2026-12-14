# Skill template

```
skills/<name>/
  SKILL.md
  gotchas.md
  reference/
    tests.md          # 3+ realistic requests and the expected handling
    <context>.md      # long context, tables, examples
  scripts/
    <helper>.ts       # deterministic helpers; runnable with `node file.ts`
```

SKILL.md skeleton:

```markdown
---
name: <lowercase-with-dashes>
description: <What it does>. Use when <trigger situations and words>.
---

# <Title>

<One sentence on the goal.>

## Steps
1. ...

## When to ask the user
- ...

See `gotchas.md`.
```
