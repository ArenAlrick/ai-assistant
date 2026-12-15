<script lang="ts">
	// One list as a card: open items with checkboxes, an "Add item" line, checked-off items folded
	// away, and a small menu (Skylight switch, rename, move, delete). Used on Lists and space pages.
	// `wide` is the Lists tab's open list: bigger title, the add box always showing, items in two
	// columns when there's room.
	import { api } from '#lib/api.ts';
	import { app, toast, type Item, type ListInfo } from '#lib/state.svelte.ts';

	let { list, onchange, wide = false }: { list: ListInfo; onchange?: () => void; wide?: boolean } = $props();

	let items = $state<Item[]>([]);
	let adding = $state(false);
	let text = $state('');
	let menu = $state(false);
	let showDone = $state(false);
	let busy = $state(false);
	const k = $derived(encodeURIComponent(list.key));
	const skylight = $derived(app.connectors.find((c) => c.id === 'skylight')?.connected);
	const open = $derived(items.filter((i) => !i.done));
	const done = $derived(items.filter((i) => i.done));

	async function load() {
		items = await api.get(`/api/lists/${k}?all=1`);
	}
	$effect(() => {
		app.listsVersion;
		list.key;
		load();
	});

	async function add() {
		const parts = text.split(/,|\n/).map((s) => s.trim()).filter(Boolean);
		if (!parts.length) return;
		const r = await api.post(`/api/lists/${k}`, { items: parts });
		text = '';
		if (r.added.length < parts.length) toast('Some of those were already on the list');
		load();
	}
	async function toggle(i: Item) {
		await api.post(`/api/lists/${k}/check`, { ids: [i.id], done: !i.done });
		load();
	}
	async function remove(i: Item) {
		await api.del(`/api/lists/${k}/items/${i.id}`);
		load();
		toast(`Removed ${i.text}`, async () => {
			await api.post(`/api/lists/${k}`, { items: [i.text] });
			load();
		});
	}
	async function clearDone() {
		await api.post(`/api/lists/${k}/clear-done`);
		load();
	}
	async function setSync(on: boolean) {
		busy = true;
		try {
			const r = await api.post(`/api/lists/${k}/sync`, { sync: on });
			if (r.connected === false) toast('Connect Skylight first, in Settings > Connectors.');
			else toast(on ? `"${list.title}" now syncs with Skylight` : `"${list.title}" stays in the app only now`);
			onchange?.();
		} catch (e) {
			toast((e as Error).message);
		} finally {
			busy = false;
			menu = false;
		}
	}
	async function rename() {
		const t = prompt('Rename list', list.title)?.trim();
		menu = false;
		if (!t || t === list.title) return;
		await api.patch(`/api/lists/${k}`, { title: t });
		onchange?.();
	}
	async function del() {
		menu = false;
		if (!confirm(`Delete "${list.title}" and its ${items.length} item${items.length === 1 ? '' : 's'}?`)) return;
		await api.del(`/api/lists/${k}`);
		toast(`Deleted "${list.title}"`);
		onchange?.();
	}
</script>

