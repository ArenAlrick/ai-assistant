<script lang="ts">
	import { goto } from '$app/navigation';
	import { api } from '#lib/api.ts';
	import { app, refreshNudges, toast, type Nudge } from '#lib/state.svelte.ts';

	let { nudge, onanswer }: { nudge: Nudge; onanswer?: (n: Nudge) => void } = $props();
	let busy = $state(false);

	const icon: Record<string, string> = { grocery: '🛒', grocery_list: '🛒', shopping_check: '🛒', meal_plan: '🍽️', occasion: '🎉', backup: '💾', calendar: '📅', event_prep: '📋' };

	async function act(action: 'done' | 'dismiss' | 'snooze') {
		busy = true;
		try {
			await api.post(`/api/nudges/${nudge.id}`, { action });
			app.nudges = app.nudges.filter((n) => n.id !== nudge.id);
			if (action === 'snooze') toast(`Snoozed for ${app.settings.notifications.snoozeHours} hours`);
		} catch (e) {
			toast((e as Error).message);
			refreshNudges();
		} finally {
			busy = false;
		}
	}
</script>

<article class="nudge" aria-label={nudge.title}>
	<div class="ic" aria-hidden="true">{icon[nudge.kind] ?? '💬'}</div>
	<div class="body">
		<h3>{nudge.title}</h3>
		<p class="text">{nudge.body}</p>
		{#if nudge.kind === 'grocery_list' && app.grocery.length}
			<p class="small muted">{app.grocery.length} items: {app.grocery.slice(0, 8).map((g) => g.text).join(', ')}{app.grocery.length > 8 ? '…' : ''}</p>
		{/if}
		<div class="row">
			{#if nudge.kind === 'backup'}<a class="btn primary" href="/settings?section=backups">Open Backups</a>{/if}
			{#if nudge.kind === 'meal_plan'}<button class="primary" disabled={busy} onclick={() => goto('/meals')}>Open Meals</button>
			{:else if onanswer}<button class="primary" disabled={busy} onclick={() => onanswer!(nudge)}>Answer</button>{/if}
			<button disabled={busy} onclick={() => act('snooze')}>Snooze</button>
			<button disabled={busy} onclick={() => act('done')}>Done</button>
			<button class="ghost" disabled={busy} onclick={() => act('dismiss')}>Dismiss</button>
		</div>
	</div>
</article>

<style>
	.nudge {
		display: flex; gap: 0.8rem; background: var(--surface); border: 1px solid var(--border);
		border-left: 4px solid var(--accent); border-radius: var(--radius); padding: 0.8rem 1rem; box-shadow: var(--shadow);
	}
	.ic { font-size: 1.4rem; line-height: 1.2; }
	.text { white-space: pre-line; }
	.body { flex: 1; min-width: 0; }
	h3 { margin: 0 0 0.2rem; }
	p { margin: 0 0 0.5rem; }
</style>
