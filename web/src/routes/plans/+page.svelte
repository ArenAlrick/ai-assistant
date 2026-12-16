<script lang="ts">
	// Every plan in one place, laid out like the Lists tab: a picker on the left (soonest first, each
	// with a status dot and days left, and a search that also looks in notes and tasks) and the chosen
	// plan open on the right, editable in place. On a narrow window or a phone it's one or the other:
	// the picker first, then the plan with a back button.
	import { onMount } from 'svelte';
	import { page } from '$app/state';
	import { goto } from '$app/navigation';
	import { api } from '#lib/api.ts';
	import { app, toast } from '#lib/state.svelte.ts';
	import NewPlanDialog from '#lib/components/NewPlanDialog.svelte';

	type Plan = { status: string; notes: string; checklist: { text: string; done: boolean }[]; budget: string };
	type Occ = { key: string; name: string; kind: string; date: { y: number; m: number; d: number }; daysLeft: number; detail: string; planningHint: string; plan: Plan; space: string | null; once?: boolean };
	const LAST = 'plans.last';

	let occasions = $state<Occ[]>([]);
	let loaded = $state(false);
	let newTask = $state('');
	let query = $state('');
	let newPlan = $state(false);
	let confirmRemove = $state(false);

	async function load() {
		occasions = await api.get('/api/occasions');
		loaded = true;
	}
	$effect(() => {
		app.plansVersion;
		load();
	});

	// The open plan: ?plan= in the address, else the last one opened, else the soonest.
	const asked = $derived(page.url.searchParams.get('plan'));
	let remembered = $state<string | null>(null);
	onMount(() => (remembered = localStorage.getItem(LAST)));
	const selected = $derived(occasions.find((o) => o.key === asked) ?? occasions.find((o) => o.key === remembered) ?? occasions[0]);
	// On a phone, the plan shows only once one is picked (the address has ?plan=).
	const phoneView = $derived(asked ? 'plan' : 'picker');

	function pick(key: string) {
		localStorage.setItem(LAST, key);
		remembered = key;
		newTask = '';
		confirmRemove = false;
		goto(`?plan=${encodeURIComponent(key)}`, { reset: matchMedia('(max-width: 760px)').matches });
	}
	function back() {
		goto('/plans');
	}

	// Search: a plan matches by its name or details, or by words in its notes or tasks (shown under it).
	const q = $derived(query.trim().toLowerCase());
	function hits(o: Occ): string[] {
		if (!q) return [];
		const lines = [...o.plan.checklist.map((c) => c.text), ...o.plan.notes.split('\n')];
		return lines.filter((t) => t.toLowerCase().includes(q)).slice(0, 3);
	}
	const filtered = $derived(q ? occasions.filter((o) => `${o.name} ${o.detail}`.toLowerCase().includes(q) || hits(o).length) : occasions);
	function searchKey(e: KeyboardEvent) {
		if (e.key === 'Escape') query = '';
		if (e.key === 'Enter' && filtered[0]) pick(filtered[0].key);
	}

	const statusLabel: Record<string, string> = { not_started: 'Not started', planning: 'Planning', ready: 'Ready', skipped: 'Skipped' };
	const daysLabel = (n: number) => (n === 0 ? 'Today' : n === 1 ? 'Tomorrow' : `${n} days`);
	const shortDays = (n: number) => (n === 0 ? 'Today' : `${n}d`);
	const dateLabel = (d: Occ['date']) => new Date(d.y, d.m - 1, d.d).toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' });

	async function save(o: Occ, patch: Partial<Plan>) {
		o.plan = { ...o.plan, ...patch };
		const r = await api.post(`/api/plans/${encodeURIComponent(o.key)}/${o.date.y}`, patch);
		if (r.space) o.space = r.space.slug;
		return r;
	}
	function addTask(o: Occ) {
		if (!newTask.trim()) return;
		save(o, { checklist: [...o.plan.checklist, { text: newTask.trim(), done: false }] });
		newTask = '';
	}
	function toggle(o: Occ, i: number) {
		save(o, { checklist: o.plan.checklist.map((c, j) => (j === i ? { ...c, done: !c.done } : c)) });
	}
	function removeTask(o: Occ, i: number) {
		save(o, { checklist: o.plan.checklist.filter((_, j) => j !== i) });
	}
	// Starting to plan gives the occasion its own space; planning happens in that space's chat.
	async function planInChat(o: Occ) {
		if (!o.space) {
			const r = await save(o, o.plan.status === 'not_started' || o.plan.status === 'skipped' ? { status: 'planning' } : {});
			if (r.space) toast(`Made a space for ${o.name}. Its lists and notes stay together there.`);
		}
		sessionStorage.setItem('draft', `Let's plan ${o.name}.`);
		goto(o.space ? `/spaces/${o.space}?tab=Chat` : '/');
	}
	// Only plans you added here or in Settings can be removed (birthdays live with People, holidays in Settings).
	const removable = (o: Occ) => o.kind === 'custom' || o.kind === 'anniversary';
	async function remove(o: Occ) {
		await api.del(`/api/occasions/${encodeURIComponent(o.key)}`);
		toast(`Removed "${o.name}"`);
		confirmRemove = false;
		if (remembered === o.key) localStorage.removeItem(LAST);
		await load();
		goto('/plans', { replaceState: true });
	}
	function created(key: string) {
		load().then(() => pick(key));
	}
