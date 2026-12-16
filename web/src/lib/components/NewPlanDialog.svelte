<script lang="ts">
	// New plan: a name, a date, and whether it comes every year (the default) or just once
	// (a trip, a party). A one-time plan drops off the Plans tab after its date passes.
	import { api } from '#lib/api.ts';
	import { app, toast } from '#lib/state.svelte.ts';

	let { onclose, oncreated }: { onclose: () => void; oncreated?: (key: string) => void } = $props();

	let name = $state('');
	let date = $state(''); // YYYY-MM-DD from <input type=date>
	let repeat = $state<'yearly' | 'once'>('yearly');
	let saving = $state(false);
	let dlg: HTMLDialogElement;
	$effect(() => dlg.showModal());

	const todayStr = (() => {
		const t = new Date();
		return `${t.getFullYear()}-${String(t.getMonth() + 1).padStart(2, '0')}-${String(t.getDate()).padStart(2, '0')}`;
	})();
	const past = $derived(repeat === 'once' && !!date && date < todayStr);

	async function save() {
		if (!name.trim() || !date || past || saving) return;
		saving = true;
		const [y, m, d] = date.split('-');
		try {
			const r = await api.post('/api/occasions', {
				name: name.trim(),
				kind: 'custom',
				date: `${m}-${d}`,
				onceYear: repeat === 'once' ? Number(y) : undefined,
			});
			toast(`Added "${name.trim()}" to your plans`);
			app.plansVersion++;
			oncreated?.(r.key);
			dlg.close();
		} catch (e) {
			toast((e as Error).message);
		} finally {
			saving = false;
		}
	}
</script>

<dialog bind:this={dlg} onclose={onclose} aria-labelledby="plan-dlg-title">
	<form class="stack" onsubmit={(e) => { e.preventDefault(); save(); }}>
		<h2 id="plan-dlg-title">New plan</h2>
		<div>
			<label for="np-name">Name</label>
			<!-- svelte-ignore a11y_autofocus -->
			<input id="np-name" autofocus required placeholder="Beach trip, Game night, First day of school…" bind:value={name} />
		</div>
		<div>
			<label for="np-date">Date</label>
			<input id="np-date" type="date" required bind:value={date} />
			{#if past}<p class="small warn">That date has passed. Pick a date that's coming up.</p>{/if}
		</div>
		<fieldset>
			<legend>How often</legend>
			<label class="choice"><input type="radio" name="np-repeat" value="yearly" bind:group={repeat} /> Every year</label>
			<label class="choice"><input type="radio" name="np-repeat" value="once" bind:group={repeat} /> Just once <span class="small muted">(goes away after the date)</span></label>
		</fieldset>
		<div class="row end">
			<button type="button" class="ghost" onclick={() => dlg.close()}>Cancel</button>
			<button type="submit" class="primary" disabled={!name.trim() || !date || past || saving}>Add plan</button>
		</div>
	</form>
</dialog>

<style>
	dialog { border: 1px solid var(--border); border-radius: var(--radius); background: var(--surface); color: var(--text); padding: var(--pad); width: min(440px, 92vw); box-shadow: var(--shadow); }
	dialog::backdrop { background: rgb(0 0 0 / 0.35); }
	h2 { margin: 0; }
	fieldset { border: 0; padding: 0; margin: 0; display: flex; flex-direction: column; gap: 0.35rem; }
	legend { font-weight: 600; margin-bottom: 0.3rem; padding: 0; }
	.choice { display: flex; gap: 0.5rem; align-items: center; font-weight: 400; margin: 0; }
	.choice input { width: auto; }
	.warn { color: var(--danger); margin: 0.3rem 0 0; }
	.end { justify-content: flex-end; }
</style>
