// The coding team: a Lead plans, a Coder writes, a Tester runs the tests and a Reviewer checks the
// result, with up to N fix rounds. Each job works on its own branch in a scratch copy of the project
// (a git worktree), so your own copy is never changed. One job runs at a time; others wait in line.
// Agents can't push or open pull requests: those wait for your OK on the Agents tab.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import type { App } from "../app.ts";
import { DATA_DIR } from "../config.ts";
import { nowIso, type Row } from "../db.ts";
import type { ChatMessage, ToolDef } from "../llm/openrouter.ts";
import { checkCommand, type CommandMode } from "./policy.ts";
import { findBash, onPath } from "../platform.ts";
import * as gh from "./github.ts";
import {
  addWorktree, allowedRoots, branchExists, changedFiles, checkProjectPath, commit, createProject, currentBranch, git, listProjects, removeWorktree, run, runCommand, sandboxAvailable, slugify,
} from "./workspace.ts";

export type Role = "lead" | "coder" | "tester" | "reviewer";
export type JobStatus = "queued" | "working" | "waiting" | "ready" | "pushed" | "done" | "failed" | "cancelled" | "interrupted";
export type Pending = { kind: "question" | "command" | "budget" | "rounds"; role: Role | "team"; text: string; detail?: string; options: string[]; allowText?: boolean };
export type PlanStep = { step: string; done?: boolean };
export type Job = {
  id: number; title: string; request: string; project: string; projectName: string; newProject: boolean;
  branch: string; baseBranch: string; workdir: string; status: JobStatus; phase: string; plan: PlanStep[]; planSummary: string;
  summary: string; pending: Pending | null; round: number; budgetUsd: number; costUsd: number; prUrl: string | null; repoUrl: string | null;
  error: string | null; feedback: string; warning: string | null; createdAt: string; updatedAt: string;
};
export type Answer = { choice: string; text?: string };

/** What the team uses for GitHub. Swapped out in tests. */
export type GitHubOps = Pick<typeof gh, "hasRemote" | "createPrivateRepo" | "pushBranch" | "pushBase" | "openPullRequest">;

class Stopped extends Error {}

const MAX_FILE_LINES = 400;
const ROLE_NAMES: Record<Role | "team", string> = { lead: "Lead", coder: "Coder", tester: "Tester", reviewer: "Reviewer", team: "Team" };

const toJob = (r: Row): Job => ({
  id: r.id, title: r.title, request: r.request, project: r.project, projectName: r.project.split("/").pop() ?? r.project, newProject: !!r.new_project,
  branch: r.branch, baseBranch: r.base_branch, workdir: r.workdir, status: r.status, phase: r.phase, plan: JSON.parse(r.plan), planSummary: r.plan_summary,
  summary: r.summary, pending: r.pending ? JSON.parse(r.pending) : null, round: r.round, budgetUsd: r.budget_usd, costUsd: r.cost_usd,
  prUrl: r.pr_url, repoUrl: r.repo_url, error: r.error, feedback: r.feedback, warning: r.warning, createdAt: r.created_at, updatedAt: r.updated_at,
});

export class CodingTeam {
  private app: App;
  private github: GitHubOps;
  private workRoot: string;
  private active: number | null = null;
  private controllers = new Map<number, AbortController>();
  private waiters = new Map<number, (a: Answer) => void>();
  private idle: Promise<void> = Promise.resolve();
  private settle: () => void = () => {};

  constructor(app: App, opts: { github?: GitHubOps; workRoot?: string } = {}) {
    this.app = app;
    this.github = opts.github ?? gh;
    this.workRoot = opts.workRoot ?? join(DATA_DIR, "agent-work");
    // Jobs that were mid-way when the service stopped can be resumed from the Agents tab.
    app.db.run("UPDATE agent_jobs SET status='interrupted', pending=NULL, updated_at=? WHERE status IN ('working','waiting')", nowIso());
  }

  // --- reading ---------------------------------------------------------------------------------

  list(limit = 50): Job[] {
    return this.app.db.all("SELECT * FROM agent_jobs ORDER BY id DESC LIMIT ?", limit).map(toJob);
  }
  get(id: number): Job {
    const r = this.app.db.get("SELECT * FROM agent_jobs WHERE id=?", id);
    if (!r) throw new Error(`There's no coding job #${id}.`);
    return toJob(r);
  }
  log(id: number, limit = 300) {
    return this.app.db.all("SELECT at, role, kind, text FROM agent_log WHERE job_id=? ORDER BY id DESC LIMIT ?", id, limit).reverse();
  }
  async files(id: number) {
    const j = this.get(id);
    if (!j.workdir || !existsSync(j.workdir)) return [];
    try { return await changedFiles(j.workdir, j.baseBranch); } catch { return []; }
  }
  projects() {
    return listProjects(this.settings().folders);
  }
  status() {
    return { sandbox: sandboxAvailable(), running: this.active, folders: this.settings().folders, git: onPath("git"), bash: findBash() !== null, platform: process.platform };
  }
  /** Resolves when no job is running (for tests). */
  whenIdle(): Promise<void> {
    return this.idle;
  }

