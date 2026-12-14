# Working on this repo

- **Start with [ROADMAP.md](ROADMAP.md).** Build features in its "Up next" order unless the owner asks otherwise. In the same pull request, update a feature's status there when you start or finish it, and move finished work to "Done" with the PR number.
- When the owner asks for a new feature, add it to **Ideas** (or where they say) with a short "What it includes", and number it.
- The owner doesn't read code: explain changes in plain language and ask about every design choice, with a recommended default.
- Deliver on a branch with a pull request. Ask before pushing and before opening a PR.
- **This repo is public.** Never commit personal details: names, birthdays, email addresses, or the profile. Those live in `~/.config/ai-assistant/` and the database. Tests use made-up names and dates.
- Before pushing, run `npm test`, `npm run check` and `npm run validate-skills`, and `npm run build` for UI changes.
- See [README.md](README.md) for the stack and commands.
