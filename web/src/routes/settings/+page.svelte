<script lang="ts">
	import { page } from '$app/state';
	import { goto } from '$app/navigation';
	import { onMount } from 'svelte';
	import { api } from '#lib/api.ts';
	import { app, phoneWord, toast } from '#lib/state.svelte.ts';
	import SettingField from '#lib/components/SettingField.svelte';
	import Connectors from '#lib/components/Connectors.svelte';
	import People from '#lib/components/People.svelte';
	import BackupsPanel from '#lib/components/BackupsPanel.svelte';
	import PrivacyPanel from '#lib/components/PrivacyPanel.svelte';
	import PhonesPanel from '#lib/components/PhonesPanel.svelte';
	import ThisPhone from '#lib/components/ThisPhone.svelte';
	import UpdatesPanel from '#lib/components/UpdatesPanel.svelte';

	// On a phone, Connectors and backups stay on the computer, and "This iPhone" (or "This phone") comes first.
	const current = $derived(page.url.searchParams.get('section') ?? (app.remote ? 'phone' : 'connectors'));
	const section = $derived(app.schema.find((s) => s.id === current));
	let health = $state<any>(null);

	async function loadExtras() {
		if (current === 'about') health = await api.get('/api/health');
	}
	onMount(loadExtras);
	$effect(() => {
		current;
		loadExtras();
	});

	const nav = $derived(
		app.remote
			? [{ id: 'phone', title: `This ${phoneWord()}` }, ...app.schema.filter((s) => s.id !== 'backups').map((s) => ({ id: s.id, title: s.title })), { id: 'about', title: 'About' }]
			: [{ id: 'connectors', title: 'Connectors' }, ...app.schema.map((s) => ({ id: s.id, title: s.title })), { id: 'about', title: 'About' }]
	);
</script>

<div class="page settings">
	<aside>
		<h1>Settings</h1>
		<nav aria-label="Settings sections">
			{#each nav as n}
				<a href="/settings?section={n.id}" class:active={current === n.id} data-sveltekit-replacestate>{n.title}</a>
			{/each}
		</nav>
		<select class="mobile-nav" aria-label="Settings section" value={current} onchange={(e) => goto(`/settings?section=${e.currentTarget.value}`)}>
			{#each nav as n}<option value={n.id}>{n.title}</option>{/each}
		</select>
	</aside>

	<section class="content">
		{#if current === 'connectors'}
			<h2>Connectors</h2>
			<p class="muted">Link the services the assistant works with. Each one walks you through setup, and you can test, switch accounts or disconnect any time.</p>
			<Connectors />
			<PhonesPanel />
		{:else if current === 'phone' && app.remote}
			<h2>This {phoneWord()}</h2>
			<p class="muted">Notifications and sign-in for this phone.</p>
			<ThisPhone />
		{:else if (current === 'connectors' || current === 'backups') && app.remote}
			<h2>On the computer only</h2>
			<p class="muted">Connectors, the PIN and backups can only be changed on the computer.</p>
		{:else if current === 'about'}
			<h2>About</h2>
			{#if health}
				<div class="card stack">
					<p>Version {health.version} · running for {Math.round(health.uptimeSec / 60)} minutes · using {health.memoryMb} MB of memory</p>
					{#if health.scheduler}<p class="small muted">Next scheduler check: {new Date(health.scheduler.nextTick).toLocaleString()}</p>{/if}
					{#if health.lastDaily}<p class="small muted">Last nightly upkeep: {new Date(health.lastDaily.at).toLocaleString()}</p>{/if}
				</div>
			{/if}
			{#if app.system.desktopApp && !app.remote}
				<br />
				<UpdatesPanel />
			{/if}
		{:else if section}
			<h2>{section.title}</h2>
			<p class="muted">{section.description}</p>
			{#if section.id === 'occasions'}
				<div class="card"><h3>Family</h3><People /></div>
				<br />
			{/if}
			{#if section.id === 'models' && app.usage}
				<div class="card usage">
					<p><strong>${app.usage.costUsd.toFixed(2)}</strong> of ${app.usage.capUsd} used this month ({app.usage.calls} requests)</p>
					<div class="bar" role="progressbar" aria-valuenow={Math.round(app.usage.percent)} aria-valuemin="0" aria-valuemax="100"><span style="width: {Math.min(100, app.usage.percent)}%"></span></div>
				</div>
				<br />
			{/if}
			<div class="card">
				{#each section.fields as f (f.path)}<SettingField field={f} />{/each}
			</div>
			{#if section.id === 'backups'}
				<br />
				<BackupsPanel />
			{/if}
			{#if section.id === 'privacy'}
				<br />
				<PrivacyPanel />
			{/if}
		{/if}
	</section>
</div>

<style>
	.settings { display: grid; grid-template-columns: 220px 1fr; gap: 2rem; }
	aside nav { display: flex; flex-direction: column; gap: 0.15rem; position: sticky; top: 5rem; }
	aside a { padding: 0.45rem 0.75rem; border-radius: var(--radius-sm); color: var(--text); text-decoration: none; }
	aside a:hover { background: var(--surface-2); }
	aside a.active { background: var(--accent-soft); font-weight: 600; }
	.mobile-nav { display: none; }
	.content { min-width: 0; }
	.bar { height: 8px; background: var(--chip); border-radius: 999px; overflow: hidden; }
	.bar span { display: block; height: 100%; background: var(--accent); }
	@media (max-width: 760px) {
		.settings { grid-template-columns: 1fr; gap: 0.5rem; }
		aside nav { display: none; }
		.mobile-nav { display: block; }
	}
</style>