  private settings() {
    return this.app.settings.get().agents;
  }

  // --- starting and steering --------------------------------------------------------------------

  /** Queue a job. `project` is a folder path (or name from the project list); `newProject` starts a new folder. */
  create(o: { request: string; project?: string; newProject?: string }): Job {
    const request = o.request.trim();
    if (!request) throw new Error("Say what the team should do.");
    const s = this.settings();
    let project: string;
    let isNew = 0;
    if (o.newProject?.trim()) {
      const roots = allowedRoots(s.folders);
      if (!roots.length) throw new Error("None of the coding team's folders exist yet. Add one in Settings > Coding agents.");
      if (existsSync(join(roots[0], slugify(o.newProject)))) throw new Error(`There's already a project called ${slugify(o.newProject)}. Pick it from the project list instead.`);
      project = `new:${o.newProject.trim()}`;
      isNew = 1;
    } else {
      const ref = (o.project ?? "").trim();
      if (!ref) throw new Error("Pick a project.");
      const named = this.projects().find((p) => p.path === ref || p.name.toLowerCase() === ref.toLowerCase());
      project = checkProjectPath(named?.path ?? ref, s.folders);
      if (!existsSync(join(project, ".git"))) throw new Error(`${project} isn't a git project.`);
    }
    const first = request.split("\n")[0].trim();
    const title = first.length <= 70 ? first : `${first.slice(0, 70).replace(/\s+\S*$/, "")}…`;
    const id = this.app.db.run(
      "INSERT INTO agent_jobs(title, request, project, new_project, budget_usd, created_at, updated_at) VALUES(?,?,?,?,?,?,?)",
      title, request, project, isNew, s.jobBudgetUsd, nowIso(), nowIso(),
    ).lastId;
    this.addLog(id, "team", "status", `Job queued: ${request}`);
    this.changed(id);
    this.pump();
    return this.get(id);
  }

  answer(id: number, a: Answer): Job {
    const w = this.waiters.get(id);
    if (!w) throw new Error("This job isn't waiting for an answer.");
    this.waiters.delete(id);
    this.update(id, { status: "working", pending: null });
    if (a.text) this.addLog(id, "team", "you", a.text);
    else this.addLog(id, "team", "you", a.choice);
    w(a);
    return this.get(id);
  }

  cancel(id: number): Job {
    const j = this.get(id);
    if (["done", "cancelled"].includes(j.status)) return j;
    this.controllers.get(id)?.abort();
    const w = this.waiters.get(id);
    if (w) { this.waiters.delete(id); w({ choice: "__cancel" }); }
    if (!this.controllers.has(id)) this.update(id, { status: "cancelled", pending: null });
    this.addLog(id, "team", "status", "Cancelled by you. The work so far stays on its branch.");
    return this.get(id);
  }

  /** Start again from where it stopped (after a restart, an error, or cancelling). */
  resume(id: number): Job {
    const j = this.get(id);
    if (!["interrupted", "failed", "cancelled"].includes(j.status)) throw new Error("Only a stopped job can be resumed.");
    this.update(id, { status: "queued", error: null });
    this.addLog(id, "team", "status", "Resumed.");
    this.pump();
    return this.get(id);
  }

  /** Send the work back to the team with your notes (before or after pushing). */
  requestChanges(id: number, text: string): Job {
    const j = this.get(id);
    if (!["ready", "pushed", "done"].includes(j.status)) throw new Error("You can ask for changes once the team has finished a round.");
    if (!text.trim()) throw new Error("Say what to change.");
    if (!j.workdir || !existsSync(j.workdir)) throw new Error("This job's scratch copy is gone, so start a new job instead.");
    this.update(id, { status: "queued", phase: "build", feedback: `The owner asked for changes:\n${text.trim()}`, round: 0, warning: null });
    this.addLog(id, "team", "you", text.trim());
    this.pump();
    return this.get(id);
  }

  /** Approve the push. A project that isn't on GitHub yet gets a new private repo first. */
  async approvePush(id: number): Promise<Job> {
    const j = this.get(id);
    if (j.status !== "ready") throw new Error("This job isn't waiting to be pushed.");
    await this.push(j);
    return this.get(id);
  }