<article class="card list" class:wide>
	<header class="row">
		<h3>{list.title}</h3>
		<span class="spacer"></span>
		{#if list.sync || list.key === 'grocery'}
			<span class="chip warm" title={skylight ? 'Changes here show up in Skylight' : 'Will sync once Skylight is connected'}>Syncs with Skylight</span>
		{:else}
			<span class="small muted">{open.length} open</span>
		{/if}
		{#if list.key !== 'grocery'}
			<div class="menu-wrap">
				<button class="ghost small dots" onclick={() => (menu = !menu)} aria-label="Options for {list.title}" aria-expanded={menu}>⋯</button>
				{#if menu}
					<div class="menu card" role="menu">
						{#if skylight}
							<label class="switch-row small">
								<input type="checkbox" role="switch" checked={list.sync} disabled={busy} onchange={(e) => setSync(e.currentTarget.checked)} />
								Sync with Skylight
							</label>
						{/if}
						<button class="ghost small" role="menuitem" onclick={rename}>Rename</button>
						<button class="ghost small danger" role="menuitem" onclick={del}>Delete list</button>
					</div>
				{/if}
			</div>
		{/if}
	</header>
	{#if wide}
		<form class="row add wide-add" onsubmit={(e) => { e.preventDefault(); add(); }}>
			<input placeholder="Add items…" title="Separate items with commas" bind:value={text} aria-label="Add to {list.title} (separate items with commas)" />
			<button class="primary small" type="submit" disabled={!text.trim()}>Add</button>
		</form>
	{/if}
	<ul class="items open-items">
		{#each open as i (i.id)}
			<li>
				<label><input type="checkbox" onchange={() => toggle(i)} /> {i.text}</label>
				<button class="ghost small x" onclick={() => remove(i)} aria-label="Remove {i.text}">✕</button>
			</li>
		{/each}
	</ul>
	{#if wide}
		{#if !open.length}<p class="small muted empty">Nothing on this list yet.</p>{/if}
	{:else if adding}
		<form class="row add" onsubmit={(e) => { e.preventDefault(); add(); }}>
			<!-- svelte-ignore a11y_autofocus -->
			<input autofocus placeholder="Add items, separated by commas" bind:value={text} aria-label="Add to {list.title}" onkeydown={(e) => e.key === 'Escape' && (adding = false)} />
			<button class="primary small" type="submit">Add</button>
		</form>
	{:else}
		<button class="ghost small add-btn" onclick={() => (adding = true)}>+ Add item</button>
	{/if}
	{#if done.length}
		<div class="row done-head small muted">
			<button class="ghost small" onclick={() => (showDone = !showDone)} aria-expanded={showDone}>{showDone ? '▾' : '▸'} {done.length} checked off</button>
			{#if showDone}<button class="ghost small" onclick={clearDone}>Clear</button>{/if}
		</div>
		{#if showDone}
			<ul class="items">
				{#each done as i (i.id)}
					<li><label class="done"><input type="checkbox" checked onchange={() => toggle(i)} /> {i.text}</label></li>
				{/each}
			</ul>
		{/if}
	{/if}
</article>

<style>
	.list { display: flex; flex-direction: column; gap: 0.25rem; }
	header { flex-wrap: nowrap; }
	h3 { margin: 0; font-size: 1.05rem; }
	.spacer { flex: 1; }
	.items { list-style: none; margin: 0; padding: 0; }
	.items li { display: flex; align-items: center; justify-content: space-between; padding: 0.45rem 0; border-bottom: 1px solid var(--border); }
	.items label { font-weight: 400; display: flex; gap: 0.6rem; align-items: center; margin: 0; cursor: pointer; }
	.items input { width: 1.1rem; height: 1.1rem; }
	.x { opacity: 0.4; }
	.items li:hover .x, .x:focus-visible { opacity: 1; }
	.done { color: var(--muted); text-decoration: line-through; }
	.add { flex-wrap: nowrap; margin-top: 0.4rem; }
	.add-btn { align-self: flex-start; color: var(--muted); padding-left: 0; }
	.done-head { justify-content: space-between; }
	.done-head button { padding-left: 0; color: var(--muted); }
	.menu-wrap { position: relative; }
	.dots { font-size: 1.1rem; line-height: 1; padding: 0.1rem 0.4rem; }
	.menu { position: absolute; right: 0; top: 1.8rem; z-index: 20; display: flex; flex-direction: column; gap: 0.2rem; padding: 0.5rem; min-width: 12rem; }
	.menu button { text-align: left; }
	.switch-row { display: flex; gap: 0.5rem; align-items: center; font-weight: 500; padding: 0.3rem 0.5rem; margin: 0; }
	.switch-row input { width: auto; }
	.danger { color: var(--danger); }
	.wide { padding: 1.1rem 1.4rem; gap: 0.5rem; }
	.wide h3 { font-size: 1.4rem; }
	.wide-add { margin: 0.3rem 0 0.2rem; }
	.empty { margin: 0.5rem 0; }
	@container lists-open (min-width: 620px) {
		.wide .open-items { columns: 2; column-gap: 2.2rem; }
		.wide .open-items li { break-inside: avoid; }
	}
</style>
