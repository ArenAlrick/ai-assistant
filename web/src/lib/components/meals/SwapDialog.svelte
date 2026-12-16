<script lang="ts">
	// Swap one night's dinner: three ideas to pick from (more on request), or type your own.
	// "both" changes a dinner everyone shares.
	import { onMount } from 'svelte';
	import { api } from '#lib/api.ts';
	import { toast } from '#lib/state.svelte.ts';
	import { weekdayName, type NightResult } from '#lib/meals.ts';

	type Idea = { meal: string; notes?: string; ingredients: string[]; isNew?: boolean; quick?: boolean };
	let { weekStart, date, audience, current, onclose, ondone }: {
		weekStart: string; date: string; audience: 'adults' | 'kids' | 'both'; current: string;
		onclose: () => void; ondone: (r: NightResult, what: string) => void;
	} = $props();

	let dlg: HTMLDialogElement;
	let ideas = $state<Idea[]>([]);
	let seen = $state<string[]>([]);
	let loading = $state(false);
	let saving = $state(false);
	let own = $state('');
	let notes = $state('');
	let ideaError = $state('');
	$effect(() => dlg.showModal());
	onMount(more);

	const who = $derived(audience === 'both' ? 'everyone' : audience === 'kids' ? 'the kids' : 'the adults');

	async function more() {
		loading = true;
		ideaError = '';
		try {
			const r = await api.post(`/api/meals/${weekStart}/ideas`, { audience: audience === 'kids' ? 'kids' : 'adults', date, exclude: [current, ...seen].filter(Boolean) });
			ideas = r.ideas;
			seen = [...seen, ...r.ideas.map((i: Idea) => i.meal)];
		} catch (e) {
			ideaError = (e as Error).message;
		} finally {
			loading = false;
		}
	}

	async function save(body: Record<string, unknown>, label: string) {
		saving = true;
		try {
			const r = await api.post<NightResult>(`/api/meals/${weekStart}/night`, { date, action: 'set', audience, ...body });
			ondone(r, label);
			dlg.close();
		} catch (e) {
			toast((e as Error).message);
		} finally {
			saving = false;
		}
	}
	const pick = (i: Idea) => save({ meal: i.meal, notes: i.notes ?? '', ingredients: i.ingredients, isNew: i.isNew, quick: i.quick }, i.meal);
	const typed = () => own.trim() && save({ meal: own.trim(), notes }, own.trim());
</script>

<dialog bind:this={dlg} onclose={onclose} aria-labelledby="swap-title">
	<div class="stack">
		<div>
			<h2 id="swap-title">Swap {weekdayName(date)}'s dinner</h2>
			<p class="small muted">For {who}{current ? `. Now: ${current}` : ''}</p>
		</div>

		<div class="ideas" aria-busy={loading}>
			{#if loading}
				<p class="muted">Thinking of ideas…</p>
			{:else if ideaError}
				<p class="small">{ideaError}</p>
			{:else}
				{#each ideas as i (i.meal)}
					<button class="idea" disabled={saving} onclick={() => pick(i)}>
						<strong>{i.meal}{i.isNew ? ' ✨' : ''}{i.quick ? ' ⚡' : ''}</strong>
						{#if i.notes}<span class="small muted">{i.notes}</span>{/if}
						{#if i.ingredients.length}<span class="small muted">{i.ingredients.slice(0, 5).join(', ')}{i.ingredients.length > 5 ? '…' : ''}</span>{/if}
					</button>
				{/each}
			{/if}
			<button class="ghost" disabled={loading || saving} onclick={more}>More ideas</button>
		</div>

		<form class="stack own" onsubmit={(e) => { e.preventDefault(); typed(); }}>
			<label for="own-meal">Or type your own</label>
			<input id="own-meal" placeholder="e.g. Chicken fajitas" bind:value={own} />
			<input aria-label="Sides or a note (optional)" placeholder="Sides or a note (optional)" bind:value={notes} />
			<p class="small muted">The ingredients are filled in for the grocery list.</p>
			<div class="row end">
				<button type="button" class="ghost" onclick={() => dlg.close()}>Cancel</button>
				<button type="submit" class="primary" disabled={!own.trim() || saving}>{saving ? 'Saving…' : 'Use this'}</button>
			</div>
		</form>
	</div>
</dialog>

<style>
	dialog { border: 1px solid var(--border); border-radius: var(--radius); background: var(--surface); color: var(--text); padding: var(--pad); width: min(520px, 94vw); box-shadow: var(--shadow); }
	dialog::backdrop { background: rgb(0 0 0 / 0.35); }
	h2 { margin: 0; }
	.ideas { display: flex; flex-direction: column; gap: 0.5rem; }
	.idea { display: flex; flex-direction: column; align-items: flex-start; gap: 0.15rem; text-align: left; padding: 0.6rem 0.8rem; }
	.own { border-top: 1px solid var(--border); padding-top: 0.8rem; }
	.end { justify-content: flex-end; }
</style>