  async approvePullRequest(id: number): Promise<Job> {
    const j = this.get(id);
    if (j.status !== "pushed") throw new Error("Push the work before opening a pull request.");
    await this.openPr(j);
    return this.get(id);
  }

  /** Finish without pushing: the branch stays in your project for you to use later. */
  async keepLocal(id: number): Promise<Job> {
    const j = this.get(id);
    if (!["ready", "pushed"].includes(j.status)) throw new Error("Nothing to finish yet.");
    await removeWorktree(j.project, j.workdir);
    this.update(id, { status: "done" });
    this.addLog(id, "team", "status", `Finished. The work is on branch ${j.branch} in ${j.project}.`);
    return this.get(id);
  }

  /** Throw the work away: removes the scratch copy and the branch (only before it's pushed). */
  async discard(id: number): Promise<Job> {
    const j = this.get(id);
    if (["working", "waiting", "pushed", "done"].includes(j.status)) throw new Error(j.status === "pushed" || j.status === "done" ? "This work is already pushed to GitHub, so it can't be discarded here." : "Cancel the job first.");
    if (j.workdir) await removeWorktree(j.project, j.workdir);
    if (j.branch && existsSync(j.project)) await run("git", ["branch", "-D", j.branch], { cwd: j.project });
    this.update(id, { status: "cancelled", workdir: "" });
    this.addLog(id, "team", "status", "Discarded: the scratch copy and branch are deleted.");
    return this.get(id);
  }

  // --- the queue --------------------------------------------------------------------------------

  /** Start the next queued job if nothing is running. */
  pump(): void {
    if (this.active !== null) return;
    const next = this.app.db.get("SELECT id FROM agent_jobs WHERE status='queued' ORDER BY id LIMIT 1");
    if (!next) return;
    this.active = next.id;
    this.idle = new Promise((r) => (this.settle = r));
    void this.runJob(next.id).finally(() => {
      this.active = null;
      this.settle();
      this.pump();
    });
  }

  private async runJob(id: number): Promise<void> {
    const ctrl = new AbortController();
    this.controllers.set(id, ctrl);
    this.update(id, { status: "working" });
    try {
      let j = await this.prepare(this.get(id));
      if (!j.phase || j.phase === "plan") {
        await this.planPhase(j);
        j = this.update(id, { phase: "build" });
      }
      if (j.phase === "build") {
        await this.buildPhase(j);
        j = this.update(id, { phase: "approve", feedback: "" });
      }
      const files = await this.files(id);
      if (!files.length) {
        this.update(id, { status: "done", summary: j.summary || "The team finished without changing any files." });
        await removeWorktree(j.project, j.workdir);
        this.app.alert("Coding job finished", `${j.title}: no changes were needed.`);
        return;
      }
      this.update(id, { status: "ready" });
      this.addLog(id, "team", "status", "Ready for you to review.");
      if (!this.settings().askBeforePush) await this.push(this.get(id));
      else this.app.alert("Coding job ready", `${j.title}: ready for your OK to push.`);
    } catch (e) {
      const j = this.get(id);
      if (e instanceof Stopped || ctrl.signal.aborted) {
        this.update(id, { status: "cancelled", pending: null, error: e instanceof Stopped ? e.message : null });
      } else {
        const msg = (e as Error).message;
        this.update(id, { status: "failed", pending: null, error: msg });
        this.addLog(id, "team", "error", msg);
        this.app.alert("Coding job stopped", `${j.title}: ${msg}`);
      }
    } finally {
      this.controllers.delete(id);
      this.waiters.delete(id);
      this.app.events.emit("usage", this.app.spending.thisMonth());
    }
  }

  /** New projects get their folder; every job gets a branch and a scratch copy. */
  private async prepare(j: Job): Promise<Job> {
    const s = this.settings();
    if (j.project.startsWith("new:")) {
      const dir = await createProject(j.project.slice(4), s.folders);
      j = this.update(j.id, { project: dir });
      this.addLog(j.id, "team", "status", `Started a new project in ${dir}.`);
    }
    checkProjectPath(j.project, s.folders);
    if (!j.branch) {
      const base = await currentBranch(j.project);
      // Unique names, even if the app's database was reset and job numbers start over.
      let branch = `agents/${j.id}-${slugify(j.title)}`;
      for (let n = 2; await branchExists(j.project, branch); n++) branch = `agents/${j.id}-${slugify(j.title)}-${n}`;
      j = this.update(j.id, { baseBranch: base, branch, workdir: join(this.workRoot, `job-${j.id}-${Date.now().toString(36)}`) });
    }
    await addWorktree(j.project, j.workdir, j.branch, j.baseBranch);
    return j;
  }

