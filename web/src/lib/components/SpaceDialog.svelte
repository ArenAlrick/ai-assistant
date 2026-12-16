<script lang="ts">
	// New space / Edit space: name, color, optional date, description and budget.
	import { goto } from '$app/navigation';
	import { api } from '#lib/api.ts';
	import { refreshSpaces, toast, type Space } from '#lib/state.svelte.ts';

	let { space = null, onclose }: { space?: Space | null; onclose: () => void } = $props();

	const COLORS = ['#d7b14d', '#af4931', '#6ba1a7', '#405542', '#acaa60', '#4c2d2a', '#8a6fb0', '#c9772f'];
	// svelte-ignore state_referenced_locally
	let form = $state({ name: space?.name ?? '', color: space?.color ?? COLORS[0], date: space?.date ?? '', description: space?.description ?? '', budget: space?.budget ?? '' });
	let dlg: HTMLDialogElement;
	let saving = $state(false);
	$effect(() => dlg.showModal());

	async function save() {
		if (!form.name.trim() || saving) return;
		saving = true;
		try {
			const body = { name: form.name, color: form.color, date: form.date || null, description: form.description, budget: form.budget };
			const s = space ? await api.patch(`/api/spaces/${space.slug}`, body) : await api.post('/api/spaces', body);
			await refreshSpaces();
			dlg.close();
			if (!space) {
				toast(`Made "${s.name}". Chat here and its lists and notes stay together.`);
				goto(`/spaces/${s.slug}`);
			}
		} catch (e) {
			toast((e as Error).message);
		} finally {
			saving = false;
		}
	}
</script>

<dialog bind:this={dlg} onclose={onclose} aria-labelledby="space-dlg-title">
	<form method="dialog" class="stack" onsubmit={(e) => { e.preventDefault(); save(); }}>
		<h2 id="space-dlg-title">{space ? 'Edit space' : 'New space'}</h2>
		<div>
			<label for="sp-name">Name</label>
			<!-- svelte-ignore a11y_autofocus -->
			<input id="sp-name" autofocus required placeholder="New Year's Eve, Kitchen remodel…" bind:value={form.name} />
		</div>
		<fieldset>
			<legend>Color</legend>
			<div class="row swatches">
				{#each COLORS as c}
					<button type="button" class="swatch" class:on={form.color === c} style:background={c} aria-label="Color {c}" aria-pressed={form.color === c} onclick={() => (form.color = c)}></button>
				{/each}
			</div>
		</fieldset>
		<div>
			<label for="sp-date">Date <span class="muted small">(optional)</span></label>
			<input id="sp-date" type="date" bind:value={form.date} />
			<p class="small muted hint">Spaces with a date tuck themselves into Archived a week after it. You can always find or restore them.</p>
		</div>
		<div>
			<label for="sp-desc">Description <span class="muted small">(optional)</span></label>
			<textarea id="sp-desc" rows="2" placeholder="What's this space for?" bind:value={form.description}></textarea>
		</div>
		<div>
			<label for="sp-budget">Budget <span class="muted small">(optional)</span></label>
			<input id="sp-budget" placeholder="$200" bind:value={form.budget} />
		</div>
		<div class="row end">
			<button type="button" class="ghost" onclick={() => dlg.close()}>Cancel</button>
			<button type="submit" class="primary" disabled={!form.name.trim() || saving}>{space ? 'Save' : 'Create space'}</button>
		</div>
	</form>
</dialog>

<style>
	dialog { border: 1px solid var(--border); border-radius: var(--radius); background: var(--surface); color: var(--text); padding: var(--pad); width: min(460px, 92vw); box-shadow: var(--shadow); }
	dialog::backdrop { background: rgb(0 0 0 / 0.35); }
	h2 { margin: 0; }
	fieldset { border: 0; padding: 0; margin: 0; }
	legend { font-weight: 600; margin-bottom: 0.35rem; }
	.swatch { width: 1.9rem; height: 1.9rem; border-radius: 50%; border: 2px solid transparent; padding: 0; }
	.swatch.on { outline: 2px solid var(--text); outline-offset: 2px; }
	.hint { margin: 0.3rem 0 0; }
	.end { justify-content: flex-end; }
</style>
