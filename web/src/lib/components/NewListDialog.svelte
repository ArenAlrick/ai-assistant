<script lang="ts">
	// New list: name, which space it belongs to, and whether it syncs with Skylight (off by default).
	import { api } from '#lib/api.ts';
	import { app, toast } from '#lib/state.svelte.ts';

	let { space = 'home', onclose, oncreated }: { space?: string; onclose: () => void; oncreated?: () => void } = $props();

	let title = $state('');
	// svelte-ignore state_referenced_locally
	let spaceSlug = $state(space);
	let sync = $state(false);
	let saving = $state(false);
	let dlg: HTMLDialogElement;
	const skylight = $derived(app.connectors.find((c) => c.id === 'skylight')?.connected);
	$effect(() => dlg.showModal());

	async function save() {
		if (!title.trim() || saving) return;
		saving = true;
		try {
			const l = await api.post('/api/lists', { space: spaceSlug, title, sync });
			toast(`Made the "${l.title}" list${l.sync ? ', synced with Skylight' : ''}`);
			oncreated?.();
			dlg.close();
		} catch (e) {
			toast((e as Error).message);
		} finally {
			saving = false;
		}
	}
</script>

<dialog bind:this={dlg} onclose={onclose} aria-labelledby="list-dlg-title">
	<form class="stack" onsubmit={(e) => { e.preventDefault(); save(); }}>
		<h2 id="list-dlg-title">New list</h2>
		<div>
			<label for="nl-title">Name</label>
			<!-- svelte-ignore a11y_autofocus -->
			<input id="nl-title" autofocus required placeholder="Party shopping, To do, Packing…" bind:value={title} />
		</div>
		<div>
			<label for="nl-space">Space</label>
			<select id="nl-space" bind:value={spaceSlug}>
				{#each app.spaces as s (s.id)}<option value={s.slug}>{s.name}</option>{/each}
			</select>
		</div>
		{#if skylight}
			<label class="switch-row">
				<input type="checkbox" role="switch" bind:checked={sync} />
				<span>Sync with Skylight <span class="small muted">(adds a list with the same name in Skylight)</span></span>
			</label>
		{/if}
		<div class="row end">
			<button type="button" class="ghost" onclick={() => dlg.close()}>Cancel</button>
			<button type="submit" class="primary" disabled={!title.trim() || saving}>Create list</button>
		</div>
	</form>
</dialog>

<style>
	dialog { border: 1px solid var(--border); border-radius: var(--radius); background: var(--surface); color: var(--text); padding: var(--pad); width: min(440px, 92vw); box-shadow: var(--shadow); }
	dialog::backdrop { background: rgb(0 0 0 / 0.35); }
	h2 { margin: 0; }
	.switch-row { display: flex; gap: 0.6rem; align-items: center; font-weight: 500; }
	.switch-row input { width: auto; }
	.end { justify-content: flex-end; }
</style>
