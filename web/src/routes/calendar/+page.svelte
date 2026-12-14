<script lang="ts">
	import { onMount } from 'svelte';
	import { api } from '#lib/api.ts';
	import { app } from '#lib/state.svelte.ts';

	type Ev = { id: string; title: string; start: string; end: string | null; allDay: boolean; location: string | null; who: string[] };
	let occasions = $state<any[]>([]);
	let events = $state<Ev[]>([]);
	let error = $state('');
	let loading = $state(true);
	const skylight = $derived(app.connectors.find((c) => c.id === 'skylight')?.connected);

	const ymd = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

	onMount(async () => {
		occasions = (await api.get('/api/occasions')).filter((o: any) => o.daysLeft <= 120);
		const from = new Date();
		const to = new Date();
		to.setDate(to.getDate() + 15); // the next two weeks (the end date is exclusive)
		try {
			const r = await api.get(`/api/calendar/events?from=${ymd(from)}&to=${ymd(to)}`);
			events = r.events;
			error = r.error ?? '';
		} catch (e) {
			error = (e as Error).message;
		} finally {
			loading = false;
		}
	});

	const dayKey = (e: Ev) => (e.allDay ? e.start.slice(0, 10) : ymd(new Date(e.start)));
	const days = $derived([...new Set(events.map(dayKey))].sort());
	const dayLabel = (k: string) => {
		const d = new Date(k + 'T12:00');
		const today = ymd(new Date());
		const tmrw = new Date();
		tmrw.setDate(tmrw.getDate() + 1);
		if (k === today) return 'Today';
		if (k === ymd(tmrw)) return 'Tomorrow';
		return d.toLocaleDateString(undefined, { weekday: 'long', month: 'short', day: 'numeric' });
	};
	const time = (e: Ev) => (e.allDay ? 'All day' : new Date(e.start).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' }));
	const label = (d: any) => new Date(d.y, d.m - 1, d.d).toLocaleDateString(undefined, { weekday: 'short', month: 'long', day: 'numeric' });
</script>

<div class="page stack">
	<h1>Calendar</h1>

	<h2>Next two weeks</h2>
	{#if !skylight}
		<div class="card">
			<p>Connect Skylight to see the family calendar here. Google Calendar comes in a later update.</p>
			<a class="btn" href="/settings?section=connectors">Connect Skylight</a>
		</div>
	{:else if loading}
		<p class="muted">Loading your Skylight calendar…</p>
	{:else}
		{#if error}<p class="notice" role="status">Couldn't load Skylight events: {error}</p>{/if}
		{#each days as k}
			<section class="card day">
				<h3>{dayLabel(k)}</h3>
				<ul class="list">
					{#each events.filter((e) => dayKey(e) === k) as e (e.id)}
						<li>
							<span class="when">{time(e)}</span>
							<span>{e.title}{#if e.location}<span class="muted small"> · {e.location}</span>{/if}</span>
							<span class="muted small">{e.who.join(', ')}</span>
						</li>
					{/each}
				</ul>
			</section>
		{:else}
			{#if !error}<p class="muted">Nothing on the Skylight calendar for the next two weeks.</p>{/if}
		{/each}
	{/if}

	<h2>Birthdays and holidays (next 4 months)</h2>
	<ul class="card list">
		{#each occasions as o (o.key)}
			<li><span class="when">{label(o.date)}</span><span>{o.name}</span><span class="muted small">{o.daysLeft} days</span></li>
		{/each}
	</ul>
</div>

<style>
	.list { list-style: none; padding: 0.25rem var(--pad); margin: 0; }
	.day .list { padding: 0; }
	.day h3 { margin: 0 0 0.25rem; }
	.list li { display: grid; grid-template-columns: 12rem 1fr auto; gap: 0.5rem; padding: 0.5rem 0; border-bottom: 1px solid var(--border); }
	.day .list li { grid-template-columns: 6rem 1fr auto; }
	.list li:last-child { border-bottom: 0; }
	.when { color: var(--muted); }
	.notice { background: var(--warm-soft); border-radius: var(--radius-sm); padding: 0.6rem 0.8rem; }
	@media (max-width: 760px) {
		.list li, .day .list li { grid-template-columns: 1fr; gap: 0.1rem; }
	}
</style>
