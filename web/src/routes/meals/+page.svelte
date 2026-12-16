<script lang="ts">
	// The week's dinners, Sunday to Saturday: one column for the adults and one for the kids (shared
	// dinners span both). Plan, swap, skip and approve here. Approved weeks stay editable: a change is
	// saved at once, marked "changed", sent on to Skylight, and Undo puts it back. When a change affects
	// the grocery list, a banner offers to review it.
	import { onMount } from 'svelte';
	import { api } from '#lib/api.ts';
	import { app, toast } from '#lib/state.svelte.ts';
	import { emailNote, fmtDay, same, skylightNote, SKIP_LABEL, weekdayName, type Day, type NightResult, type Overview, type Week } from '#lib/meals.ts';
	import SwapDialog from '#lib/components/meals/SwapDialog.svelte';
	import GroceryDialog from '#lib/components/meals/GroceryDialog.svelte';
	import FoodPreferences from '#lib/components/meals/FoodPreferences.svelte';

	let ov = $state<Overview | null>(null);
	let planning = $state('');
	let swap = $state<null | { weekStart: string; date: string; audience: 'adults' | 'kids' | 'both'; current: string }>(null);
	let grocery = $state<string | null>(null);
	let interview = $state(false);
	let showPrefs = $state(false);
	let showOlder = $state(false);
	let editingPrep = $state<string | null>(null);
	let prepText = $state('');
	let busyNight = $state('');

	/** Hides the interview banner for good; the questions stay under Food preferences. */
	async function hideInterview() {
		try {
			await api.post('/api/meals/preferences', { started: true });
			await load();
		} catch (e) {
			toast((e as Error).message);
		}
	}

	async function load() {
		ov = await api.get('/api/meals/overview');
	}
	onMount(load);
	$effect(() => {
		app.mealsVersion;
		load();
	});

	const prepDay = $derived(app.settings?.meals?.prepDay ?? 'none');
	const prepTitle = $derived(prepDay === 'none' ? 'Prep' : `${prepDay[0].toUpperCase()}${prepDay.slice(1)} prep`);
	const target = $derived(ov?.weeks.find((w) => w.weekStart === ov!.target));
	const current = $derived(ov && ov.current !== ov.target ? ov.weeks.find((w) => w.weekStart === ov!.current) : undefined);
	const older = $derived(ov ? ov.weeks.filter((w) => w.weekStart < (ov!.current < ov!.target ? ov!.current : ov!.target)) : []);

	async function plan(weekStart: string) {
		planning = weekStart;
		try {
			await api.post('/api/meals/plan', { weekStart });
			await load();
		} catch (e) {
			toast((e as Error).message);
		} finally {
			planning = '';
		}
	}

	async function approve(w: Week) {
		try {
			const r = await api.post(`/api/meals/${w.weekStart}/approve`);
			await load();
			const sk = r.skylight;
			const added: string[] = sk?.recipesAdded ?? [];
			const where = sk?.sent ? ` ${sk.sent} dinners added to Skylight's Meals.` : sk?.error ? ` Skylight didn't get it: ${sk.error}` : '';
			const recipes = added.length ? ` Added ${added.length} new ${added.length === 1 ? 'recipe' : 'recipes'} to Skylight: ${added.join(', ')}.` : '';
			toast(`Approved.${where}${recipes}${sk?.recipeProblem ? ' ' + sk.recipeProblem : ''}${emailNote(r.email)}`, undefined, recipes || sk?.recipeProblem ? 12000 : 6000);
			if (r.grocery.add.length || r.grocery.remove.length) grocery = w.weekStart;
		} catch (e) {
			toast((e as Error).message);
		}
	}

	/** The grocery review closed: the week's email (if Google is connected) goes out now, with the full list. */
	async function groceryClosed(weekStart: string) {
		grocery = null;
		load();
		const r = await api.post(`/api/meals/${weekStart}/email`).catch(() => null);
		const note = emailNote(r ?? undefined);
		if (note) toast(note.trim(), undefined, 8000);
	}

	/** After any change to a night: refresh, and offer Undo. */
	function changed(r: NightResult, what: string, weekStart: string, date: string) {
		load();
		const undo = async () => {
			const u = await api.post<NightResult>(`/api/meals/${weekStart}/night`, { date, action: 'restore', restore: r.undo });
			load();
			toast(`Put back.${skylightNote(u.published)}`);
		};
		toast(`${weekdayName(date)}: ${what}.${skylightNote(r.published)}`, undo, 10000);
	}

	async function night(w: Week, date: string, body: Record<string, unknown>, what: string) {
		busyNight = `${w.weekStart}:${date}`;
		try {
			const r = await api.post<NightResult>(`/api/meals/${w.weekStart}/night`, { date, ...body });
			changed(r, what, w.weekStart, date);
		} catch (e) {
			toast((e as Error).message);
		} finally {
			busyNight = '';
		}
	}

	async function feedback(f: { weekStart: string; date: string; meal: string }, result: 'liked' | 'okay' | 'refused') {
		try {
			await api.post(`/api/meals/${f.weekStart}/feedback`, { date: f.date, result });
			toast(`Saved: ${result === 'liked' ? 'they liked' : result === 'okay' ? 'it was okay with' : 'they refused'} ${f.meal}. Future plans will use this.`);
			load();
		} catch (e) {
			toast((e as Error).message);
		}
	}

	async function savePrep(w: Week) {
		await api.post(`/api/meals/${w.weekStart}/prep`, { prep: prepText.split('\n') });
		editingPrep = null;
		load();
	}

	type Row = { date: string; a?: Day; k?: Day; shared: boolean; skip?: string };
	function rows(w: Week): Row[] {
		const dates = [...new Set([...(w.adults?.days ?? []), ...(w.kids?.days ?? [])].map((d) => d.date))].sort();
		return dates.map((date) => {
			const a = w.adults?.days.find((d) => d.date === date);
			const k = w.kids?.days.find((d) => d.date === date);
			return { date, a, k, shared: !!a && !!k && same(a.meal, k.meal), skip: a?.skip ?? k?.skip };
		});
	}
