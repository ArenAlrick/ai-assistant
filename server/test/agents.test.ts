import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { App } from "../src/app.ts";
import { checkCommand, outsidePath } from "../src/agents/policy.ts";
import type { GitHubOps } from "../src/agents/team.ts";
import { OpenRouter } from "../src/llm/openrouter.ts";
import { MemorySecrets } from "../src/secrets.ts";

let dir: string;
let code: string;
let project: string;
let app: App;
let script: (() => any)[] = [];
const pushed: string[] = [];

const fakeFetch = (async () => {
  const next = script.shift();
  if (!next) throw new Error("no scripted reply");
  return new Response(JSON.stringify(next()));
}) as typeof fetch;

const call = (name: string, args: object, cost = 0.01) => () => ({
  model: "fake",
  choices: [{ finish_reason: "tool_calls", message: { role: "assistant", content: null, tool_calls: [{ id: `c_${name}_${Math.random()}`, type: "function", function: { name, arguments: JSON.stringify(args) } }] } }],
  usage: { prompt_tokens: 100, completion_tokens: 20, cost },
});

const fakeGithub: GitHubOps = {
  hasRemote: async () => true,
  createPrivateRepo: async () => "https://github.com/someone/new",
  pushBase: async () => {},
  pushBranch: async (_w, branch) => void pushed.push(branch),
  openPullRequest: async () => "https://github.com/someone/demo/pull/7",
};

const sh = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8" });

before(async () => {
  dir = mkdtempSync(join(tmpdir(), "agents-test-"));
  code = join(dir, "Code");
  project = join(code, "demo");
  mkdirSync(project, { recursive: true });
  sh(project, "init", "-q", "-b", "main");
  writeFileSync(join(project, "README.md"), "# Demo\n");
  sh(project, "add", ".");
  sh(project, "-c", "user.name=Test", "-c", "user.email=t@example.com", "commit", "-q", "-m", "init");
  const secrets = new MemorySecrets();
  await secrets.set("openrouter_api_key", "test");
  app = new App({
    dbPath: ":memory:", skillsDir: "skills", secrets, desktopNotifications: false, profilePath: "/nonexistent",
    llmFactory: (k) => new OpenRouter(k, fakeFetch), agentsGithub: fakeGithub, agentsWorkRoot: join(dir, "work"),
    githubConnector: { status: async () => ({ installed: true, signedIn: false }), startLogin: async () => { throw new Error("no"); }, logout: async () => {} },
  });
  app.settings.update({ "agents.folders": [code] });
});

after(() => app.stop());

test("commands: blocked, asked, or allowed", () => {
  const w = "/home/u/Code/demo";
  assert.equal(checkCommand("sudo apt install x", { workdir: w, mode: "free", sandboxed: true }).allow, false);
  assert.equal(checkCommand("git push origin main", { workdir: w, mode: "free", sandboxed: true }).allow, false);
  assert.equal(checkCommand("npm test && gh pr create", { workdir: w, mode: "free", sandboxed: true }).allow, false);
  assert.equal(checkCommand("rm -rf ~", { workdir: w, mode: "free", sandboxed: true }).allow, false);
  assert.deepEqual(checkCommand("npm test", { workdir: w, mode: "free", sandboxed: true }), { allow: true });
  assert.ok((checkCommand("npm install left-pad", { workdir: w, mode: "installs", sandboxed: true }) as any).ask);
  assert.equal((checkCommand("npm test", { workdir: w, mode: "installs", sandboxed: true }) as any).ask, undefined);
  assert.ok((checkCommand("ls", { workdir: w, mode: "every", sandboxed: true }) as any).ask);
  // Without a sandbox, naming a path outside the project is asked about.
  assert.ok((checkCommand("cat ~/.bashrc", { workdir: w, mode: "free", sandboxed: false }) as any).ask);
  assert.equal(outsidePath("cat src/a.ts > /tmp/x && ls /usr/bin", w), null);
  assert.equal(outsidePath("cp a ../other/b", w), "../other/b");
});

