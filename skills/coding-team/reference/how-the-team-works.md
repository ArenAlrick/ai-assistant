# How the coding team works

## The steps of a job
1. **In line** - one job runs at a time; others wait their turn.
2. **Plan** - the Lead reads the project (and its CLAUDE.md, AGENTS.md, README) and writes a plan.
   It may ask the user one question on the Agents tab.
3. **Code** - the Coder edits files on the job's own branch (`agents/<number>-<title>`) in a
   separate copy of the project. The user's copy is never touched.
4. **Test** - the Tester runs the project's own tests, type checks and build.
5. **Review** - the Reviewer checks the change against the request. If tests fail or the Reviewer
   asks for changes, it goes back to the Coder. After the fix-round limit (default 3) the job asks
   the user: keep trying, or stop and look.
6. **Ready for your OK** - the user sees a plain-language summary and the list of changed files,
   then chooses: Approve push, Ask for changes, Keep it on this computer, or Discard.
7. **Pushed** - then Open pull request (or Finish without one). "Ask for changes" works here too:
   the team adds to the same branch and the pull request updates after the next approved push.

## Safety
- Agents never use sudo, never push, never use the GitHub CLI, never change git remotes.
- Commands run in a sandbox (bubblewrap) where only the job's folder, /tmp and tool caches can be
  written. Without the sandbox, commands that name paths outside the project are asked about.
- Settings > Coding agents > Running commands: run freely (default), ask before installs, or ask
  before every command.
- Secrets in the environment (anything named like KEY, TOKEN, SECRET, PASSWORD) are removed before
  agent commands run.

## Money
- Every model call is counted toward the monthly cap (Settings > Models and spending) under
  "agents:lead", "agents:coder", "agents:tester" and "agents:reviewer".
- Each job has its own limit (Settings > Coding agents). At the limit it pauses and asks.
- Each role's model is set separately in Settings > Models and spending.

## GitHub
- Settings > Connectors > GitHub signs in with the GitHub CLI (a code entered on github.com).
- Pushes and pull requests use that sign-in. New projects become private repos on first push.
