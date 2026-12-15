<script lang="ts">
	// Every list in one place. A short picker on the left (grouped by space, with open counts and a
	// search that also finds items) and the chosen list open on the right. On a narrow window or a
	// phone it's one or the other: the picker first, then the list with a back button.
	// Opening this tab pulls the latest from Skylight (the only time it pulls, besides adding items).
	import { onMount } from 'svelte';
	import { page } from '$app/state';
	import { goto } from '$app/navigation';
	import { api } from '#lib/api.ts';
	import { app, type ListInfo, type Space } from '#lib/state.svelte.ts';
	import ListCard from '#lib/components/ListCard.svelte';
	import NewListDialog from '#lib/components/NewListDialog.svelte';

	type Listed = ListInfo & { items: string[] };
	const LAST = 'lists.last';

	let groups = $state<{ space: Space; lists: Listed[] }[]>([]);
	let loaded = $state(false);
	let syncing = $state(false);
	let newList = $state(false);
	let query = $state('');
	const skylight = $derived(app.connectors.find((c) => c.id === 'skylight')?.connected);

	async function load() {
		groups = await api.get('/api/lists?items=1');
		loaded = true;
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
	const all = $derived(shown.flatMap((g) => g.lists));

	// The open list: ?list= in the address, else the last one used, else Grocery.
	const asked = $derived(page.url.searchParams.get('list'));
	let remembered = $state<string | null>(null);
	onMount(() => (remembered = localStorage.getItem(LAST)));
	const selected = $derived(
		all.find((l) => l.key === asked) ?? all.find((l) => l.key === remembered) ?? all.find((l) => l.key === 'grocery') ?? all[0],
	);
	// On a phone, the list shows only once one is picked (the address has ?list=).
	const phoneView = $derived(asked ? 'list' : 'picker');

	function pick(key: string) {
		localStorage.setItem(LAST, key);
		remembered = key;
		// On a phone, start the opened list at the top; on a wide window, keep the picker where it was.
		goto(`?list=${encodeURIComponent(key)}`, { reset: matchMedia('(max-width: 760px)').matches });
	}
	function back() {
		goto('/lists');
	}

	// Search: a list matches by its name or by any open item; matching items show under its name.
	const q = $derived(query.trim().toLowerCase());
	function hits(l: Listed): string[] {
		return q ? l.items.filter((t) => t.toLowerCase().includes(q)).slice(0, 3) : [];
	}
	const filtered = $derived(
		q
			? shown
					.map((g) => ({ ...g, lists: g.lists.filter((l) => l.title.toLowerCase().includes(q) || hits(l).length || g.space.name.toLowerCase().includes(q)) }))
					.filter((g) => g.lists.length)
			: shown,
	);
	function searchKey(e: KeyboardEvent) {
		if (e.key === 'Escape') query = '';
		if (e.key === 'Enter') {
			const first = filtered[0]?.lists[0];
			if (first) pick(first.key);
		}
	}
</script>

<div class="page stack lists-page">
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
		<p class="small muted">{syncing ? 'Syncing with Skylight…' : 'Grocery syncs with Skylight; other lists only if you switch it on in their ⋯ menu.'}</p>
	{:else}
		<p class="small muted"><a href="/settings?section=connectors">Connect Skylight</a> to share the Grocery list with the family's Skylight.</p>
	{/if}

	<div class="layout" data-view={phoneView}>
		<nav class="card picker" aria-label="Your lists">
			<input type="search" class="search" placeholder="Find a list or item…" bind:value={query} onkeydown={searchKey} aria-label="Find a list or item" />
			{#each filtered as g (g.space.id)}
				<div class="group">
					<h2 class="space-name">
						{#if g.space.id !== 1}<span class="dot" style:background={g.space.color}></span>{/if}
						{#if g.space.id === 1}{g.space.name}{:else}<a href="/spaces/{g.space.slug}" title="Open the {g.space.name} space">{g.space.name}</a>{/if}
					</h2>
					<ul>
						{#each g.lists as l (l.key)}
							<li>
								<button class="pick" class:on={l.key === selected?.key} aria-current={l.key === selected?.key ? 'true' : undefined} onclick={() => pick(l.key)}>
									<span class="name">{l.title}</span>
									{#if l.sync || l.key === 'grocery'}<span class="sky" title="Syncs with Skylight">⟳</span>{/if}
									<span class="count" aria-label="{l.open} open">{l.open}</span>
								</button>
								{#each hits(l) as t}<div class="hit small muted">{t}</div>{/each}
							</li>
						{/each}
					</ul>
				</div>
			{:else}
				{#if loaded}<p class="small muted none">No list or item matches “{query}”.</p>{/if}
			{/each}
			{#if !q && shown.length < 2 && loaded}
				<p class="small muted tip">Planning a party or a trip? Make a <strong>space</strong> for it (the + next to Spaces in the sidebar) and its lists stay off your weekly groceries.</p>
			{/if}
		</nav>

		<section class="open" aria-label={selected ? selected.title : 'List'}>
			<button class="ghost small back" onclick={back}>‹ All lists</button>
			{#if selected}
				{#key selected.key}<ListCard list={selected} onchange={load} wide />{/key}
			{/if}
		</section>
	</div>
</div>

{#if newList}<NewListDialog onclose={() => (newList = false)} oncreated={load} />{/if}

<style>
	.lists-page { max-width: 1200px; }
	.head { justify-content: space-between; }
	h1 { margin: 0; }
	.notice { background: var(--warm-soft); border-radius: var(--radius-sm); padding: 0.6rem 0.8rem; display: flex; gap: 0.5rem; align-items: center; flex-wrap: wrap; }

	.layout { display: grid; grid-template-columns: 17rem 1fr; gap: var(--gap); align-items: start; }
	.picker { position: sticky; top: var(--pad); max-height: calc(100vh - 9rem); overflow-y: auto; padding: 0.75rem; display: flex; flex-direction: column; gap: 0.2rem; }
	.search { margin-bottom: 0.3rem; }
	.group { margin-top: 0.5rem; }
	.space-name { display: flex; align-items: center; gap: 0.4rem; margin: 0 0.4rem 0.2rem; font-size: 0.75rem; font-weight: 600; text-transform: uppercase; letter-spacing: 0.05em; color: var(--muted); }
	.space-name a { color: inherit; text-decoration: none; }
	.space-name a:hover { text-decoration: underline; }
	.dot { width: 0.65rem; height: 0.65rem; border-radius: 3px; display: inline-block; flex-shrink: 0; }
	.picker ul { list-style: none; margin: 0; padding: 0; }
	.pick { width: 100%; display: flex; align-items: center; gap: 0.4rem; text-align: left; background: none; border: 0; border-radius: var(--radius-sm); padding: 0.45rem 0.6rem; color: var(--text); font: inherit; cursor: pointer; }
	.pick:hover { background: var(--surface-2); }
	.pick.on { background: var(--accent-soft); font-weight: 600; }
	.name { flex: 1; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
	.sky { color: var(--warm); font-size: 0.85rem; }
	.count { color: var(--muted); font-size: 0.85rem; font-weight: 400; min-width: 1.2rem; text-align: right; }
	.hit { padding: 0 0.6rem 0.25rem 1.4rem; }
	.hit::before { content: '↳ '; }
	.none, .tip { margin: 0.6rem 0.4rem 0.2rem; }

	.open { container: lists-open / inline-size; min-width: 0; }
	.back { display: none; padding-left: 0; margin-bottom: 0.4rem; color: var(--muted); }

	@media (max-width: 760px) {
		.layout { grid-template-columns: 1fr; }
		.picker { position: static; max-height: none; }
		.layout[data-view='picker'] .open { display: none; }
		.layout[data-view='list'] .picker { display: none; }
		.back { display: inline-block; }
	}
</style>
