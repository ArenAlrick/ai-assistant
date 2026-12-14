---
name: skill-creator
description: Create a new skill through a detailed interview, then write its SKILL.md, gotchas, reference files and scripts, and validate it. Use when the user wants the assistant to learn a new kind of task or asks to "make a skill".
---

# Skill creator

A good skill is more than instructions: it carries the context, the edge cases that bit us
before, and scripts for anything that must be exact. Build one in four phases. Tell the user
which phase you're in.

## 1. Interview (most of the work)
Follow `reference/interview.md`. Ask two or three questions per message, in order, and
summarize back what you heard after each group. Don't skip the "what goes wrong" questions;
they become gotchas.md, the most valuable file.

## 2. Design
Propose the folder layout using `reference/template.md`:
- the procedure (SKILL.md, under ~60 lines),
- gotchas,
- reference files for long context (lists, tables, examples),
- scripts for anything deterministic (dates, math, formatting, validation).
Get a yes before writing.

## 3. Write
Write the files. Until the coding agents ship, give the user the files in chat and say they'll
be added to `skills/<name>/` in the repo by a pull request. Name: lowercase-with-dashes.
Description: one sentence saying **what it does and when to use it**; this is what decides
when the skill is picked, so include the words the user would say.

## 4. Validate and test
- Structure: `node skills/skill-creator/scripts/validate-skill.ts skills/<name>` must pass.
- Behavior: write 3 realistic test requests from the interview and walk through how the skill
  handles each. Fix gaps, then add the tests to the new skill's reference/tests.md.

See `gotchas.md`.