</script>

<div class="page stack plans-page">
	<div class="row head">
		<h1>Plans</h1>
		<button class="primary" onclick={() => (newPlan = true)}>+ New plan</button>
	</div>

	<div class="layout" data-view={phoneView}>
		<nav class="card picker" aria-label="Your plans">
			<input type="search" class="search" placeholder="Find a plan, note or task…" bind:value={query} onkeydown={searchKey} aria-label="Find a plan, note or task" />
			<ul>
				{#each filtered as o (o.key)}
					<li>
						<button class="pick" class:on={o.key === selected?.key} class:skipped={o.plan.status === 'skipped'} aria-current={o.key === selected?.key ? 'true' : undefined} onclick={() => pick(o.key)}>
							<span class="dot {o.plan.status}" title={statusLabel[o.plan.status]} aria-label={statusLabel[o.plan.status]}></span>
							<span class="name">{o.name}</span>
							<span class="days" class:soon={o.daysLeft <= 14 && o.plan.status !== 'ready' && o.plan.status !== 'skipped'} aria-label={daysLabel(o.daysLeft)}>{shortDays(o.daysLeft)}</span>
						</button>
						{#each hits(o) as t}<div class="hit small muted">{t}</div>{/each}
					</li>
				{:else}
					{#if loaded}<li class="small muted none">{q ? `No plan, note or task matches “${query}”.` : 'No plans yet. Add one with + New plan.'}</li>{/if}
				{/each}
			</ul>
		</nav>

		<section class="open" aria-label={selected ? selected.name : 'Plan'}>
			<button class="ghost small back" onclick={back}>‹ All plans</button>
			{#if selected}
				{@const o = selected}
				{#key o.key}
					<article class="card plan" class:ready={o.plan.status === 'ready'}>
						<header class="plan-head">
							<div class="title">
								<h2>{o.name}</h2>
								<p class="small muted">
									{dateLabel(o.date)}{o.detail ? ` · ${o.detail}` : ''}{o.once ? ' · just once' : ''} ·
									<span class="days-full" class:soon={o.daysLeft <= 14}>{daysLabel(o.daysLeft)}{o.daysLeft > 1 ? ' away' : ''}</span>
								</p>
							</div>
							<label class="status">
								<span class="sr-only">Status</span>
								<span class="dot {o.plan.status}"></span>
								<select aria-label="Status for {o.name}" value={o.plan.status} onchange={(e) => save(o, { status: e.currentTarget.value })}>
									{#each Object.entries(statusLabel) as [v, l]}<option value={v}>{l}</option>{/each}
								</select>
							</label>
						</header>
						<div class="row actions">
							<button class="primary" onclick={() => planInChat(o)}>Plan in chat</button>
							{#if o.space}<a class="btn" href="/spaces/{o.space}">Open space →</a>{/if}
							{#if removable(o)}
								{#if confirmRemove}
									<span class="confirm small">Remove this plan?</span>
									<button class="ghost small" onclick={() => (confirmRemove = false)}>Keep</button>
									<button class="danger small" onclick={() => remove(o)}>Remove</button>
								{:else}
									<button class="ghost small remove" onclick={() => (confirmRemove = true)}>Remove plan</button>
								{/if}
							{/if}
						</div>

						<div class="cols">
							<div class="col">
								<h3>Checklist</h3>
								{#if o.plan.checklist.length}
									<ul class="tasks">
										{#each o.plan.checklist as c, i}
											<li>
												<label><input type="checkbox" checked={c.done} onchange={() => toggle(o, i)} /> <span class:done={c.done}>{c.text}</span></label>
												<button class="ghost small x" onclick={() => removeTask(o, i)} aria-label="Remove {c.text}">×</button>
											</li>
										{/each}
									</ul>
								{:else}
									<p class="small muted">No tasks yet. Ideas: {o.planningHint}.</p>
								{/if}
								<form class="row add" onsubmit={(e) => { e.preventDefault(); addTask(o); }}>
									<input placeholder="Add a task" bind:value={newTask} aria-label="New task" />
									<button type="submit" disabled={!newTask.trim()}>Add</button>
								</form>
							</div>
							<div class="col">
								<label for="n-{o.key}"><h3>Notes</h3></label>
								<textarea id="n-{o.key}" rows="6" placeholder="Ideas, who's coming, gift thoughts…" value={o.plan.notes} onchange={(e) => save(o, { notes: e.currentTarget.value })}></textarea>
								<label for="b-{o.key}"><h3>Budget</h3></label>
								<input id="b-{o.key}" placeholder="$200" value={o.plan.budget} onchange={(e) => save(o, { budget: e.currentTarget.value })} />
							</div>
						</div>
					</article>
				{/key}
			{/if}
		</section>
	</div>
</div>

{#if newPlan}<NewPlanDialog onclose={() => (newPlan = false)} oncreated={created} />{/if}

<style>
	.plans-page { max-width: 1200px; }
	.head { justify-content: space-between; }
	h1 { margin: 0; }

	.layout { display: grid; grid-template-columns: 17rem 1fr; gap: var(--gap); align-items: start; }
	.picker { position: sticky; top: var(--pad); max-height: calc(100vh - 7rem); overflow-y: auto; padding: 0.75rem; display: flex; flex-direction: column; gap: 0.2rem; }
	.search { margin-bottom: 0.3rem; }
	.picker ul { list-style: none; margin: 0; padding: 0; }
	.pick { width: 100%; display: flex; align-items: center; gap: 0.5rem; text-align: left; background: none; border: 0; border-radius: var(--radius-sm); padding: 0.45rem 0.6rem; color: var(--text); font: inherit; cursor: pointer; }
	.pick:hover { background: var(--surface-2); }
	.pick.on { background: var(--accent-soft); font-weight: 600; }
	.pick.skipped { opacity: 0.5; }
	.pick.skipped .name { text-decoration: line-through; }
	.name { flex: 1; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
	.days { color: var(--muted); font-size: 0.85rem; font-weight: 400; min-width: 2.2rem; text-align: right; font-variant-numeric: tabular-nums; }
	.days.soon, .days-full.soon { color: var(--danger); font-weight: 600; }
	.hit { padding: 0 0.6rem 0.25rem 1.9rem; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
	.hit::before { content: '↳ '; }
	.none { margin: 0.6rem 0.4rem 0.2rem; }

	/* Status dots: hollow = not started, gold = planning, green = ready, gray = skipped. */
	.dot { width: 0.7rem; height: 0.7rem; border-radius: 50%; flex-shrink: 0; display: inline-block; box-sizing: border-box; }
	.dot.not_started { border: 2px solid var(--muted); }
	.dot.planning { background: var(--warm); }
	.dot.ready { background: var(--ok); }
	.dot.skipped { background: var(--border); }

	.open { container: plan-open / inline-size; min-width: 0; }
	.back { display: none; padding-left: 0; margin-bottom: 0.4rem; color: var(--muted); }
	.plan.ready { border-left: 4px solid var(--ok); }
	.plan-head { display: flex; gap: 1rem; align-items: flex-start; justify-content: space-between; flex-wrap: wrap; }
	.plan-head h2 { margin: 0 0 0.15rem; }
	.plan-head p { margin: 0; }
	.status { display: flex; align-items: center; gap: 0.45rem; margin: 0; }
	.status select { width: auto; }
	.actions { margin: 0.9rem 0 0.2rem; align-items: center; }
	.actions .remove { margin-left: auto; color: var(--muted); }
	.confirm { margin-left: auto; }

	.cols { display: grid; grid-template-columns: 1fr; gap: 0 1.5rem; }
	@container plan-open (min-width: 620px) { .cols { grid-template-columns: 1fr 1fr; } }
	h3 { font-size: 0.8rem; font-weight: 600; text-transform: uppercase; letter-spacing: 0.05em; color: var(--muted); margin: 1rem 0 0.4rem; }
	label:has(h3) { margin: 0; display: block; }
	.tasks { list-style: none; padding: 0; margin: 0 0 0.4rem; }
	.tasks li { display: flex; align-items: center; gap: 0.3rem; border-bottom: 1px solid var(--border); }
	.tasks label { font-weight: 400; display: flex; gap: 0.5rem; align-items: center; flex: 1; padding: 0.35rem 0; margin: 0; }
	.tasks input { width: auto; }
	.x { color: var(--muted); padding: 0.1rem 0.45rem; }
	.done { text-decoration: line-through; color: var(--muted); }
	.add { flex-wrap: nowrap; margin-top: 0.4rem; }
	.add input { flex: 1; }
	textarea { width: 100%; }

	@media (max-width: 760px) {
		.layout { grid-template-columns: 1fr; }
		.picker { position: static; max-height: none; }
		.layout[data-view='picker'] .open { display: none; }
		.layout[data-view='plan'] .picker { display: none; }
		.back { display: inline-block; }
	}
</style>
