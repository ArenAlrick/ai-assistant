<script lang="ts">
	// Every list in one place, grouped by space. Opening this tab pulls the latest from Skylight
	// (the only time it pulls, besides adding items).
	import { onMount } from 'svelte';
	import { api } from '#lib/api.ts';
	import { app, type ListInfo, type Space } from '#lib/state.svelte.ts';
	import ListCard from '#lib/components/ListCard.svelte';
	import NewListDialog from '#lib/components/NewListDialog.svelte';

	let groups = $state<{ space: Space; lists: ListInfo[] }[]>([]);
	let syncing = $state(false);
	let newList = $state(false);
	const skylight = $derived(app.connectors.find((c) => c.id === 'skylight')?.connected);

	async function load() {
		groups = await api.get('/api/lists');
	}
	async function sync() {
		syncing = true;
		try {
			const r = await api.post('/api/lists/sync-all');
			if (r.connected) app.grocerySync = { ok: r.ok, at: r.at, error: r.error };
		} catch {
			/* the notice below covers it */
		} finally {
			syncing = false;
		}
		load();
	}
	onMount(sync);
	$effect(() => {
		app.listsVersion;
		app.spaces;
		load();
	});
	const shown = $derived(groups.filter((g) => g.lists.length || g.space.id === 1));
</script>

<div class="page stack">
	<div class="row head">
		<h1>Lists</h1>
		<button class="primary" onclick={() => (newList = true)}>+ New list</button>
	</div>
	{#if skylight && app.grocerySync && !app.grocerySync.ok}
		<div class="notice" role="status">
			<strong>Skylight sync paused.</strong> {app.grocerySync.error} Your lists still work here.
			<button class="ghost small" onclick={sync} disabled={syncing}>{syncing ? 'Trying…' : 'Try again'}</button>
		</div>
	{:else if skylight}
		<p class="small muted">Every list in one place, grouped by space. {syncing ? 'Syncing with Skylight…' : 'Grocery syncs with Skylight; other lists only if you switch it on in their ⋯ menu.'}</p>
	{:else}
		<p class="small muted">Every list in one place, grouped by space. <a href="/settings?section=connectors">Connect Skylight</a> to share the Grocery list with the family's Skylight.</p>
	{/if}

	{#each shown as g (g.space.id)}
		<section class="stack">
			<h2 class="row space-name">
				{#if g.space.id !== 1}<span class="dot" style:background={g.space.color}></span>{/if}
				{#if g.space.id === 1}{g.space.name}{:else}<a href="/spaces/{g.space.slug}">{g.space.name}</a>{/if}
			</h2>
			<div class="grid">
				{#each g.lists as l (l.key)}<ListCard list={l} onchange={load} />{/each}
			</div>
		</section>
	{/each}
	{#if shown.length < 2}
		<p class="small muted">Planning something like a party or a trip? Make a <strong>space</strong> for it (the + next to Spaces in the sidebar) and its lists stay off your weekly groceries.</p>
	{/if}
</div>

{#if newList}<NewListDialog onclose={() => (newList = false)} oncreated={load} />{/if}

<style>
	.head { justify-content: space-between; }
	h1, h2 { margin: 0; }
	h2 { font-size: 1.1rem; }
	.space-name a { color: inherit; text-decoration: none; }
	.space-name a:hover { text-decoration: underline; }
	.dot { width: 0.75rem; height: 0.75rem; border-radius: 3px; display: inline-block; }
	.grid { grid-template-columns: repeat(auto-fill, minmax(300px, 1fr)); align-items: start; }
	.notice { background: var(--warm-soft); border-radius: var(--radius-sm); padding: 0.6rem 0.8rem; display: flex; gap: 0.5rem; align-items: center; flex-wrap: wrap; }
</style>
