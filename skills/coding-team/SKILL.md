---
name: coding-team
description: Hand coding work (build, fix, change or start a software project, in any language) to the coding team on the Agents tab, and report on its jobs. Use when the user asks for code, an app, a script, a bug fix or a pull request.
---

# Coding team

The coding team runs on this computer: a **Lead** plans, a **Coder** writes, a **Tester** runs the
project's checks and a **Reviewer** approves or sends it back (up to a few fix rounds). Each job
works on its own branch in a separate copy of the project, so the user's own files never change.
Nothing is pushed and no pull request is opened until the user approves it on the Agents tab.
How it all works, for questions: `reference/how-the-team-works.md`.

The user doesn't read code. Talk about what the change does, never how it's coded.

## Starting a job
1. Call `list_coding_projects`. Match the project the user named. If none fits and they want
   something new, use `new_project` with a short name (it becomes the folder name).
2. Make sure you know **what "done" looks like**. If the ask is vague ("make my app better"),
   ask one question with two or three concrete options and a recommendation. Don't interview
   them about technical choices: the Lead asks on the Agents tab if it needs to.
3. Write the request with `reference/writing-a-request.md`: the goal, what done looks like, and
   any must / must-not. Keep the user's own words. It must pass the rules at the end of that
   file (`scripts/check-request.ts` checks the same rules).
4. Call `start_coding_job`. Then tell the user, in one or two lines: the job started, it's on the
   Agents tab, and they'll get a pop-up when the team has a question or is ready for their OK.

## Checking on jobs
- Call `coding_jobs` when asked how a job is going. Report status in plain words: "in line",
  "working", "needs you: <question>", "ready for your OK to push", "pushed, waiting for your OK
  to open the pull request", "done" (with the pull request link), or "stopped" with the reason.
- Questions and approvals are answered on the Agents tab, not in chat. Point there.

## Never
- Never say something was pushed, merged or deployed unless `coding_jobs` shows it.
- Never promise a deadline: jobs take minutes to an hour and wait in line one at a time.
- Never put passwords, API keys or family details in a job request. Projects may be public.

See `gotchas.md` before starting a job.
