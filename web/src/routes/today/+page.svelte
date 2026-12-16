<script lang="ts">
	import { onMount, tick } from 'svelte';
	import { page } from '$app/state';
	import { api } from '#lib/api.ts';
	import { app } from '#lib/state.svelte.ts';
	import NudgeCard from '#lib/components/NudgeCard.svelte';
	import AboutYouCard from '#lib/components/AboutYouCard.svelte';

	let occasions = $state<any[]>([]);
	let meals = $state<any[]>([]);
	let upcoming = $state<any[]>([]);
	let fresh = $state(false);

	async function load() {
		[occasions, meals, upcoming] = await Promise.all([
			api.get('/api/occasions'),
			api.get('/api/meals'),
			api.get('/api/nudges').then((r) => r.upcoming)
		]);
	}
	onMount(load);
	// Backups are managed on the computer, so the phone doesn't ask.
	onMount(async () => {
		if (!app.remote) fresh = (await api.get('/api/backups')).freshInstall;
	});

	// Tapping a reminder's notification opens Today at that reminder.
	const focusId = $derived(Number(page.url.searchParams.get('nudge')) || null);
	$effect(() => {
		if (!focusId) return;
		tick().then(() => document.getElementById(`nudge-${focusId}`)?.scrollIntoView({ block: 'center', behavior: 'smooth' }));
	});
	async function dismissFresh() {
		fresh = false;
		await api.post('/api/backups/fresh/dismiss');
	}
	$effect(() => {
		app.plansVersion;
		app.mealsVersion;
		load();
	});

	const todayStr = new Date().toLocaleDateString('en-CA');
	const thisWeek = $derived(meals.filter((p) => p.days.some((d: any) => d.date >= todayStr)).slice(0, 2));
	const statusLabel: Record<string, string> = { not_started: 'Not started', planning: 'Planning', ready: 'Ready', skipped: 'Skipped' };
	const dateLabel = (d: { y: number; m: number; d: number }) => new Date(d.y, d.m - 1, d.d).toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' });
</script>

<div class="page stack">
	<h1>Today</h1>

	{#if fresh}
		<section class="card fresh">
			<h2>Moving from another computer?</h2>
			<p>If you have a backup of the assistant, on a NAS, another computer or a drive, restore it to bring back memories, lists, plans and settings.</p>
			<div class="row">
				<a class="btn primary" href="/settings?section=backups">Restore from a backup</a>
				<button class="ghost" onclick={dismissFresh}>No, start fresh</button>
			</div>
		</section>
	{/if}

	<AboutYouCard compact />

	<section class="stack">
		<h2>Waiting for you</h2>
		{#each app.nudges as n (n.id)}
			<div id="nudge-{n.id}" class:focus={n.id === focusId}><NudgeCard nudge={n} /></div>
		{:else}
			<p class="muted">Nothing waiting. Next up: {upcoming[0] ? `${upcoming[0].title} (${new Date(upcoming[0].dueAt).toLocaleString(undefined, { weekday: 'short', hour: 'numeric', minute: '2-digit' })})` : 'nothing scheduled'}.</p>
		{/each}
	</section>

	<div class="grid">
		<section class="card">
			<div class="row head"><h2>Grocery list</h2><a href="/lists">Open</a></div>
			{#each app.grocery.slice(0, 12) as g (g.id)}<div class="small">• {g.text}</div>{:else}<p class="muted small">Empty.</p>{/each}
			{#if app.grocery.length > 12}<p class="small muted">and {app.grocery.length - 12} more</p>{/if}
		</section>

		<section class="card">
			<div class="row head"><h2>Coming up</h2><a href="/plans">All plans</a></div>
			{#each occasions.slice(0, 6) as o (o.key)}
				<div class="occ row">
					<span class="days" class:soon={o.daysLeft <= 14}>{o.daysLeft === 0 ? 'Today' : `${o.daysLeft}d`}</span>
					<span class="grow">{o.name}<br /><span class="small muted">{dateLabel(o.date)}</span></span>
					<span class="chip" class:accent={o.plan.status === 'ready'} class:warm={o.plan.status === 'not_started' && o.daysLeft <= 60}>{statusLabel[o.plan.status]}</span>
				</div>
			{/each}
		</section>

		<section class="card">
			<div class="row head"><h2>This week's dinners</h2><a href="/meals">Meals</a></div>
			{#each thisWeek as p}
				<h3 class="small">{p.audience === 'kids' ? 'Kids' : 'Adults'}</h3>
				{#each p.days as d}<div class="small">{new Date(d.date + 'T12:00').toLocaleDateString(undefined, { weekday: 'short' })}: {d.skip ? ({ out: 'Eating out', leftovers: 'Leftovers', skip: 'No dinner' } as Record<string, string>)[d.skip] : d.meal}{d.isNew ? ' ✨' : ''}</div>{/each}
			{:else}
				<p class="muted small">No plan yet. Ask in Chat: "plan dinners for next week".</p>
			{/each}
		</section>

		{#if app.usage}
			<section class="card">
				<h2>AI budget</h2>
				<p><strong>${app.usage.costUsd.toFixed(2)}</strong> <span class="muted">of ${app.usage.capUsd} this month</span></p>
				<div class="bar"><span style="width: {Math.min(100, app.usage.percent)}%"></span></div>
			</section>
		{/if}
	</div>
</div>

<style>
	.focus { border-radius: var(--radius); outline: 2px solid var(--accent); outline-offset: 3px; }
	.fresh { border-left: 4px solid var(--accent); }
	.fresh h2 { margin-top: 0; }
	.head { justify-content: space-between; }
	.head h2 { margin: 0; }
	.occ { padding: 0.4rem 0; border-bottom: 1px solid var(--border); flex-wrap: nowrap; }
	.occ:last-child { border-bottom: 0; }
	.grow { flex: 1; }
	.days { min-width: 3rem; font-weight: 700; color: var(--muted); }
	.days.soon { color: var(--danger); }
	h3.small { margin: 0.6rem 0 0.2rem; }
	.bar { height: 8px; background: var(--chip); border-radius: 999px; overflow: hidden; }
	.bar span { display: block; height: 100%; background: var(--accent); }
</style>