  // --- phases -----------------------------------------------------------------------------------

  private async planPhase(j: Job): Promise<void> {
    const r = await this.agent(j, "lead", this.leadPrompt(j), `The owner's request:\n${j.request}`, this.tools(j, "lead"), 30);
    const steps = (Array.isArray(r.steps) ? r.steps : []).map((s: unknown) => ({ step: String(s) }));
    this.update(j.id, { title: String(r.title || j.title).slice(0, 80), plan: steps, planSummary: String(r.summary ?? "") });
    this.addLog(j.id, "lead", "plan", `${r.summary ?? ""}\n${steps.map((s: PlanStep, i: number) => `${i + 1}. ${s.step}`).join("\n")}`);
  }

  private async buildPhase(job: Job): Promise<void> {
    const s = this.settings();
    let feedback = job.feedback;
    let rounds = 0;
    for (;;) {
      const j = this.get(job.id);
      const round = j.round + 1;
      this.update(j.id, { round });
      const done = await this.agent(j, "coder", this.coderPrompt(j), feedback ? `Round ${round}. Fix this:\n${feedback}` : "Carry out the plan.", this.tools(j, "coder"), 60);
      const summary = String(done.summary ?? "Work in progress");
      await commit(j.workdir, `${j.title}\n\n${summary}`.slice(0, 4000));
      this.update(j.id, { plan: j.plan.map((p) => ({ ...p, done: true })) });

      const t = await this.agent(this.get(j.id), "tester", this.testerPrompt(j), "Run the project's checks now.", this.tools(j, "tester"), 25);
      if (t.passed === false) {
        feedback = `The tests failed:\n${String(t.details ?? "").slice(0, 6000)}`;
        this.addLog(j.id, "tester", "result", `Tests failed. ${String(t.details ?? "").slice(0, 1500)}`);
      } else {
        this.addLog(j.id, "tester", "result", `Checks passed. ${String(t.details ?? "")}`.slice(0, 1500));
        const diff = await this.diffFor(j);
        const rv = await this.agent(this.get(j.id), "reviewer", this.reviewerPrompt(j), `Review this change.\n\n${diff}`, this.tools(j, "reviewer"), 25);
        if (rv.approved !== false) {
          this.update(j.id, { summary: String(rv.summary_for_owner ?? summary) });
          this.addLog(j.id, "reviewer", "result", `Approved. ${String(rv.summary_for_owner ?? "")}`);
          return;
        }
        feedback = `The reviewer asked for changes:\n${String(rv.problems ?? "").slice(0, 6000)}`;
        this.addLog(j.id, "reviewer", "result", `Changes needed. ${String(rv.problems ?? "").slice(0, 1500)}`);
      }
      rounds++;
      if (rounds >= s.maxFixRounds) {
        const a = await this.ask(j.id, {
          kind: "rounds", role: "team",
          text: `After ${rounds} fix ${rounds === 1 ? "round" : "rounds"} the team still has a problem. Keep trying, or stop and look at what's there?`,
          detail: feedback.slice(0, 1500), options: [`Try ${s.maxFixRounds} more rounds`, "Stop and show me"], allowText: true,
        });
        if (a.choice === "Stop and show me") {
          const last = feedback.split("\n").slice(0, 3).join(" ");
          this.update(j.id, { summary: summary, warning: `Not finished: ${last.slice(0, 400)}` });
          return;
        }
        if (a.text) feedback += `\n\nThe owner adds: ${a.text}`;
        rounds = 0;
      }
    }
  }

  private async diffFor(j: Job): Promise<string> {
    const stat = await git(j.workdir, "diff", "--stat", `${j.baseBranch}...HEAD`).catch(() => "");
    let diff = await git(j.workdir, "diff", `${j.baseBranch}...HEAD`).catch(() => "");
    if (diff.length > 60_000) diff = diff.slice(0, 60_000) + "\n... (diff cut; read files for the rest)";
    return `Files changed:\n${stat}\n\nDiff:\n${diff}`;
  }

  private async push(j: Job): Promise<void> {
    try {
      if (!(await this.github.hasRemote(j.project))) {
        const url = await this.github.createPrivateRepo(j.project);
        await this.github.pushBase(j.project, j.baseBranch);
        this.update(j.id, { repoUrl: url });
        this.addLog(j.id, "team", "status", `Created a private GitHub repo: ${url}`);
      }
      await this.github.pushBranch(j.workdir, j.branch);
    } catch (e) {
      this.addLog(j.id, "team", "error", (e as Error).message);
      throw e;
    }
    this.update(j.id, { status: "pushed" });
    this.addLog(j.id, "team", "status", `Pushed branch ${j.branch} to GitHub.`);
    if (!this.settings().askBeforePullRequest) await this.openPr(this.get(j.id));
  }

