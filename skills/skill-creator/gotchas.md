# Gotchas

- **Vague descriptions never trigger.** "Helps with stuff" won't be picked. Name the task and
  the trigger words: "Plan the weekly meals... Use for meal plans, dinner ideas, recipes."
- **Overlong SKILL.md.** Everything in SKILL.md is read every time the skill runs. Move tables,
  lists and examples into reference/ and point to them.
- **Instructions the model can't follow.** Skills can only use the assistant's tools. If a step
  needs a new tool or connector, say so in the design and flag it for the coding agents.
- **Personal data in the repo.** The repo may be public. Names, addresses and preferences go
  into memory, not into skill files. Skills stay generic ("the kids", "your partner").
- **No tests.** A skill without test requests drifts. Always leave reference/tests.md.
