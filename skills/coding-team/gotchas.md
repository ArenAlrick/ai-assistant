# Coding team gotchas

- **Vague requests waste money.** "Fix the app" makes the Lead guess and the Reviewer bounce it.
  Always include what done looks like, even one line ("the Save button keeps the text after a
  refresh").
- **One job, one outcome.** Three unrelated changes in one request become one tangled pull
  request. Start separate jobs; they queue and run one after another.
- **The team works from the branch the project is on right now.** If the user is in the middle of
  something on another branch, the job builds on top of that. Mention it if they say they're
  mid-change.
- **New projects aren't on GitHub until the first approved push.** Approving that push creates a
  private repo with the folder's name.
- **Folders outside Settings > Coding agents are off-limits.** If a project isn't listed, the
  folder isn't allowed (or isn't a git project). Offer to add the folder in Settings.
- **Spending:** each job has a limit (default $3) and pauses to ask when it reaches it. Everything
  counts toward the monthly cap. Cheap models sometimes loop on hard bugs: if a job hits the fix
  round limit twice, suggest a stronger model for the Lead or Reviewer in Settings > Models.
- **Restarts pause jobs.** If the computer restarts mid-job, the job shows "Paused by restart"
  with a Resume button. Nothing is lost: the work so far is on its branch.
- **Projects with their own AI notes.** The team reads CLAUDE.md, AGENTS.md, CONTRIBUTING.md and
  the README and follows them, so rules written there (like "ask before pushing") still apply.
