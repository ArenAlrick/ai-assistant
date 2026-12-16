<script lang="ts">
	// Every plan in one place, laid out like the Lists tab: a picker on the left (soonest first, each
	// with a status dot and days left, and a search that also looks in the plan's lists and notes) and
	// the chosen plan open on the right. On a narrow window or a phone it's one or the other: the picker
	// first, then the plan with a back button.
	// A plan itself is just the timeline: date, countdown, status and reminders. The planning work
	// (tasks, lists, notes, budget) lives in the occasion's space, shown here and editable in place.
	import { onMount } from 'svelte';
	import { page } from '$app/state';
	import { goto } from '$app/navigation';
	import { api } from '#lib/api.ts';
	import { app, refreshSpaces, toast, type ListInfo, type Space } from '#lib/state.svelte.ts';
	import ListCard from '#lib/components/ListCard.svelte';
	import NewListDialog from '#lib/components/NewListDialog.svelte';
	import NewPlanDialog from '#lib/components/NewPlanDialog.svelte';

	type Occ = {
		key: string; name: string; kind: string; date: { y: number; m: number; d: number }; daysLeft: number; detail: string; planningHint: string;
		plan: { status: string }; space: string | null; once?: boolean; budget: string; openTasks: number; searchText: string[];
		lastYearTodo: { year: number; count: number } | null;
	};
	type Note = { id: number; content: string };
	const LAST = 'plans.last';

	let occasions = $state<Occ[]>([]);
	let loaded = $state(false);
	let query = $state('');
	let newPlan = $state(false);
	let newList = $state(false);
	let confirmRemove = $state(false);
	let noteText = $state('');
	let firstTask = $state('');
	let busy = $state(false);

	async function load() {
		occasions = await api.get('/api/occasions');
		loaded = true;
	}
	$effect(() => {
		app.plansVersion;
		app.listsVersion;
		app.memoryVersion;
		app.spaces;
		load();
	});

	// The open plan: ?plan= in the address, else the last one opened, else the soonest.
	const asked = $derived(page.url.searchParams.get('plan'));
	let remembered = $state<string | null>(null);
	onMount(() => (remembered = localStorage.getItem(LAST)));
	const selected = $derived(occasions.find((o) => o.key === asked) ?? occasions.find((o) => o.key === remembered) ?? occasions[0]);
	// On a phone, the plan shows only once one is picked (the address has ?plan=).
	const phoneView = $derived(asked ? 'plan' : 'picker');

	// The open plan's space: its lists and notes.
	let space = $state<Space | null>(null);
	let lists = $state<ListInfo[]>([]);
	let notes = $state<Note[]>([]);
	async function loadSpace(slug: string | null) {
		if (!slug) {
			space = null;
			lists = [];
			notes = [];
			return;
		}
		const r = await api.get(`/api/spaces/${encodeURIComponent(slug)}`);
		space = r.space;
		// The To do list comes first.
		lists = [...r.lists].sort((a: ListInfo, b: ListInfo) => Number(b.title.toLowerCase() === 'to do') - Number(a.title.toLowerCase() === 'to do'));
		notes = r.notes;
	}
	$effect(() => {
		app.listsVersion;
		app.memoryVersion;
		app.spaces;
		loadSpace(selected?.space ?? null);
	});

	function pick(key: string) {
		localStorage.setItem(LAST, key);
		remembered = key;
		confirmRemove = false;
		noteText = '';
		firstTask = '';
		goto(`?plan=${encodeURIComponent(key)}`, { reset: matchMedia('(max-width: 760px)').matches });
	}
	function back() {
		goto('/plans');
	}

	// Search: a plan matches by its name or details, or by words in its space's lists and notes (shown under it).
	const q = $derived(query.trim().toLowerCase());
	function hits(o: Occ): string[] {
		if (!q) return [];
		return o.searchText.flatMap((t) => t.split('\n')).filter((t) => t.toLowerCase().includes(q)).slice(0, 3);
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
	const planUrl = (o: Occ) => `/api/plans/${encodeURIComponent(o.key)}/${o.date.y}`;

	async function setStatus(o: Occ, status: string) {
		o.plan = { status };
		const r = await api.post(planUrl(o), { status });
		if (r.space && !o.space) {
			o.space = r.space.slug;
			await refreshSpaces();
		}
	}
	// Start planning: the occasion gets its space, with an empty To do list.
	async function start(o: Occ): Promise<{ todo: string; space: Space } | undefined> {
		busy = true;
		try {
			const r = await api.post(`${planUrl(o)}/start`, {});
			o.plan = { status: r.status };
			if (!o.space) {
				o.space = r.space.slug;
				toast(`Made a space for ${o.name}. Its tasks, lists and notes stay together there.`);
				await refreshSpaces();
			}
			return r;
		} catch (e) {
			toast((e as Error).message);
		} finally {
			busy = false;
		}
	}
	async function addFirstTask(o: Occ) {
		const text = firstTask.trim();
		if (!text) return;
		const r = await start(o);
		if (!r) return;
		await api.post(`/api/lists/${encodeURIComponent(r.todo)}`, { items: [text] });
		firstTask = '';
		app.listsVersion++;
	}
	async function chat(o: Occ) {
		const slug = o.space ?? (await start(o))?.space?.slug;
		sessionStorage.setItem('draft', `Let's plan ${o.name}.`);
		goto(slug ? `/spaces/${slug}?tab=Chat` : '/');
	}
	async function copyLastYear(o: Occ) {
		const r = await api.post(`${planUrl(o)}/copy-last-year`, {});
		toast(r.copied.length ? `Copied ${r.copied.length} task${r.copied.length === 1 ? '' : 's'} from last year` : 'Nothing to copy');
		app.listsVersion++;
		load();
	}
	async function saveBudget(value: string) {
		if (!space || value.trim() === space.budget) return;
		space = await api.patch(`/api/spaces/${space.slug}`, { budget: value.trim() });
	}
	async function addNote() {
		if (!noteText.trim() || !space) return;
		await api.post('/api/memory', { content: noteText.trim(), subject: space.name, kind: 'plan', spaceId: space.id });
		noteText = '';
		loadSpace(space.slug);
	}
	async function editNote(n: Note) {
		const t = prompt('Edit note', n.content)?.trim();
		if (!t || t === n.content) return;
		await api.patch(`/api/memory/${n.id}`, { content: t });
		loadSpace(space?.slug ?? null);
	}
	async function delNote(n: Note) {
		await api.del(`/api/memory/${n.id}`);
		toast('Note deleted');
		loadSpace(space?.slug ?? null);
	}
	// Only plans you added here or in Settings can be removed (birthdays live with People, holidays in Settings).
	const removable = (o: Occ) => o.kind === 'custom' || o.kind === 'anniversary';
	async function remove(o: Occ) {
		await api.del(`/api/occasions/${encodeURIComponent(o.key)}`);
		toast(o.space ? `Removed "${o.name}". Its space is under Spaces > Archived.` : `Removed "${o.name}"`);
		confirmRemove = false;
		if (remembered === o.key) localStorage.removeItem(LAST);
		await refreshSpaces();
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
			<input type="search" class="search" placeholder="Find a plan, list or note…" bind:value={query} onkeydown={searchKey} aria-label="Find a plan, list or note" />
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
					{#if loaded}<li class="small muted none">{q ? `No plan, list or note matches “${query}”.` : 'No plans yet. Add one with + New plan.'}</li>{/if}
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
								<select aria-label="Status for {o.name}" value={o.plan.status} onchange={(e) => setStatus(o, e.currentTarget.value)}>
									{#each Object.entries(statusLabel) as [v, l]}<option value={v}>{l}</option>{/each}
								</select>
							</label>
						</header>
						<div class="row actions">
							{#if o.space}
								<button class="primary" onclick={() => chat(o)}>Chat about this</button>
								<a class="btn" href="/spaces/{o.space}">Open space →</a>
							{:else}
								<button class="primary" disabled={busy} onclick={() => start(o)}>Start planning</button>
								<button onclick={() => chat(o)}>Chat about this</button>
							{/if}
							{#if removable(o)}
								{#if confirmRemove}
									<span class="confirm small">Remove this plan?{o.space ? ' Its space will be archived.' : ''}</span>
									<button class="ghost small" onclick={() => (confirmRemove = false)}>Keep</button>
									<button class="danger small" onclick={() => remove(o)}>Remove</button>
								{:else}
									<button class="ghost small remove" onclick={() => (confirmRemove = true)}>Remove plan</button>
								{/if}
							{/if}
						</div>

						{#if !o.space}
							<div class="empty-plan">
								<p class="muted">Nothing planned yet. Ideas: {o.planningHint}.</p>
								<p class="small muted">Starting gives {o.name} its own space, where its tasks, lists, notes and budget stay together.</p>
								<form class="row add" onsubmit={(e) => { e.preventDefault(); addFirstTask(o); }}>
									<input placeholder="Add a first task" bind:value={firstTask} aria-label="First task" />
									<button type="submit" disabled={!firstTask.trim() || busy}>Add</button>
								</form>
							</div>
						{:else if space && space.slug === o.space}
							{#if o.lastYearTodo}
								<div class="offer row">
									<span>Last year's plan had {o.lastYearTodo.count} task{o.lastYearTodo.count === 1 ? '' : 's'}.</span>
									<button class="small" onclick={() => copyLastYear(o)}>Copy last year's To do list</button>
								</div>
							{/if}
							<div class="cols">
								<div class="col">
									<h3>Lists</h3>
									<div class="stack lists">
										{#each lists as l (l.key)}<ListCard list={l} onchange={() => loadSpace(o.space)} />{/each}
										{#if !lists.length}<p class="small muted">No lists yet. Ideas: {o.planningHint}.</p>{/if}
										<button class="new-list small" onclick={() => (newList = true)}>+ New list</button>
									</div>
								</div>
								<div class="col">
									<label for="b-{o.key}"><h3>Budget</h3></label>
									<input id="b-{o.key}" class="budget" placeholder="$200" value={space.budget} onchange={(e) => saveBudget(e.currentTarget.value)} />
									<h3>Notes</h3>
									<form class="row add" onsubmit={(e) => { e.preventDefault(); addNote(); }}>
										<input placeholder="Ideas, who's coming, gift thoughts…" bind:value={noteText} aria-label="New note" />
										<button type="submit" disabled={!noteText.trim()}>Add</button>
									</form>
									<ul class="notes">
										{#each notes as n (n.id)}
											<li>
												<span class="note">{n.content}</span>
												<button class="ghost small" onclick={() => editNote(n)}>Edit</button>
												<button class="ghost small x" onclick={() => delNote(n)} aria-label="Delete note">×</button>
											</li>
										{:else}
											<li class="small muted">No notes yet. What you tell the assistant in this plan's chat is saved here too.</li>
										{/each}
									</ul>
								</div>
							</div>
						{/if}
					</article>
				{/key}
			{/if}
		</section>
	</div>
</div>

{#if newPlan}<NewPlanDialog onclose={() => (newPlan = false)} oncreated={created} />{/if}
{#if newList && space}<NewListDialog space={space.slug} onclose={() => (newList = false)} oncreated={() => loadSpace(space?.slug ?? null)} />{/if}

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
	.x { color: var(--muted); padding: 0.1rem 0.45rem; }
	.add { flex-wrap: nowrap; margin-top: 0.4rem; }
	.add input { flex: 1; }
	.empty-plan { margin-top: 0.8rem; }
	.empty-plan p { margin: 0.3rem 0; }
	.offer { margin-top: 0.8rem; padding: 0.55rem 0.8rem; border-radius: var(--radius-sm); background: var(--accent-soft); align-items: center; justify-content: space-between; }
	.lists { gap: 0.6rem; }
	.new-list { align-self: flex-start; }
	.budget { max-width: 12rem; }
	.notes { list-style: none; margin: 0.4rem 0 0; padding: 0; }
	.notes li { display: flex; align-items: center; gap: 0.3rem; padding: 0.35rem 0; border-bottom: 1px solid var(--border); }
	.notes li:last-child { border-bottom: 0; }
	.note { flex: 1; white-space: pre-wrap; }

	@media (max-width: 760px) {
		.layout { grid-template-columns: 1fr; }
		.picker { position: static; max-height: none; }
		.layout[data-view='picker'] .open { display: none; }
		.layout[data-view='plan'] .picker { display: none; }
		.back { display: inline-block; }
	}
</style>
