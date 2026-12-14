<script lang="ts">
	import { onMount } from 'svelte';
	import { goto } from '$app/navigation';
	import { api } from '#lib/api.ts';
	import { app, toast } from '#lib/state.svelte.ts';

	type Plan = { status: string; notes: string; checklist: { text: string; done: boolean }[]; budget: string };
	type Occ = { key: string; name: string; kind: string; date: { y: number; m: number; d: number }; daysLeft: number; detail: string; planningHint: string; plan: Plan; space: string | null };

	let occasions = $state<Occ[]>([]);
	let open = $state<string | null>(null);
	let newTask = $state('');
	let filter = $state<'soon' | 'all'>('soon');

	async function load() {
		occasions = await api.get('/api/occasions');
	}
	onMount(load);
	$effect(() => {
		app.plansVersion;
		load();
	});

	const shown = $derived(filter === 'soon' ? occasions.filter((o) => o.daysLeft <= 90) : occasions);
	const statusLabel: Record<string, string> = { not_started: 'Not started', planning: 'Planning', ready: 'Ready', skipped: 'Skipped' };

	async function save(o: Occ, patch: Partial<Plan>) {
		o.plan = { ...o.plan, ...patch };
		const r = await api.post(`/api/plans/${encodeURIComponent(o.key)}/${o.date.y}`, patch);
		if (r.space) o.space = r.space.slug;
		return r;
	}
	function addTask(o: Occ) {
		if (!newTask.trim()) return;
		save(o, { checklist: [...o.plan.checklist, { text: newTask.trim(), done: false }] });
		newTask = '';
	}
	function toggle(o: Occ, i: number) {
		const checklist = o.plan.checklist.map((c, j) => (j === i ? { ...c, done: !c.done } : c));
		save(o, { checklist });
	}
	// Starting to plan gives the occasion its own space; planning happens in that space's chat.
	async function planInChat(o: Occ) {
		if (!o.space) {
			const r = await save(o, o.plan.status === 'not_started' || o.plan.status === 'skipped' ? { status: 'planning' } : {});
			if (r.space) toast(`Made a space for ${o.name}. Its lists and notes stay together there.`);
		}
		sessionStorage.setItem('draft', `Let's plan ${o.name}.`);
		goto(o.space ? `/spaces/${o.space}?tab=Chat` : '/');
	}
	const dateLabel = (d: Occ['date']) => new Date(d.y, d.m - 1, d.d).toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' });
</script>

<div class="page stack">
	<div class="row head">
		<h1>Plans</h1>
		<div class="row" role="group" aria-label="Filter">
			<button class:primary={filter === 'soon'} onclick={() => (filter = 'soon')}>Next 90 days</button>
			<button class:primary={filter === 'all'} onclick={() => (filter = 'all')}>Whole year</button>
		</div>
	</div>

	<div class="grid">
		{#each shown as o (o.key)}
			<article class="card plan" class:ready={o.plan.status === 'ready'}>
				<div class="row top">
					<span class="days" class:soon={o.daysLeft <= 14}>{o.daysLeft === 0 ? 'Today' : `${o.daysLeft} days`}</span>
					<select aria-label="Status for {o.name}" value={o.plan.status} onchange={(e) => save(o, { status: e.currentTarget.value })}>
						{#each Object.entries(statusLabel) as [v, l]}<option value={v}>{l}</option>{/each}
					</select>
				</div>
				<h2>{o.name}</h2>
				<p class="small muted">{dateLabel(o.date)}{o.detail ? ` · ${o.detail}` : ''}</p>
				{#if o.plan.notes}<p class="notes">{o.plan.notes}</p>{:else}<p class="small muted">Ideas: {o.planningHint}</p>{/if}
				{#if o.plan.checklist.length}
					<ul class="tasks">
						{#each o.plan.checklist as c, i}
							<li><label><input type="checkbox" checked={c.done} onchange={() => toggle(o, i)} /> <span class:done={c.done}>{c.text}</span></label></li>
						{/each}
					</ul>
				{/if}
				<div class="row">
					<button class="primary" onclick={() => planInChat(o)}>Plan in chat</button>
					<button onclick={() => (open = open === o.key ? null : o.key)}>{open === o.key ? 'Close' : 'Edit'}</button>
					{#if o.space}<a class="space-link small" href="/spaces/{o.space}">Open space →</a>{/if}
				</div>
				{#if open === o.key}
					<div class="stack edit">
						<label for="n-{o.key}">Notes</label>
						<textarea id="n-{o.key}" rows="4" value={o.plan.notes} onchange={(e) => save(o, { notes: e.currentTarget.value })}></textarea>
						<label for="b-{o.key}">Budget</label>
						<input id="b-{o.key}" value={o.plan.budget} onchange={(e) => save(o, { budget: e.currentTarget.value })} />
						<form class="row" onsubmit={(e) => { e.preventDefault(); addTask(o); }}>
							<input placeholder="Add a task" bind:value={newTask} aria-label="New task" />
							<button type="submit">Add</button>
						</form>
					</div>
				{/if}
			</article>
		{/each}
	</div>
</div>

<style>
	.head { justify-content: space-between; }
	.space-link { margin-left: auto; }
	.top { justify-content: space-between; }
	.top select { width: auto; }
	.plan h2 { margin: 0.4rem 0 0.1rem; }
	.plan.ready { border-left: 4px solid var(--ok); }
	.days { font-weight: 700; color: var(--muted); }
	.days.soon { color: var(--danger); }
	.notes { white-space: pre-wrap; }
	.tasks { list-style: none; padding: 0; margin: 0 0 0.6rem; }
	.tasks label { font-weight: 400; display: flex; gap: 0.5rem; align-items: center; }
	.tasks input { width: auto; }
	.done { text-decoration: line-through; color: var(--muted); }
	.edit { margin-top: 0.75rem; gap: 0.4rem; }
	.edit label { margin: 0.3rem 0 0; }
</style>
