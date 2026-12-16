<script lang="ts">
	// The coding team: start jobs, follow them, answer questions, approve pushes and pull requests.
	import { onMount } from 'svelte';
	import { api } from '#lib/api.ts';
	import { app, toast } from '#lib/state.svelte.ts';
	import { markdown } from '#lib/markdown.ts';

	type Pending = { kind: string; role: string; text: string; detail?: string; options: string[]; allowText?: boolean };
	type Job = {
		id: number; title: string; request: string; project: string; projectName: string; branch: string; baseBranch: string;
		status: string; phase: string; plan: { step: string; done?: boolean }[]; planSummary: string; summary: string;
		pending: Pending | null; round: number; budgetUsd: number; costUsd: number; prUrl: string | null; repoUrl: string | null;
		error: string | null; warning: string | null; createdAt: string; updatedAt: string;
	};
	type LogLine = { at: string; role: string; kind: string; text: string };
	type Detail = { job: Job; log: LogLine[]; files: { file: string; added: number; removed: number }[] };

	let jobs = $state<Job[]>([]);
	let projects = $state<{ name: string; path: string }[]>([]);
	let status = $state<{ sandbox: boolean; folders: string[]; git: boolean; bash: boolean; platform: string; github: { signedIn: boolean; login: string | null; detail: string | null } } | null>(null);
	let selected = $state<number | 'new' | null>(null);
	let detail = $state<Detail | null>(null);
	let busy = $state(false);

	// New job form
	let project = $state('');
	let newName = $state('');
	let request = $state('');
	// Answers and change requests
	let reply = $state('');
	let changes = $state('');
	let showChanges = $state(false);

	const STATUS: Record<string, { label: string; tone: string }> = {
		queued: { label: 'In line', tone: '' },
		working: { label: 'Working', tone: 'accent' },
		waiting: { label: 'Needs you', tone: 'warm' },
		ready: { label: 'Ready for your OK', tone: 'warm' },
		pushed: { label: 'Pushed', tone: 'warm' },
		done: { label: 'Done', tone: 'accent' },
		failed: { label: 'Stopped', tone: '' },
		cancelled: { label: 'Cancelled', tone: '' },
		interrupted: { label: 'Paused by restart', tone: '' }
	};
	const ROLE: Record<string, string> = { lead: 'Lead', coder: 'Coder', tester: 'Tester', reviewer: 'Reviewer', team: 'Team' };

	async function loadList() {
		jobs = await api.get('/api/agents/jobs');
		if (selected === null) selected = jobs.length ? jobs[0].id : 'new';
	}
	async function loadDetail() {
		if (typeof selected !== 'number') return (detail = null);
		const id = selected;
		const d: Detail = await api.get(`/api/agents/jobs/${id}`);
		if (selected === id) detail = d;
	}
	onMount(async () => {
		[projects, status] = await Promise.all([api.get('/api/agents/projects'), api.get('/api/agents/status')]);
		if (!project && projects.length) project = projects[0].path;
	});
	let timer: ReturnType<typeof setTimeout> | null = null;
	$effect(() => {
		app.agentsVersion;
		selected;
		// Jobs send many small updates while they run: refresh at most a few times a second.
		if (timer) clearTimeout(timer);
		timer = setTimeout(() => {
			loadList();
			loadDetail();
		}, 250);
	});

	function pick(id: number | 'new') {
		selected = id;
		reply = '';
		changes = '';
		showChanges = false;
		detail = null;
	}

	async function act(path: string, body: unknown = {}, done?: string) {
		if (typeof selected !== 'number') return;
		busy = true;
		try {
			await api.post(`/api/agents/jobs/${selected}/${path}`, body);
			if (done) toast(done);
			reply = '';
			changes = '';
			showChanges = false;
		} catch (e) {
			toast((e as Error).message, undefined, 10000);
		} finally {
			busy = false;
			loadDetail();
			loadList();
		}
	}

	async function start() {
		busy = true;
		try {
			const body = project === '__new' ? { request, newProject: newName } : { request, project };
			const j: Job = await api.post('/api/agents/jobs', body);
			request = '';
			newName = '';
			toast(`Job started: ${j.title}`);
			await loadList();
			pick(j.id);
		} catch (e) {
			toast((e as Error).message, undefined, 10000);
		} finally {
			busy = false;
		}
	}

	/** Where the job is, for the step bar. */
	function stage(d: Detail): number {
		const j = d.job;
		if (j.status === 'done') return j.prUrl ? 6 : 5;
		if (j.status === 'pushed') return 5;
		if (j.status === 'ready') return 4;
		if (!j.phase || j.phase === 'plan') return 0;
		const last = [...d.log].reverse().find((l) => ['coder', 'tester', 'reviewer'].includes(l.role));
		return last?.role === 'reviewer' ? 3 : last?.role === 'tester' ? 2 : 1;
	}
	const STAGES = ['Plan', 'Code', 'Test', 'Review', 'Push', 'Pull request'];
	const time = (iso: string) => new Date(iso).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
	const day = (iso: string) => new Date(iso).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
