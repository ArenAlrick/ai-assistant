<script lang="ts">
	import { onMount } from 'svelte';
	import { api } from '#lib/api.ts';

	let occasions = $state<any[]>([]);
	onMount(async () => (occasions = (await api.get('/api/occasions')).filter((o: any) => o.daysLeft <= 120)));
	const label = (d: any) => new Date(d.y, d.m - 1, d.d).toLocaleDateString(undefined, { weekday: 'short', month: 'long', day: 'numeric' });
</script>

<div class="page stack">
	<h1>Calendar</h1>
	<div class="card">
		<p>Your Skylight and Google calendars will show here once those connectors arrive in the next update. You'll be able to see family events next to the assistant's plans, and meal plans will be added to Skylight automatically.</p>
		<a class="btn" href="/settings?section=connectors">See connectors</a>
	</div>
	<h2>Birthdays and holidays (next 4 months)</h2>
	<ul class="card list">
		{#each occasions as o (o.key)}
			<li><span class="when">{label(o.date)}</span><span>{o.name}</span><span class="muted small">{o.daysLeft} days</span></li>
		{/each}
	</ul>
</div>

<style>
	.list { list-style: none; padding: 0.25rem var(--pad); margin: 0; }
	.list li { display: grid; grid-template-columns: 12rem 1fr auto; padding: 0.5rem 0; border-bottom: 1px solid var(--border); }
	.list li:last-child { border-bottom: 0; }
	.when { color: var(--muted); }
</style>
