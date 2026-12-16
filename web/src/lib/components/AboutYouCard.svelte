<script lang="ts">
	// "Get to know me": the onboarding interview's progress and sections. Chat sections open the
	// chat with "Let's do the <section> part"; Money and Health open a private form that saves on
	// this computer. `compact` (Today tab) shows progress and one Continue button, and can be hidden.
	import { goto } from '$app/navigation';
	import { api } from '#lib/api.ts';
	import { app, toast } from '#lib/state.svelte.ts';
	import AboutYouForm from '#lib/components/AboutYouForm.svelte';

	type Section = { id: string; title: string; blurb: string; mode: 'chat' | 'form'; optional?: boolean; status: 'todo' | 'done' | 'skipped'; enabled: boolean; questions?: any[]; answers?: Record<string, string> };
	type View = { sections: Section[]; done: number; total: number; healthOn: boolean; hidden: boolean; complete: boolean };
	let { compact = false }: { compact?: boolean } = $props();

	let v = $state<View | null>(null);
	let form = $state<Section | null>(null);

	async function load() {
		v = await api.get('/api/about-you');
	}
	$effect(() => {
		app.memoryVersion;
		load();
	});

	const nextUp = $derived(v?.sections.find((s) => s.enabled && s.status === 'todo') ?? null);
	const percent = $derived(v && v.total ? Math.round((v.done / v.total) * 100) : 0);

	function start(s: Section) {
		if (s.mode === 'form') {
			form = s;
			return;
		}
		sessionStorage.setItem('send', `Let's do the ${s.title} part of the Get to know me interview.`);
		goto('/');
	}
	async function setStatus(s: Section, status: 'todo' | 'skipped') {
		v = await api.post(`/api/about-you/${s.id}/status`, { status });
		if (status === 'skipped') toast(`Skipped ${s.title}. You can start it any time from the Memory tab.`, async () => { v = await api.post(`/api/about-you/${s.id}/status`, { status: 'todo' }); });
	}
	async function setHealth(on: boolean) {
		v = await api.post('/api/about-you/health', { on });
	}
	async function hide() {
		v = await api.post('/api/about-you/hidden', { hidden: true });
		toast('Hidden from Today. It stays on the Memory tab.', async () => { v = await api.post('/api/about-you/hidden', { hidden: false }); });
	}
	const label = { todo: 'To do', done: 'Done', skipped: 'Skipped' };
</script>

{#if v && !(compact && (v.complete || v.hidden))}
	<section class="card stack about" aria-labelledby="about-title">
		<div class="row top">
			<div>
				<h2 id="about-title">Get to know me</h2>
				<p class="small muted">
					{#if v.done === 0}
						A few short conversations so I know you and your family: work, hobbies, goals, home, and more. Skip anything you like.
					{:else if v.complete}
						All done. I'll check in every six months to see what's changed. Redo any part whenever you like.
					{:else}
						{v.done} of {v.total} parts done.
					{/if}
				</p>
			</div>
			{#if compact}
				<div class="row">
					<button class="ghost small" onclick={hide}>Hide</button>
					{#if nextUp}<button class="primary" onclick={() => start(nextUp)}>{v.done ? 'Continue' : 'Start'}: {nextUp.title}</button>{/if}
				</div>
			{/if}
		</div>
		<div class="bar" role="progressbar" aria-label="Interview progress" aria-valuenow={percent} aria-valuemin="0" aria-valuemax="100"><span style="width: {percent}%"></span></div>

		{#if !compact}
			<ul class="sections">
				{#each v.sections as s (s.id)}
					<li class:off={!s.enabled}>
						<div class="what">
							<strong>{s.title}</strong>
							{#if s.mode === 'form'}<span class="chip small" title="Answered here and saved on this computer. Never asked in chat.">🔒 private form</span>{/if}
							{#if s.enabled}<span class="chip small" class:accent={s.status === 'done'}>{label[s.status]}</span>{/if}
							<p class="small muted">{s.blurb}</p>
						</div>
						<div class="row acts">
							{#if s.optional}
								<label class="small switch"><input type="checkbox" checked={s.enabled} onchange={(e) => setHealth(e.currentTarget.checked)} /> Include</label>
							{/if}
							{#if s.enabled}
								{#if s.status === 'todo'}
									<button class="ghost small" onclick={() => setStatus(s, 'skipped')}>Skip</button>
									<button class="primary small" onclick={() => start(s)}>Start</button>
								{:else}
									<button class="small" onclick={() => start(s)}>{s.mode === 'form' ? 'Edit' : 'Redo'}</button>
								{/if}
							{/if}
						</div>
					</li>
				{/each}
			</ul>
		{/if}
	</section>
{/if}

{#if form}<AboutYouForm section={form} onclose={() => { form = null; load(); }} />{/if}

<style>
	.about h2 { margin: 0; }
	.about p { margin: 0.2rem 0 0; }
	.top { justify-content: space-between; align-items: flex-start; flex-wrap: wrap; gap: 0.6rem; }
	.bar { height: 0.45rem; border-radius: 999px; background: var(--border); overflow: hidden; }
	.bar span { display: block; height: 100%; background: var(--accent); transition: width 0.3s; }
	.sections { list-style: none; margin: 0; padding: 0; }
	.sections li { display: flex; gap: 0.8rem; justify-content: space-between; align-items: center; padding: 0.55rem 0; border-top: 1px solid var(--border); }
	.sections li.off .what { opacity: 0.6; }
	.what { flex: 1; min-width: 0; }
	.what .chip { margin-left: 0.35rem; }
	.acts { flex-wrap: nowrap; }
	.switch { display: flex; gap: 0.3rem; align-items: center; white-space: nowrap; }
	@media (max-width: 640px) {
		.sections li { flex-direction: column; align-items: stretch; }
		.acts { justify-content: flex-end; }
	}
</style>
