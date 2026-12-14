<script lang="ts">
	import { onMount } from 'svelte';
	import { api } from '#lib/api.ts';
	import { app, toast } from '#lib/state.svelte.ts';

	let items = $state<{ id: number; text: string; done: number; added_by: string }[]>([]);
	let text = $state('');

	async function load() {
		items = await api.get('/api/lists/grocery?all=1');
	}
	onMount(load);
	$effect(() => {
		app.grocery;
		load();
	});

	async function add() {
		const parts = text.split(/,|\n/).map((s) => s.trim()).filter(Boolean);
		if (!parts.length) return;
		const r = await api.post('/api/lists/grocery', { items: parts });
		text = '';
		if (r.added.length < parts.length) toast('Some of those were already on the list');
		load();
	}
	async function toggle(i: (typeof items)[number]) {
		await api.post('/api/lists/grocery/check', { ids: [i.id], done: !i.done });
		load();
	}
	async function remove(id: number) {
		await api.del(`/api/lists/grocery/items/${id}`);
		load();
	}
	async function clearDone() {
		await api.post('/api/lists/grocery/clear-done');
		load();
	}
	const open = $derived(items.filter((i) => !i.done));
	const done = $derived(items.filter((i) => i.done));
	const skylight = $derived(app.connectors.find((c) => c.id === 'skylight')?.connected);
</script>

<div class="page narrow stack">
	<h1>Grocery list</h1>
	<p class="small muted">{skylight ? 'Synced with Skylight.' : 'Kept here for now. It will sync with your Skylight list once the Skylight connector arrives in the next update.'}</p>
	<form class="row add" onsubmit={(e) => { e.preventDefault(); add(); }}>
		<input placeholder="Add items, separated by commas" bind:value={text} aria-label="Add items" />
		<button class="primary" type="submit">Add</button>
	</form>
	<ul class="items card">
		{#each open as i (i.id)}
			<li>
				<label><input type="checkbox" onchange={() => toggle(i)} /> {i.text}</label>
				<button class="ghost small" onclick={() => remove(i.id)} aria-label="Remove {i.text}">✕</button>
			</li>
		{:else}
			<li class="muted">The list is empty.</li>
		{/each}
	</ul>
	{#if done.length}
		<div class="row"><h2>Checked off</h2><button class="ghost small" onclick={clearDone}>Clear</button></div>
		<ul class="items card">
			{#each done as i (i.id)}
				<li><label class="done"><input type="checkbox" checked onchange={() => toggle(i)} /> {i.text}</label></li>
			{/each}
		</ul>
	{/if}
</div>

<style>
	.narrow { max-width: 640px; }
	.add { flex-wrap: nowrap; }
	.items { list-style: none; margin: 0; padding: 0.25rem var(--pad); }
	.items li { display: flex; align-items: center; justify-content: space-between; padding: 0.5rem 0; border-bottom: 1px solid var(--border); }
	.items li:last-child { border-bottom: 0; }
	.items label { font-weight: 400; display: flex; gap: 0.6rem; align-items: center; margin: 0; cursor: pointer; }
	.items input { width: 1.1rem; height: 1.1rem; }
	.done { color: var(--muted); text-decoration: line-through; }
	h2 { margin: 0; }
</style>
