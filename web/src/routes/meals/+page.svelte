<script lang="ts">
	import { onMount } from 'svelte';
	import { goto } from '$app/navigation';
	import { api } from '#lib/api.ts';
	import { app, toast } from '#lib/state.svelte.ts';

	type Day = { date: string; meal: string; notes?: string; isNew?: boolean; ingredients?: string[] };
	type Plan = { weekStart: string; audience: 'adults' | 'kids'; status: string; days: Day[] };
	let plans = $state<Plan[]>([]);

	async function load() {
		plans = await api.get('/api/meals');
	}
	onMount(load);
	$effect(() => {
		app.mealsVersion;
		load();
	});

	const skylight = $derived(app.connectors.find((c) => c.id === 'skylight')?.connected);
	const weeks = $derived([...new Set(plans.map((p) => p.weekStart))].sort().reverse());
	const fmtDay = (d: string) => new Date(d + 'T12:00').toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' });

	function ask(text: string) {
		sessionStorage.setItem('draft', text);
		goto('/');
	}
	async function approve(p: Plan) {
		const r = await api.post(`/api/meals/${p.weekStart}/${p.audience}/status`, { status: 'approved' });
		const sk = r.skylight;
		const added: string[] = sk?.recipesAdded ?? [];
		const recipes = added.length ? ` Added ${added.length} new ${added.length === 1 ? 'recipe' : 'recipes'} to Skylight: ${added.join(', ')}.` : '';
		const problem = sk?.recipeProblem ? ` ${sk.recipeProblem}` : '';
		toast(sk?.sent ? `Approved. ${sk.sent} dinners added to Skylight's Meals.${recipes}${problem}` : sk?.error ? `Approved, but Skylight didn't get it: ${sk.error}` : 'Approved. Ask in chat to add the ingredients to the grocery list.', undefined, recipes || problem ? 12000 : undefined);
		load();
	}
</script>

<div class="page stack">
	<div class="row head">
		<h1>Meals</h1>
		<div class="row">
			<button class="primary" onclick={() => ask('Plan dinners for next week, one menu for the adults and one for the kids.')}>Plan next week</button>
			<button onclick={() => ask("Let's do the meal-planning interview.")}>Food preferences interview</button>
		</div>
	</div>
	<p class="muted">Two menus each week: one for the adults and one for the kids, with a couple of new foods to try (marked ✨).
		{#if app.settings.meals.calendarPlan && skylight}Approving a plan adds the week's dinners to Skylight's Meals, with a "Kids:" note when their dinner is different.{:else if app.settings.meals.calendarPlan}Connect Skylight to have approved plans added to Skylight's Meals.{/if}</p>

	{#each weeks as w}
		<h2>Week of {fmtDay(w)}</h2>
		<div class="grid two">
			{#each plans.filter((p) => p.weekStart === w) as p (p.audience)}
				<section class="card">
					<div class="row head">
						<h3>{p.audience === 'kids' ? 'Kids' : 'Adults'}</h3>
						<span class="chip" class:accent={p.status === 'approved'}>{p.status}</span>
					</div>
					<ul class="days">
						{#each p.days as d}
							<li>
								<span class="d">{fmtDay(d.date)}</span>
								<span>{d.meal}{d.isNew ? ' ✨' : ''}{#if d.notes}<br /><span class="small muted">{d.notes}</span>{/if}</span>
							</li>
						{/each}
					</ul>
					{#if p.status === 'draft'}<button onclick={() => approve(p)}>Approve</button>{/if}
				</section>
			{/each}
		</div>
	{:else}
		<div class="card empty">
			<p>No meal plans yet.</p>
			<p class="small">Start with the food interview so plans fit your family, then plan next week.</p>
		</div>
	{/each}
</div>

<style>
	.head { justify-content: space-between; }
	.head h3 { margin: 0; }
	.two { grid-template-columns: repeat(auto-fill, minmax(340px, 1fr)); }
	.days { list-style: none; padding: 0; margin: 0.5rem 0; }
	.days li { display: grid; grid-template-columns: 7rem 1fr; padding: 0.35rem 0; border-bottom: 1px solid var(--border); }
	.d { color: var(--muted); }
</style>