  private async openPr(j: Job): Promise<void> {
    const files = await this.files(j.id);
    const body = [
      j.summary,
      "",
      "## Plan",
      ...j.plan.map((p) => `- ${p.step}`),
      "",
      "## Files changed",
      ...files.map((f) => `- \`${f.file}\` (+${f.added} -${f.removed})`),
      ...(j.warning ? ["", `> ${j.warning}`] : []),
      "",
      "Made by the AI Assistant coding team.",
    ].join("\n");
    let url: string;
    try {
      url = await this.github.openPullRequest(j.workdir, { branch: j.branch, base: j.baseBranch, title: j.title, body });
    } catch (e) {
      this.addLog(j.id, "team", "error", (e as Error).message);
      throw e;
    }
    this.update(j.id, { status: "done", prUrl: url });
    this.addLog(j.id, "team", "status", `Opened pull request ${url}`);
    this.app.alert("Pull request opened", `${j.title}: ${url}`);
  }

  // --- one agent's turn -------------------------------------------------------------------------

  private async agent(j: Job, role: Role, system: string, task: string, tools: AgentTool[], maxSteps: number): Promise<any> {
    const a = this.app;
    const key = await a.secrets.get("openrouter_api_key");
    if (!key) throw new Error("Connect OpenRouter in Settings > Connectors so the team can think.");
    const llm = a.llmFactory(key, { scrub: false });
    const models = a.settings.get().models;
    const model = { lead: models.codingLead, coder: models.coding, tester: models.codingTester, reviewer: models.codingReviewer }[role];
    const defs: ToolDef[] = tools.map((t) => ({ type: "function", function: t.def }));
    const messages: ChatMessage[] = [{ role: "system", content: system }, { role: "user", content: task }];
    const signal = this.controllers.get(j.id)?.signal;
    this.addLog(j.id, role, "status", `${ROLE_NAMES[role]} started.`);
    for (let step = 0; step < maxSteps; step++) {
      if (signal?.aborted) throw new Stopped("Cancelled.");
      await this.checkBudget(j.id);
      const res = await llm.complete({ model, messages, tools: defs, maxTokens: 8192, signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(300_000)]) : undefined });
      a.spending.record(res.model, `agents:${role}`, res.usage);
      a.db.run("UPDATE agent_jobs SET cost_usd=cost_usd+?, updated_at=? WHERE id=?", res.usage.cost ?? 0, nowIso(), j.id);
      this.changed(j.id);
      messages.push(res.message);
      if (res.message.content?.trim()) this.addLog(j.id, role, "say", res.message.content.trim());
      const calls = res.message.tool_calls ?? [];
      if (!calls.length) {
        const fin = tools.find((t) => t.finish)!.def.name;
        messages.push({ role: "user", content: `When you're done, call ${fin}. If you need the owner, call ask_owner.` });
        continue;
      }
      for (const call of calls) {
        const tool = tools.find((t) => t.def.name === call.function.name);
        let args: any = {};
        try { args = call.function.arguments ? JSON.parse(call.function.arguments) : {}; } catch { /* reported below */ }
        if (tool?.finish) return args;
        let out: string;
        if (!tool) out = `Error: unknown tool ${call.function.name}`;
        else {
          try { out = await tool.run(args); } catch (e) {
            if (e instanceof Stopped) throw e;
            out = `Error: ${(e as Error).message}`;
          }
        }
        messages.push({ role: "tool", tool_call_id: call.id, content: out.length > 30_000 ? out.slice(0, 30_000) + "\n...(cut)" : out });
      }
    }
    throw new Error(`The ${ROLE_NAMES[role]} ran out of steps without finishing. Resume to let it try again, or ask for something smaller.`);
  }

  private async checkBudget(id: number): Promise<void> {
    this.app.spending.check(); // throws once the monthly cap is reached
    const j = this.get(id);
    if (j.costUsd < j.budgetUsd) return;
    const add = this.settings().jobBudgetUsd;
    const a = await this.ask(id, {
      kind: "budget", role: "team",
      text: `This job has used its $${j.budgetUsd.toFixed(2)} limit. Give it $${add.toFixed(2)} more?`,
      options: [`Add $${add.toFixed(2)} and keep going`, "Stop here"],
    });
    if (a.choice === "Stop here") throw new Stopped(`Stopped at its $${j.budgetUsd.toFixed(2)} spending limit.`);
    this.update(id, { budgetUsd: j.budgetUsd + add });
  }

  /** Pause the job until you answer on the Agents tab. */
  private async ask(id: number, p: Pending): Promise<Answer> {
    const j = this.update(id, { status: "waiting", pending: p });
    this.addLog(id, p.role, "ask", p.text + (p.detail ? `\n${p.detail}` : ""));
    this.app.alert(`Coding team: ${p.kind === "question" ? "a question" : "needs your OK"}`, `${j.title}: ${p.text}`);
    const a = await new Promise<Answer>((r) => this.waiters.set(id, r));
    if (a.choice === "__cancel") throw new Stopped("Cancelled.");
    return a;
  }

  // --- tools ------------------------------------------------------------------------------------

  private inside(j: Job, p: string): string {
    const abs = resolve(j.workdir, String(p ?? "."));
    const rel = relative(j.workdir, abs);
    if (rel.startsWith("..") || isAbsolute(rel)) throw new Error(`${p} is outside the project.`);
    if (rel === ".git" || rel.startsWith(".git/")) throw new Error("Leave the .git folder alone.");
    return abs;
  }

  private tools(job: Job, role: Role): AgentTool[] {
    const j = () => this.get(job.id);
    const str = (description: string) => ({ type: "string", description });
    const read: AgentTool[] = [
      {
        def: { name: "list_files", description: "List the project's files (respects .gitignore).", parameters: { type: "object", properties: { path: str("Optional folder inside the project") } } },
        run: async ({ path }) => {
          const r = await run("git", ["ls-files", "--cached", "--others", "--exclude-standard", "--", path || "."], { cwd: j().workdir });
          const lines = r.output.split("\n").filter(Boolean);
          return lines.length > 500 ? `${lines.slice(0, 500).join("\n")}\n...and ${lines.length - 500} more` : lines.join("\n") || "(no files)";
        },
      },
      {
        def: { name: "read_file", description: `Read a file with line numbers (up to ${MAX_FILE_LINES} lines at a time).`, parameters: { type: "object", properties: { path: str("Path inside the project"), start_line: { type: "integer" }, end_line: { type: "integer" } }, required: ["path"] } },
        run: async ({ path, start_line, end_line }) => {
          const lines = readFileSync(this.inside(j(), path), "utf8").split("\n");
          const from = Math.max(1, Number(start_line) || 1);
          const to = Math.min(lines.length, Number(end_line) || from + MAX_FILE_LINES - 1, from + MAX_FILE_LINES - 1);
          const body = lines.slice(from - 1, to).map((l, i) => `${from + i}\t${l}`).join("\n");
          return to < lines.length ? `${body}\n...(${lines.length} lines in all; read more with start_line=${to + 1})` : body;
        },
      },
      {
        def: { name: "search_code", description: "Search the project's files with a regular expression (git grep).", parameters: { type: "object", properties: { pattern: str("Extended regular expression"), path: str("Optional folder") }, required: ["pattern"] } },
        run: async ({ pattern, path }) => {
          const r = await run("git", ["grep", "-n", "-I", "-E", "--untracked", "-e", String(pattern), "--", path || "."], { cwd: j().workdir });
          const lines = r.output.split("\n").filter(Boolean);
          return lines.length ? lines.slice(0, 150).join("\n") + (lines.length > 150 ? `\n...and ${lines.length - 150} more` : "") : "No matches.";
        },
      },
    ];
    const askOwner: AgentTool = {
      def: { name: "ask_owner", description: "Ask the project owner a question and wait for the answer. They don't read code: ask in plain words, offer 2-4 choices and say which you recommend. Only ask when a choice changes what they get.", parameters: { type: "object", properties: { question: str("The question, in plain words"), options: { type: "array", items: { type: "string" }, description: "2-4 short choices, recommended first" } }, required: ["question"] } },
      run: async ({ question, options }) => {
        const opts = (Array.isArray(options) ? options : []).map(String).slice(0, 4);
        const a = await this.ask(job.id, { kind: "question", role, text: String(question), options: opts, allowText: true });
        return `The owner answered: ${a.text || a.choice}`;
      },
    };
    const runCmd: AgentTool = {
      def: { name: "run_command", description: "Run a shell command in the project folder (bash). Use it to run tests, builds, linters and installs. Can't push, use sudo, or reach outside the project.", parameters: { type: "object", properties: { command: str("The command"), timeout_minutes: { type: "number", description: "Default 10" } }, required: ["command"] } },
      run: async ({ command, timeout_minutes }) => {
        const cmd = String(command);
        const cur = j();
        const v = checkCommand(cmd, { workdir: cur.workdir, mode: this.settings().commands as CommandMode, sandboxed: sandboxAvailable() });
        if (!v.allow) {
          this.addLog(job.id, role, "blocked", `${cmd}\n${v.reason}`);
          return `Not allowed: ${v.reason}`;
        }
        if (v.ask) {
          const a = await this.ask(job.id, { kind: "command", role, text: v.ask, detail: cmd, options: ["Run it", "Don't run it"], allowText: true });
          if (a.choice !== "Run it") return `The owner said not to run that.${a.text ? ` They said: ${a.text}` : ""} Find another way, or ask_owner.`;
        }
        this.addLog(job.id, role, "command", cmd);
        const minutes = Math.min(30, Math.max(1, Number(timeout_minutes) || 10));
        const r = await runCommand(cmd, cur.workdir, { timeoutMs: minutes * 60_000, signal: this.controllers.get(job.id)?.signal });
        const tail = r.output.length > 12_000 ? `...(start cut)\n${r.output.slice(-12_000)}` : r.output;
        this.addLog(job.id, role, "output", `exit ${r.code}${r.timedOut ? " (timed out)" : ""}\n${tail.slice(-3000)}`);
        return `exit code ${r.code}${r.timedOut ? ` (stopped after ${minutes} min)` : ""}\n${tail}`;
      },
    };
    const write: AgentTool[] = [
      {
        def: { name: "write_file", description: "Create or replace a whole file.", parameters: { type: "object", properties: { path: str("Path inside the project"), content: str("The full file content") }, required: ["path", "content"] } },
        run: async ({ path, content }) => {
          const abs = this.inside(j(), path);
          mkdirSync(dirname(abs), { recursive: true });
          writeFileSync(abs, String(content));
          this.addLog(job.id, role, "edit", `Wrote ${path}`);
          return `Wrote ${path} (${String(content).split("\n").length} lines).`;
        },
      },
      {
        def: { name: "edit_file", description: "Replace one exact piece of text in a file. old_text must appear exactly once; include enough surrounding lines to make it unique.", parameters: { type: "object", properties: { path: str("Path inside the project"), old_text: str("Exact text to replace"), new_text: str("Replacement") }, required: ["path", "old_text", "new_text"] } },
        run: async ({ path, old_text, new_text }) => {
          const abs = this.inside(j(), path);
          const text = readFileSync(abs, "utf8");
          const count = text.split(String(old_text)).length - 1;
          if (count !== 1) return `Error: old_text appears ${count} times in ${path}. ${count ? "Include more surrounding lines." : "Read the file again and copy the text exactly."}`;
          writeFileSync(abs, text.replace(String(old_text), () => String(new_text)));
          this.addLog(job.id, role, "edit", `Edited ${path}`);
          return `Edited ${path}.`;
        },
      },
    ];
    const finish: Record<Role, AgentTool> = {
      lead: { finish: true, run: async () => "", def: { name: "submit_plan", description: "Hand the plan to the Coder. Call once, when you understand the project and the request.", parameters: { type: "object", properties: {
        title: str("Short title for the job, like a pull request title"),
        summary: str("Two or three plain sentences for the owner: what will change and why. No code words."),
        steps: { type: "array", items: { type: "string" }, description: "Ordered steps for the Coder, specific about files and behavior" },
        test_command: str("How to run the project's tests or checks, if you found it"),
      }, required: ["title", "summary", "steps"] } } },
      coder: { finish: true, run: async () => "", def: { name: "finish", description: "Say you're done with this round.", parameters: { type: "object", properties: { summary: str("What you changed, in one or two plain sentences") }, required: ["summary"] } } },
      tester: { finish: true, run: async () => "", def: { name: "report_tests", description: "Report whether the project's checks pass.", parameters: { type: "object", properties: { passed: { type: "boolean" }, details: str("Which commands you ran and, if anything failed, the exact errors") }, required: ["passed", "details"] } } },
      reviewer: { finish: true, run: async () => "", def: { name: "submit_review", description: "Approve the change or send it back.", parameters: { type: "object", properties: {
        approved: { type: "boolean" },
        problems: str("If not approved: each problem, where it is, and how to fix it"),
        summary_for_owner: str("If approved: what changed, in plain language for someone who doesn't read code. 2-5 short sentences."),
      }, required: ["approved"] } } },
    };
    const byRole: Record<Role, AgentTool[]> = {
      lead: [...read, runCmd, askOwner],
      coder: [...read, ...write, runCmd, askOwner],
      tester: [...read, runCmd],
      reviewer: [...read, runCmd],
    };
    return [...byRole[role], finish[role]];
  }

  // --- prompts ----------------------------------------------------------------------------------

  /** The project's own notes for AI helpers and contributors, if it has any. */
  private projectNotes(j: Job): string {
    const out: string[] = [];
    for (const f of ["CLAUDE.md", "AGENTS.md", ".github/copilot-instructions.md", "CONTRIBUTING.md", "README.md"]) {
      const p = join(j.workdir, f);
      if (existsSync(p)) out.push(`### ${f}\n${readFileSync(p, "utf8").slice(0, 5000)}`);
      if (out.join("").length > 12_000) break;
    }
    return out.length ? `## The project's own notes (follow them)\n${out.join("\n\n")}` : "";
  }

  private common(j: Job): string {
    return [
      `You are part of a small coding team working on the project "${j.projectName}", on your own branch in a scratch copy of it. Any language or framework is fine: match what the project already uses.`,
      `The owner doesn't read code. Anything you say to them is plain language with no jargon.`,
      `Rules: never push, never use sudo, never touch files outside the project. Use tools rather than describing what you would do. Keep changes as small as the request allows. Don't add secrets or personal details to files.`,
      `Sandbox: ${sandboxAvailable() ? "commands run in a sandbox where only the project folder, /tmp and tool caches are writable" : "no sandbox on this computer, so stay inside the project folder"}. The network works for installs.`,
      this.projectNotes(j),
    ].filter(Boolean).join("\n\n");
  }
  private planText(j: Job): string {
    return `## The request\n${j.request}\n\n## The plan\n${j.planSummary}\n${j.plan.map((p, i) => `${i + 1}. ${p.step}`).join("\n")}`;
  }
  private leadPrompt(j: Job): string {
    return `${this.common(j)}\n\n## Your role: Lead\nUnderstand the request and the project (list, read and search files; run read-only commands if useful), then call submit_plan with clear steps for the Coder, including where tests belong and how to run them. If the request is ambiguous in a way that changes what the owner gets, ask_owner once with choices and a recommendation. Don't write code yourself.`;
  }
  private coderPrompt(j: Job): string {
    return `${this.common(j)}\n\n${this.planText(j)}\n\n## Your role: Coder\nCarry out the plan with write_file and edit_file. Read a file before editing it. Add or update tests for what you change. Run the build or tests yourself before calling finish. Install packages only if the plan needs them.`;
  }
  private testerPrompt(j: Job): string {
    return `${this.common(j)}\n\n${this.planText(j)}\n\n## Your role: Tester\nFind out how this project is checked (package.json scripts, Makefile, pytest, cargo test, go test, the README) and run its tests, type checks and build. Install dependencies first if they're missing. Don't change files. Call report_tests with passed=false and the exact errors if anything fails; if the project has no checks at all, say so and pass.`;
  }
  private reviewerPrompt(j: Job): string {
    return `${this.common(j)}\n\n${this.planText(j)}\n\n## Your role: Reviewer\nCheck the change against the request and plan: correctness, missed cases, tests for new behavior, anything risky (deleted data, secrets, personal details in files). Don't nitpick style. Approve if it does what was asked and nothing is broken; otherwise list each problem and how to fix it. Don't change files.`;
  }

  // --- storage and alerts -----------------------------------------------------------------------

  private update(id: number, patch: Partial<Omit<Job, "plan" | "pending">> & { plan?: PlanStep[]; pending?: Pending | null }): Job {
    const cols: Record<string, string> = {
      title: "title", project: "project", branch: "branch", baseBranch: "base_branch", workdir: "workdir", status: "status", phase: "phase",
      planSummary: "plan_summary", summary: "summary", round: "round", budgetUsd: "budget_usd", prUrl: "pr_url", repoUrl: "repo_url",
      error: "error", feedback: "feedback", warning: "warning", plan: "plan", pending: "pending",
    };
    const sets: string[] = [];
    const vals: unknown[] = [];
    for (const [k, v] of Object.entries(patch)) {
      const c = cols[k];
      if (!c) continue;
      sets.push(`${c}=?`);
      vals.push(k === "plan" ? JSON.stringify(v) : k === "pending" ? (v ? JSON.stringify(v) : null) : v);
    }
    if (sets.length) this.app.db.run(`UPDATE agent_jobs SET ${sets.join(", ")}, updated_at=? WHERE id=?`, ...vals, nowIso(), id);
    this.changed(id);
    return this.get(id);
  }

  private addLog(id: number, role: Role | "team", kind: string, text: string): void {
    this.app.db.run("INSERT INTO agent_log(job_id, at, role, kind, text) VALUES(?,?,?,?,?)", id, nowIso(), role, kind, text.slice(0, 6000));
    this.app.events.emit("agents-log", { id, role, kind, text: text.slice(0, 6000), at: nowIso() });
  }

  private changed(id: number): void {
    this.app.events.emit("agents", { id });
  }
}

type AgentTool = { def: ToolDef["function"]; run: (args: any) => Promise<string>; finish?: boolean };
