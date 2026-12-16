<script lang="ts">
	// Review what a week's dinners change on the grocery list: items to add (merged across meals,
	// pantry basics left off) and, after a change to an approved week, items no longer needed.
	import { onMount } from 'svelte';
	import { api } from '#lib/api.ts';
	import { app, toast } from '#lib/state.svelte.ts';
	import { fmtDay } from '#lib/meals.ts';

	type Line = { text: string; for: string[]; onList: boolean; replaces?: string };
	let { weekStart, onclose }: { weekStart: string; onclose: () => void } = $props();

	let dlg: HTMLDialogElement;
	let add = $state<(Line & { on: boolean })[]>([]);
	let remove = $state<{ text: string; on: boolean }[]>([]);
	let loading = $state(true);
	let saving = $state(false);
	const skylight = $derived(app.connectors.find((c) => c.id === 'skylight')?.connected);
	const count = $derived(add.filter((a) => a.on).length + remove.filter((r) => r.on).length);

	$effect(() => dlg.showModal());
	onMount(async () => {
		try {
			const r = await api.get<{ add: Line[]; remove: string[] }>(`/api/meals/${weekStart}/grocery`);
			add = r.add.map((a) => ({ ...a, on: !a.onList }));
			// An old amount that a new line replaces is shown on that line ("was 2 lb"), not as a removal.
			const replaced = new Set(r.add.map((a) => a.replaces).filter(Boolean));
			remove = r.remove.filter((t) => !replaced.has(t)).map((t) => ({ text: t, on: true }));
		} catch (e) {
			toast((e as Error).message);
		} finally {
			loading = false;
		}
	});

	async function save() {
		saving = true;
		try {
			const r = await api.post(`/api/meals/${weekStart}/grocery`, {
				add: add.filter((a) => a.on).map((a) => a.text),
				declined: add.filter((a) => !a.on).map((a) => a.text),
				remove: remove.filter((x) => x.on).map((x) => x.text)
			});
			const parts = [r.added.length ? `Added ${r.added.length}` : '', r.removed.length ? `took off ${r.removed.length}` : ''].filter(Boolean).join(' and ');
			toast(parts ? `${parts[0].toUpperCase()}${parts.slice(1)} on the grocery list${skylight ? ' (and Skylight)' : ''}.` : 'The grocery list already had everything.');
			dlg.close();
		} catch (e) {
			toast((e as Error).message);
		} finally {
			saving = false;
		}
	}
</script>

<dialog bind:this={dlg} onclose={onclose} aria-labelledby="groc-title">
	<div class="stack">
		<div>
			<h2 id="groc-title">Grocery list for the week of {fmtDay(weekStart)}</h2>
			<p class="small muted">Untick anything you already have. Pantry basics are left off (change them in Settings, Meals and groceries).</p>
		</div>
		{#if loading}
			<p class="muted">Adding up ingredients…</p>
		{:else}
			{#if add.length}
				<fieldset>
					<legend>Add ({add.filter((a) => a.on).length})</legend>
					{#each add as a (a.text)}
						<label class="item">
							<input type="checkbox" bind:checked={a.on} />
							<span>{a.text}{#if a.replaces} <span class="chip accent">new amount, was {a.replaces}</span>{/if}{#if a.onList} <span class="chip">already on your list</span>{/if}<br /><span class="small muted">for {a.for.join(', ')}</span></span>
						</label>
					{/each}
				</fieldset>
			{/if}
			{#if remove.length}
				<fieldset>
					<legend>No longer needed ({remove.filter((r) => r.on).length})</legend>
					<p class="small muted">These were added for dinners you've since changed. Only items still unchecked on the list are offered.</p>
					{#each remove as r (r.text)}
						<label class="item"><input type="checkbox" bind:checked={r.on} /><span>Take off {r.text}</span></label>
					{/each}
				</fieldset>
			{/if}
			{#if !add.length && !remove.length}<p>The grocery list is up to date with this week's dinners.</p>{/if}
		{/if}
		<div class="row end">
			<button class="ghost" onclick={() => dlg.close()}>Not now</button>
			<button class="primary" disabled={loading || saving || !count} onclick={save}>{saving ? 'Updating…' : `Update grocery list (${count})`}</button>
		</div>
	</div>
</dialog>

<style>
	dialog { border: 1px solid var(--border); border-radius: var(--radius); background: var(--surface); color: var(--text); padding: var(--pad); width: min(560px, 94vw); max-height: 88vh; box-shadow: var(--shadow); }
	dialog::backdrop { background: rgb(0 0 0 / 0.35); }
	h2 { margin: 0; }
	fieldset { border: 1px solid var(--border); border-radius: var(--radius-sm); padding: 0.5rem 0.8rem; margin: 0; }
	legend { font-weight: 600; padding: 0 0.3rem; }
	.item { display: flex; gap: 0.6rem; align-items: flex-start; padding: 0.3rem 0; font-weight: normal; }
	.item input { width: auto; margin-top: 0.25rem; }
	.end { justify-content: flex-end; }
</style>