test("jobs only run in allowed folders", () => {
  assert.throws(() => app.agents.create({ request: "x", project: dir }), /isn't in a folder/);
  assert.throws(() => app.agents.create({ request: "", project }), /Say what/);
  assert.deepEqual(app.agents.projects().map((p) => p.name), ["demo"]);
});

test("a job plans, codes, tests and reviews on its own branch, then waits for push and PR approval", async () => {
  script = [
    call("list_files", {}),
    call("submit_plan", { title: "Add a greeting", summary: "Adds a hello file.", steps: ["Create hello.txt"] }),
    call("write_file", { path: "hello.txt", content: "hi\n" }),
    call("run_command", { command: "sudo rm -rf /" }),
    call("finish", { summary: "Added hello.txt" }),
    call("run_command", { command: "cat hello.txt" }),
    call("report_tests", { passed: true, details: "cat hello.txt printed hi" }),
    call("submit_review", { approved: true, summary_for_owner: "There's now a hello file." }),
  ];
  const j = app.agents.create({ request: "Add a hello file", project: "demo" });
  await app.agents.whenIdle();
  const done = app.agents.get(j.id);
  assert.equal(done.status, "ready", done.error ?? "");
  assert.equal(done.title, "Add a greeting");
  assert.equal(done.summary, "There's now a hello file.");
  assert.match(done.branch, /^agents\/\d+-add-a-hello-file$/);
  assert.match(done.workdir, /job-\d+-\w+$/);
  // Your own copy is untouched; the work is on the job's branch.
  assert.equal(existsSync(join(project, "hello.txt")), false);
  assert.equal(sh(project, "show", `${done.branch}:hello.txt`), "hi\n");
  assert.deepEqual((await app.agents.files(j.id)).map((f) => f.file), ["hello.txt"]);
  const log = app.agents.log(j.id);
  assert.ok(log.some((l) => l.kind === "blocked" && /administrator/.test(l.text)));
  assert.ok(log.some((l) => l.kind === "output" && /hi/.test(l.text)));
  assert.ok(done.costUsd > 0.07);
  assert.ok(app.spending.thisMonth().byPurpose.some((p: any) => p.purpose === "agents:coder"));

  await assert.rejects(app.agents.approvePullRequest(j.id), /Push the work/);
  assert.equal((await app.agents.approvePush(j.id)).status, "pushed");
  assert.deepEqual(pushed, [done.branch]);
  const fin = await app.agents.approvePullRequest(j.id);
  assert.equal(fin.status, "done");
  assert.equal(fin.prUrl, "https://github.com/someone/demo/pull/7");
});

test("agents can ask you a question and the job waits for the answer", async () => {
  script = [
    call("ask_owner", { question: "Blue or green?", options: ["Blue", "Green"] }),
    call("submit_plan", { title: "Color", summary: "s", steps: ["x"] }),
    call("write_file", { path: "color.txt", content: "green\n" }),
    call("finish", { summary: "done" }),
    call("report_tests", { passed: true, details: "none" }),
    call("submit_review", { approved: true, summary_for_owner: "Green it is." }),
  ];
  const j = app.agents.create({ request: "Pick a color", project });
  for (let i = 0; i < 50 && app.agents.get(j.id).status !== "waiting"; i++) await new Promise((r) => setTimeout(r, 20));
  const waiting = app.agents.get(j.id);
  assert.equal(waiting.status, "waiting");
  assert.deepEqual(waiting.pending?.options, ["Blue", "Green"]);
  app.agents.answer(j.id, { choice: "Green" });
  await app.agents.whenIdle();
  assert.equal(app.agents.get(j.id).status, "ready");
  await app.agents.discard(j.id);
  assert.equal(app.agents.get(j.id).status, "cancelled");
  assert.doesNotMatch(sh(project, "branch"), /pick-a-color/);
});

test("failed tests go back to the coder, and the per-job limit pauses the job", async () => {
  app.settings.update({ "agents.jobBudgetUsd": 0.5 });
  script = [
    call("submit_plan", { title: "Fix", summary: "s", steps: ["x"] }, 0.1),
    call("write_file", { path: "a.txt", content: "1" }, 0.1),
    call("finish", { summary: "first try" }, 0.1),
    call("report_tests", { passed: false, details: "a.txt should say 2" }, 0.1),
    call("edit_file", { path: "a.txt", old_text: "1", new_text: "2" }, 0.2),
    // the limit is reached here; after you add more it continues
    call("finish", { summary: "fixed" }),
    call("report_tests", { passed: true, details: "ok" }),
    call("submit_review", { approved: true, summary_for_owner: "Fixed." }),
  ];
  const j = app.agents.create({ request: "Make a.txt say 2", project });
  for (let i = 0; i < 100 && app.agents.get(j.id).pending?.kind !== "budget"; i++) await new Promise((r) => setTimeout(r, 20));
  assert.equal(app.agents.get(j.id).pending?.kind, "budget");
  app.agents.answer(j.id, { choice: "Add $0.50 and keep going" });
  await app.agents.whenIdle();
  const done = app.agents.get(j.id);
  assert.equal(done.status, "ready", done.error ?? "");
  assert.equal(done.round, 2);
  assert.equal(done.budgetUsd, 1);
  assert.equal(readFileSync(join(done.workdir, "a.txt"), "utf8"), "2");
  assert.ok(app.agents.log(j.id).some((l) => l.role === "tester" && /failed/.test(l.text)));
});

test("a new project gets its own folder, and cancelling stops a job", async () => {
  app.settings.update({ "agents.jobBudgetUsd": 3 });
  script = [call("ask_owner", { question: "Name?" })];
  const j = app.agents.create({ request: "Start a tiny tool", newProject: "Tiny Tool" });
  for (let i = 0; i < 50 && app.agents.get(j.id).status !== "waiting"; i++) await new Promise((r) => setTimeout(r, 20));
  assert.ok(existsSync(join(code, "tiny-tool", ".git")));
  app.agents.cancel(j.id);
  await app.agents.whenIdle();
  assert.equal(app.agents.get(j.id).status, "cancelled");
  assert.throws(() => app.agents.create({ request: "again", newProject: "Tiny Tool" }), /Pick/);
});

test("leftover branches from an earlier database don't get reused", async () => {
  sh(project, "branch", "agents/99-old-work");
  app.db.run("INSERT INTO agent_jobs(id, title, request, project, budget_usd, created_at, updated_at, status) VALUES(99,'Old work','x',?,3,'t','t','cancelled')", project);
  script = [call("submit_plan", { title: "Old work", summary: "s", steps: ["x"] })];
  app.agents.resume(99);
  for (let i = 0; i < 50 && !app.agents.get(99).branch; i++) await new Promise((r) => setTimeout(r, 20));
  assert.equal(app.agents.get(99).branch, "agents/99-old-work-2");
  app.agents.cancel(99);
  await app.agents.whenIdle();
});