</script>

{#snippet badges(d: Day | undefined)}
	{#if d?.fixed}<span class="chip" title="A regular night">📌 regular</span>{/if}
	{#if d?.isNew}<span class="chip warm" title="A new food to try">✨ new food</span>{/if}
	{#if d?.quick}<span class="chip" title="Quick, for a busy evening">⚡ quick</span>{/if}
	{#if d?.changed}<span class="chip accent" title="Changed after the week was approved">changed</span>{/if}
{/snippet}

{#snippet meal(d: Day | undefined)}
	<div class="meal">
		<strong>{d?.meal || '—'}</strong>
		{@render badges(d)}
		{#if d?.notes}<div class="small muted">{d.notes}</div>{/if}
	</div>
{/snippet}

{#snippet week(w: Week, title: string)}
	<section class="card week" aria-label={title}>
		<div class="row head">
			<div>
				<h2>{title}</h2>
				<span class="chip" class:accent={w.status === 'approved'}>{w.status === 'approved' ? (ov?.skylight && app.settings?.meals?.calendarPlan ? 'Approved · on Skylight' : 'Approved') : 'Draft'}</span>
			</div>
			<div class="row">
				{#if w.status === 'draft'}
					<button disabled={!!planning} onclick={() => plan(w.weekStart)}>{planning === w.weekStart ? 'Planning…' : 'Replan'}</button>
					<button class="primary" onclick={() => approve(w)}>Approve week</button>
				{:else}
					<button onclick={() => (grocery = w.weekStart)}>Grocery list</button>
				{/if}
			</div>
		</div>

		{#if w.status === 'approved'}
			<p class="small muted">You can still change any night: changes are saved right away{ov?.skylight && app.settings?.meals?.calendarPlan ? ' and sent to Skylight' : ''}, marked "changed", and each one can be undone.</p>
		{:else}
			<p class="small muted">Swap anything you don't like, mark nights you're out, then approve. Approving {ov?.skylight && app.settings?.meals?.calendarPlan ? "adds the dinners to Skylight's Meals and " : ''}shows the grocery list to add.</p>
		{/if}

		{#if w.groceryPending && (w.groceryPending.add || w.groceryPending.remove)}
			<div class="banner" role="status">
				<span>Your changes affect the grocery list: {[w.groceryPending.add ? `${w.groceryPending.add} to add` : '', w.groceryPending.remove ? `${w.groceryPending.remove} to take off` : ''].filter(Boolean).join(', ')}.</span>
				<button class="primary" onclick={() => (grocery = w.weekStart)}>Review</button>
			</div>
		{/if}

		<div class="table" role="table">
			<div class="tr th" role="row"><span role="columnheader">Night</span><span role="columnheader">Adults</span><span role="columnheader">Kids</span></div>
			{#each rows(w) as r (r.date)}
				{@const busy = busyNight === `${w.weekStart}:${r.date}`}
				<div class="tr" role="row" aria-busy={busy}>
					<div class="day" role="cell">
						<span>{fmtDay(r.date)}</span>
						<select aria-label="No cooking on {weekdayName(r.date)}" disabled={busy} value={r.skip ?? ''}
							onchange={(e) => { const v = (e.currentTarget as HTMLSelectElement).value; night(w, r.date, v ? { action: 'skip', skip: v } : { action: 'unskip' }, v ? SKIP_LABEL[v] : 'dinner is back on'); }}>
							<option value="">Cooking</option>
							<option value="out">Eating out</option>
							<option value="leftovers">Leftovers</option>
							<option value="skip">No dinner</option>
						</select>
					</div>
					{#if r.skip}
						<div class="cell span skipped" role="cell">
							<span>{SKIP_LABEL[r.skip]}</span>
							{#if r.a?.meal}<span class="small muted">(was {r.a.meal})</span>{/if}
						</div>
					{:else if r.shared}
						<div class="cell span" role="cell">
							<span class="small muted who">Everyone</span>
							{@render meal(r.a)}
							<div class="acts">
								<button class="ghost" disabled={busy} onclick={() => (swap = { weekStart: w.weekStart, date: r.date, audience: 'both', current: r.a?.meal ?? '' })}>Swap</button>
								<button class="ghost" disabled={busy} onclick={() => (swap = { weekStart: w.weekStart, date: r.date, audience: 'kids', current: r.k?.meal ?? '' })}>Different for kids</button>
							</div>
						</div>
					{:else}
						<div class="cell" role="cell">
							<span class="small muted who">Adults</span>
							{@render meal(r.a)}
							<div class="acts"><button class="ghost" disabled={busy} onclick={() => (swap = { weekStart: w.weekStart, date: r.date, audience: 'adults', current: r.a?.meal ?? '' })}>Swap</button></div>
						</div>
						<div class="cell" role="cell">
							<span class="small muted who">Kids</span>
							{@render meal(r.k)}
							<div class="acts">
								<button class="ghost" disabled={busy} onclick={() => (swap = { weekStart: w.weekStart, date: r.date, audience: 'kids', current: r.k?.meal ?? '' })}>Swap</button>
								{#if r.a?.meal}<button class="ghost" disabled={busy} onclick={() => night(w, r.date, { action: 'same' }, `the kids have ${r.a!.meal} too`)}>Same as adults</button>{/if}
							</div>
						</div>
					{/if}
				</div>
			{/each}
		</div>

		{#if w.prep.length || editingPrep === w.weekStart}
			<div class="prep">
				<div class="row head"><h3>{prepTitle}</h3>
					{#if editingPrep !== w.weekStart}<button class="ghost" onclick={() => { editingPrep = w.weekStart; prepText = w.prep.join('\n'); }}>Edit</button>{/if}
				</div>
				{#if editingPrep === w.weekStart}
					<textarea rows="6" aria-label="Prep steps, one per line" bind:value={prepText}></textarea>
					<div class="row end"><button class="ghost" onclick={() => (editingPrep = null)}>Cancel</button><button class="primary" onclick={() => savePrep(w)}>Save</button></div>
				{:else}
					<ul>{#each w.prep as p}<li>{p}</li>{/each}</ul>
				{/if}
			</div>
		{/if}
	</section>
{/snippet}

<div class="page stack">
	<div class="row head">
		<h1>Meals</h1>
		<button onclick={() => (showPrefs = !showPrefs)} aria-expanded={showPrefs}>Food preferences</button>
	</div>

	{#if showPrefs}
		<section class="card">
			<div class="row head"><h2>Food preferences</h2><button class="ghost" onclick={() => (showPrefs = false)}>Close</button></div>
			<p class="small muted">Plans follow these. Each answer is also saved to memory, so the chat knows it too.</p>
			<FoodPreferences />
		</section>
	{/if}

	{#if ov && !ov.prefsStarted}
		<div class="card callout">
			<div>
				<strong>Start with the food interview</strong>
				<p class="small muted">About 15 quick questions (favorite dinners, the kids' safe foods, regular nights like Sunday pizza) so plans fit your family. You can change any answer later.</p>
			</div>
			<div class="row">
				<button class="ghost" onclick={hideInterview} title="Already answered these? Hide this for good. The interview stays under Food preferences.">I've done this</button>
				<button class="primary" onclick={() => (interview = true)}>Start the interview</button>
			</div>
		</div>
	{/if}

	{#each ov?.feedbackDue ?? [] as f (f.weekStart + f.date)}
		<div class="card callout" role="group" aria-label="How did {f.meal} go?">
			<div><strong>How did {f.meal} go?</strong> <span class="small muted">(new food, {fmtDay(f.date)})</span></div>
			<div class="row">
				<button onclick={() => feedback(f, 'liked')}>😀 Liked it</button>
				<button onclick={() => feedback(f, 'okay')}>😐 Okay</button>
				<button onclick={() => feedback(f, 'refused')}>🙅 Refused</button>
			</div>
		</div>
	{/each}

	{#if current}{@render week(current, `This week · ${fmtDay(current.weekStart)}`)}{/if}

	{#if ov}
		{#if target}
			{@render week(target, `${ov.target === ov.current ? 'This week' : 'Next week'} · ${fmtDay(target.weekStart)}`)}
		{:else}
			<div class="card empty">
				<p><strong>Plan the week of {fmtDay(ov.target)}</strong></p>
				<p class="small">Seven dinners, Sunday to Saturday: one menu for the adults and one for the kids, with a couple of shared nights, quick dinners on busy evenings{prepDay !== 'none' ? `, and a prep list for ${prepTitle.replace(' prep', '')}` : ''}. Takes about 30 seconds.</p>
				<button class="primary" disabled={!!planning} onclick={() => plan(ov!.target)}>{planning ? 'Planning…' : `Plan the week of ${fmtDay(ov.target)}`}</button>
			</div>
		{/if}

		{#if older.length}
			<button class="ghost" onclick={() => (showOlder = !showOlder)} aria-expanded={showOlder}>{showOlder ? 'Hide' : 'Show'} earlier weeks ({older.length})</button>
			{#if showOlder}{#each older as w (w.weekStart)}{@render week(w, `Week of ${fmtDay(w.weekStart)}`)}{/each}{/if}
		{/if}
	{/if}
</div>

{#if swap}
	<SwapDialog {...swap} onclose={() => (swap = null)} ondone={(r, what) => changed(r, what, swap!.weekStart, swap!.date)} />
{/if}
{#if grocery}<GroceryDialog weekStart={grocery} onclose={() => groceryClosed(grocery!)} />{/if}
{#if interview}<FoodPreferences mode="interview" onclose={() => { interview = false; load(); }} />{/if}

<style>
	.head { justify-content: space-between; align-items: center; flex-wrap: wrap; }
	.head h2 { margin: 0 0.5rem 0 0; display: inline; }
	.head h3 { margin: 0; }
	.callout { display: flex; gap: 1rem; align-items: center; justify-content: space-between; flex-wrap: wrap; }
	.callout p { margin: 0.2rem 0 0; }
	.week { display: flex; flex-direction: column; gap: 0.6rem; }
	.week > p { margin: 0; }
	.banner { display: flex; gap: 1rem; align-items: center; justify-content: space-between; background: var(--warm-soft); border-radius: var(--radius-sm); padding: 0.5rem 0.8rem; }
	.table { display: flex; flex-direction: column; }
	.tr { display: grid; grid-template-columns: 9rem 1fr 1fr; gap: 0.8rem; padding: 0.55rem 0; border-bottom: 1px solid var(--border); align-items: start; }
	.tr[aria-busy='true'] { opacity: 0.6; }
	.th { color: var(--muted); font-size: 0.85em; padding-top: 0; }
	.day { display: flex; flex-direction: column; gap: 0.3rem; }
	.day select { font-size: 0.85em; padding: 0.15rem 0.3rem; width: auto; }
	.span { grid-column: span 2; }
	.skipped { color: var(--muted); font-style: italic; display: flex; gap: 0.5rem; align-items: baseline; }
	.who { display: none; }
	.meal strong { margin-right: 0.3rem; }
	.meal .chip { font-size: 0.75em; margin-right: 0.2rem; }
	.acts { display: flex; gap: 0.2rem; flex-wrap: wrap; margin-top: 0.15rem; }
	.acts button { font-size: 0.85em; padding: 0.15rem 0.45rem; }
	.prep { border-top: 1px solid var(--border); padding-top: 0.5rem; }
	.prep ul { margin: 0.3rem 0 0; padding-left: 1.2rem; }
	.end { justify-content: flex-end; }
	@media (max-width: 720px) {
		.tr { grid-template-columns: 1fr; gap: 0.4rem; }
		.th { display: none; }
		.span { grid-column: auto; }
		.day { flex-direction: row; justify-content: space-between; align-items: center; font-weight: 600; }
		.who { display: block; }
	}
</style>
