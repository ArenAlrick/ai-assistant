<script lang="ts">
	// All spaces, including archived ones (which stay searchable and can be restored).
	import { api } from '#lib/api.ts';
	import { app, refreshSpaces, spaceWhen, toast, type Space } from '#lib/state.svelte.ts';
	import SpaceDialog from '#lib/components/SpaceDialog.svelte';

	let all = $state<Space[]>([]);
	let q = $state('');
	let creating = $state(false);
	$effect(() => {
		app.spaces;
		api.get('/api/spaces?all=1').then((r) => (all = r));
	});
	const match = (s: Space) => !q.trim() || `${s.name} ${s.description}`.toLowerCase().includes(q.trim().toLowerCase());
	const active = $derived(all.filter((s) => !s.archived && match(s)));
	const archived = $derived(all.filter((s) => s.archived && match(s)));

	async function restore(s: Space) {
		await api.post(`/api/spaces/${s.slug}/archive`, { archived: false });
		await refreshSpaces();
		toast(`Restored "${s.name}"`);
	}
</script>

<div class="page stack narrow">
	<div class="row head">
		<h1>Spaces</h1>
		<button class="primary" onclick={() => (creating = true)}>+ New space</button>
	</div>
	<p class="small muted">A space keeps one thing together, like a party, a trip or a project: its own chat, lists and notes. Spaces with a date archive themselves a week after it.</p>
	<input type="search" placeholder="Search spaces" bind:value={q} aria-label="Search spaces" />
	<ul class="card list">
		{#each active as s (s.id)}
			<li><a href="/spaces/{s.slug}" class="row"><span class="dot" style:background={s.color}></span><strong>{s.name}</strong>{#if s.date}<span class="small muted">{spaceWhen(s.date)}</span>{/if}</a></li>
		{:else}
			<li class="muted">No spaces match.</li>
		{/each}
	</ul>
	{#if archived.length}
		<h2>Archived</h2>
		<ul class="card list">
			{#each archived as s (s.id)}
				<li class="row between">
					<a href="/spaces/{s.slug}" class="row"><span class="dot" style:background={s.color}></span>{s.name}{#if s.date}<span class="small muted">{spaceWhen(s.date)}</span>{/if}</a>
					<button class="ghost small" onclick={() => restore(s)}>Restore</button>
				</li>
			{/each}
		</ul>
	{/if}
</div>
{#if creating}<SpaceDialog onclose={() => (creating = false)} />{/if}

<style>
	.narrow { max-width: 720px; }
	.head { justify-content: space-between; }
	h1, h2 { margin: 0; }
	.list { list-style: none; margin: 0; padding: 0.25rem var(--pad); }
	.list li { padding: 0.55rem 0; border-bottom: 1px solid var(--border); }
	.list li:last-child { border-bottom: 0; }
	.list a { color: var(--text); text-decoration: none; gap: 0.6rem; }
	.list a:hover strong, .list a:hover { text-decoration: underline; }
	.between { justify-content: space-between; }
	.dot { width: 0.7rem; height: 0.7rem; border-radius: 3px; display: inline-block; }
</style>
