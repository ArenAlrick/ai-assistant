# Skills

Each skill is a folder the assistant can read when a task needs it:

```
skills/<name>/
  SKILL.md        # frontmatter (name, description) + the procedure. Kept short.
  gotchas.md      # things that went wrong before and how to avoid them
  reference/      # longer context the procedure points to (read only when needed)
  scripts/        # deterministic helpers (validators, generators) with tests
```

Only each skill's `name` and `description` go into every request. The assistant calls
`read_skill` for the full SKILL.md, and again for any reference file it needs, so skills can
be as deep as necessary without slowing down everyday chat.

Validate every skill with:

```
node skills/skill-creator/scripts/validate-skill.ts skills/<name>
```

New skills are made with the `skill-creator` skill (just ask the assistant to "make a new skill").