</script>

<div class="page stack">
	<div class="row head">
		<h1>Agents</h1>
		<button class="primary" onclick={() => pick('new')}>+ New job</button>
	</div>
	<p class="small muted">
		A Lead plans the work, a Coder writes it, a Tester runs the checks and a Reviewer looks it over, in a separate copy of the project so your own files are never changed.
		Nothing is pushed and no pull request is opened until you say so.
		{#if status}
			<br />
			{#if status.github.signedIn}GitHub: signed in as {status.github.login}.{:else}<a href="/settings?section=connectors">Connect GitHub</a> so the team can push when you approve.{/if}
			{#if status.sandbox}Commands run in a sandbox.
			{:else if status.platform === 'linux'}No sandbox on this computer (install bubblewrap to add one), so commands that touch files outside the project ask you first.
			{:else}Commands that touch files outside the project ask you first.{/if}
		{/if}
	</p>
	{#if status && (!status.git || !status.bash)}
		<div class="card setup-git">
			<strong>The coding team needs Git.</strong>
			<p class="small">
				{#if status.platform === 'win32'}Install Git for Windows (it includes Git Bash, which the team runs commands in), then come back to this tab.
				{:else if status.platform === 'darwin'}Install Git (the Mac offers it the first time you need it, or download it), then come back to this tab.
				{:else}Install it with <code>sudo apt install git</code>, then come back to this tab.{/if}
			</p>
			{#if status.platform !== 'linux'}<a class="btn" href="https://git-scm.com/downloads" target="_blank" rel="noopener">Download Git</a>{/if}
		</div>
	{/if}

	<div class="layout">
		<aside class="card jobs" aria-label="Coding jobs">
			{#each jobs as j (j.id)}
				<button class="job" class:on={selected === j.id} onclick={() => pick(j.id)}>
					<span class="title">{j.title}</span>
					<span class="row small muted"><span>{j.projectName}</span><span class="chip {STATUS[j.status]?.tone}">{STATUS[j.status]?.label ?? j.status}</span></span>
				</button>
			{:else}
				<p class="muted small pad">No jobs yet.</p>
			{/each}
		</aside>

		<section class="main stack">
			{#if selected === 'new'}
				<div class="card stack">
					<h2>New job</h2>
					<div>
						<label for="proj">Project</label>
						<select id="proj" bind:value={project}>
							{#each projects as p}<option value={p.path}>{p.name} ({p.path})</option>{/each}
							<option value="__new">A new project…</option>
						</select>
						{#if !projects.length}<p class="small muted">No projects found in {status?.folders.join(', ')}. Add folders in <a href="/settings?section=agents">Settings &gt; Coding agents</a>.</p>{/if}
					</div>
					{#if project === '__new'}
						<div>
							<label for="newname">New project name</label>
							<input id="newname" bind:value={newName} placeholder="e.g. Recipe scaler" />
							<p class="small muted">Made in {status?.folders[0]}. It goes on GitHub (as a private repo) only when you approve the first push.</p>
						</div>
					{/if}
					<div>
						<label for="req">What should the team do?</label>
						<textarea id="req" rows="6" bind:value={request} placeholder="Describe it like you would to a person: what you want, and anything it must or mustn't do."></textarea>
					</div>
					<div class="row">
						<button class="primary" disabled={busy || !request.trim() || (project === '__new' ? !newName.trim() : !project)} onclick={start}>Start</button>
						<span class="small muted">Limit ${app.settings?.agents.jobBudgetUsd.toFixed(2)} per job · ${app.usage?.costUsd.toFixed(2) ?? '0.00'} of ${app.usage?.capUsd ?? 25} used this month</span>
					</div>
				</div>
			{:else if detail}
				{@const j = detail.job}
				<div class="card stack">
					<div class="row head">
						<div>
							<h2>{j.title}</h2>
							<p class="small muted">{j.projectName}{j.branch ? ` · branch ${j.branch}` : ''} · started {day(j.createdAt)} {time(j.createdAt)}</p>
						</div>
						<span class="chip {STATUS[j.status]?.tone}">{STATUS[j.status]?.label ?? j.status}</span>
					</div>
					<ol class="stages" aria-label="Progress">
						{#each STAGES as s, i}
							<li class:done={i < stage(detail)} class:now={i === stage(detail) && !['done', 'failed', 'cancelled'].includes(j.status)}>{s}</li>
						{/each}
					</ol>
					<p class="small muted">Spent ${j.costUsd.toFixed(2)} of ${j.budgetUsd.toFixed(2)}{j.round > 1 ? ` · ${j.round} rounds` : ''}</p>

					{#if j.pending}
						<div class="ask stack">
							<strong>{ROLE[j.pending.role] ?? 'Team'}: {j.pending.text}</strong>
							{#if j.pending.detail}<pre>{j.pending.detail}</pre>{/if}
							<div class="row">
								{#each j.pending.options as o, i}
									<button class:primary={i === 0} disabled={busy} onclick={() => act('answer', { choice: o })}>{o}</button>
								{/each}
							</div>
							{#if j.pending.allowText || !j.pending.options.length}
								<div class="row">
									<input class="grow" bind:value={reply} placeholder={j.pending.options.length ? 'Or type your own answer' : 'Your answer'} onkeydown={(e) => e.key === 'Enter' && reply.trim() && act('answer', { choice: reply, text: reply })} />
									<button disabled={busy || !reply.trim()} onclick={() => act('answer', { choice: reply, text: reply })}>Send</button>
								</div>
							{/if}
						</div>
					{/if}

					{#if j.status === 'ready' || j.status === 'pushed' || j.status === 'done'}
						<div class="stack">
							{#if j.summary}<div class="md">{@html markdown(j.summary)}</div>{/if}
							{#if j.warning}<p class="warn">{j.warning}</p>{/if}
							{#if detail.files.length}
								<details>
									<summary class="small">{detail.files.length} {detail.files.length === 1 ? 'file' : 'files'} changed</summary>
									<ul class="files small">
										{#each detail.files as f}<li><code>{f.file}</code> <span class="muted">+{f.added} −{f.removed}</span></li>{/each}
									</ul>
								</details>
							{/if}
							{#if j.prUrl}<p><a href={j.prUrl} target="_blank" rel="noreferrer">Open the pull request on GitHub</a></p>{/if}
						</div>
					{/if}

					{#if j.status === 'ready'}
						<div class="row">
							<button class="primary" disabled={busy} onclick={() => act('push', {}, 'Pushed to GitHub.')}>Approve push</button>
							<button disabled={busy} onclick={() => (showChanges = !showChanges)}>Ask for changes</button>
							<button disabled={busy} onclick={() => act('keep-local', {}, `Kept on this computer, on branch ${j.branch}.`)}>Keep it on this computer</button>
							<button class="danger" disabled={busy} onclick={() => act('discard', {}, 'Discarded.')}>Discard</button>
						</div>
						<p class="small muted">Pushing sends branch {j.branch} to GitHub. If the project isn't on GitHub yet, it first makes a private repo for it.</p>
					{:else if j.status === 'pushed'}
						<div class="row">
							<button class="primary" disabled={busy} onclick={() => act('pull-request', {}, 'Pull request opened.')}>Open pull request</button>
							<button disabled={busy} onclick={() => (showChanges = !showChanges)}>Ask for changes</button>
							<button disabled={busy} onclick={() => act('keep-local', {}, 'Finished without a pull request.')}>Finish without one</button>
						</div>
					{:else if j.status === 'done' && j.prUrl}
						<div class="row"><button disabled={busy} onclick={() => (showChanges = !showChanges)}>Ask for more changes</button></div>
					{:else if ['queued', 'working', 'waiting'].includes(j.status)}
						<div class="row"><button class="danger" disabled={busy} onclick={() => act('cancel', {}, 'Cancelled.')}>Cancel job</button></div>
					{:else if ['failed', 'interrupted', 'cancelled'].includes(j.status)}
						{#if j.error}<p class="warn">{j.error}</p>{/if}
						<div class="row">
							<button class="primary" disabled={busy} onclick={() => act('resume', {}, 'Resumed.')}>Resume</button>
							<button class="danger" disabled={busy} onclick={() => act('discard', {}, 'Discarded.')}>Discard</button>
						</div>
					{/if}

					{#if showChanges}
						<div class="stack">
							<label for="changes">What should change?</label>
							<textarea id="changes" rows="3" bind:value={changes}></textarea>
							<div class="row"><button class="primary" disabled={busy || !changes.trim()} onclick={() => act('changes', { text: changes }, 'Sent back to the team.')}>Send to the team</button></div>
							{#if j.status !== 'ready'}<p class="small muted">The team adds the changes to the same branch; you'll approve the push again.</p>{/if}
						</div>
					{/if}
				</div>

				{#if j.plan.length}
					<div class="card stack">
						<h3>Plan</h3>
						{#if j.planSummary}<p>{j.planSummary}</p>{/if}
						<ol class="plan">
							{#each j.plan as p}<li class:done={p.done}>{p.step}</li>{/each}
						</ol>
						<details><summary class="small muted">Your request</summary><p class="small">{j.request}</p></details>
					</div>
				{/if}

				<details class="card" open={['working', 'waiting'].includes(j.status)}>
					<summary><strong>Activity</strong> <span class="small muted">({detail.log.length})</span></summary>
					<ul class="log">
						{#each detail.log as l}
							<li class={l.kind}>
								<span class="who">{ROLE[l.role] ?? l.role}</span>
								<span class="when small muted">{time(l.at)}</span>
								{#if l.kind === 'command'}<code>$ {l.text}</code>
								{:else if l.kind === 'output'}<pre>{l.text}</pre>
								{:else}<span class="text">{l.text}</span>{/if}
							</li>
						{/each}
					</ul>
				</details>
			{:else}
				<div class="card empty">Pick a job, or start a new one.</div>
			{/if}
		</section>
	</div>
</div>

<style>
	.setup-git { margin: 0.5rem 0 1rem; display: grid; gap: 0.4rem; justify-items: start; }
	.setup-git p { margin: 0; }
	.head { justify-content: space-between; align-items: flex-start; }
	.layout { display: grid; grid-template-columns: 280px 1fr; gap: var(--gap); align-items: start; }
	@media (max-width: 760px) { .layout { grid-template-columns: 1fr; } }
	.jobs { display: flex; flex-direction: column; gap: 0.25rem; padding: 0.4rem; max-height: 70vh; overflow: auto; }
	.job { display: flex; flex-direction: column; align-items: flex-start; gap: 0.2rem; text-align: left; background: transparent; border-color: transparent; padding: 0.5rem 0.6rem; }
	.job.on { background: var(--accent-soft); }
	.job .title { font-weight: 600; }
	.pad { padding: 0.75rem; }
	.main { min-width: 0; }
	h2, h3 { margin: 0; }
	.stages { display: flex; flex-wrap: wrap; gap: 0.35rem; list-style: none; padding: 0; margin: 0; }
	.stages li { font-size: 0.8rem; padding: 0.15rem 0.6rem; border-radius: 999px; border: 1px solid var(--border, currentColor); opacity: 0.55; }
	.stages li.done { opacity: 1; background: var(--accent-soft); border-color: transparent; }
	.stages li.now { opacity: 1; font-weight: 700; border-color: var(--accent); }
	.ask { background: var(--warm-soft); border-radius: 0.6rem; padding: 0.8rem; }
	.grow { flex: 1; min-width: 12rem; }
	pre { white-space: pre-wrap; word-break: break-word; font-size: 0.8rem; max-height: 16rem; overflow: auto; margin: 0; padding: 0.5rem; background: var(--bg, transparent); border-radius: 0.4rem; }
	.warn { color: var(--danger); }
	.files { margin: 0.4rem 0 0; padding-left: 1.2rem; }
	.plan li.done { color: var(--muted); }
	.log { list-style: none; padding: 0; margin: 0.6rem 0 0; display: flex; flex-direction: column; gap: 0.45rem; max-height: 60vh; overflow: auto; }
	.log li { display: grid; grid-template-columns: 5.5rem 1fr; gap: 0 0.5rem; }
	.log .who { font-weight: 600; font-size: 0.85rem; }
	.log .when { grid-column: 1; grid-row: 2; }
	.log li > :last-child { grid-column: 2; grid-row: 1 / span 2; white-space: pre-wrap; word-break: break-word; }
	.log li.blocked .text, .log li.error .text { color: var(--danger); }
	.log li.you .text { font-style: italic; }
</style>
