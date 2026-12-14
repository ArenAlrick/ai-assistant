<script lang="ts">
	import '../app.css';
	import { onMount } from 'svelte';
	import { page } from '$app/state';
	import { api } from '#lib/api.ts';
	import { app, boot, toast, updateSettings } from '#lib/state.svelte.ts';
	import { MOBILE_TABS, TABS } from '#lib/nav.ts';

	let { children } = $props();
	let moreOpen = $state(false);

	onMount(() => {
		boot();
	});

	const active = (href: string) => (href === '/' ? page.url.pathname === '/' : page.url.pathname.startsWith(href));
	const name = $derived(app.settings?.general.assistantName || 'Assistant');
	const themeOrder = ['system', 'light', 'dark'] as const;
	const themeLabel: Record<string, string> = { system: 'Theme: system', light: 'Theme: light', dark: 'Theme: dark' };

	async function cycleTheme() {
		const cur = app.settings.appearance.theme as (typeof themeOrder)[number];
		const next = themeOrder[(themeOrder.indexOf(cur) + 1) % themeOrder.length];
		await updateSettings({ 'appearance.theme': next });
	}

	async function openDesktop() {
		try {
			const r = await api.post('/api/desktop/open');
			toast(r.method === 'xdg-open' ? 'No app-mode browser found, so it opened in your browser.' : 'Opening the desktop app…');
		} catch (e) {
			toast((e as Error).message);
		}
	}
</script>

<div class="shell">
	<header class="topbar">
		<a class="brand" href="/" aria-label="{name} home">
			<img src="/icon.svg" alt="" width="28" height="28" />
			<span>{name}</span>
		</a>
		<nav class="tabs" aria-label="Main">
			{#each TABS as t}
				<a href={t.href} class:active={active(t.href)} aria-current={active(t.href) ? 'page' : undefined}>{t.label}</a>
			{/each}
		</nav>
		<div class="actions">
			<a class="bell" href="/today" aria-label="{app.nudges.length} reminders waiting" title="Reminders waiting">
				<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M6 8a6 6 0 1 1 12 0c0 7 3 9 3 9H3s3-2 3-9" /><path d="M10.3 21a1.94 1.94 0 0 0 3.4 0" /></svg>
				{#if app.nudges.length}<span class="badge">{app.nudges.length}</span>{/if}
			</a>
			{#if app.settings}
				<button class="ghost icon" onclick={cycleTheme} title={themeLabel[app.settings.appearance.theme]} aria-label={themeLabel[app.settings.appearance.theme]}>
					{#if app.settings.appearance.theme === 'dark'}
						<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8z" /></svg>
					{:else if app.settings.appearance.theme === 'light'}
						<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><circle cx="12" cy="12" r="4" /><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4" /></svg>
					{:else}
						<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><rect x="3" y="4" width="18" height="12" rx="2" /><path d="M8 20h8M12 16v4" /></svg>
					{/if}
				</button>
			{/if}
			{#if !app.isAppWindow}
				<button class="primary desktop" onclick={openDesktop}>
					<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><rect x="3" y="4" width="18" height="14" rx="2" /><path d="M3 8h18" /></svg>
					<span>Open desktop app</span>
				</button>
			{/if}
		</div>
	</header>

	{#if app.offline}
		<div class="offline" role="status">Can't reach the assistant service. Retrying… If this lasts, run <code>./start-assistant.sh</code>.</div>
	{/if}

	<main>
		{#if app.ready}
			{@render children()}
		{:else if !app.offline}
			<div class="empty">Starting…</div>
		{/if}
	</main>

	<nav class="bottombar" aria-label="Main (mobile)">
		{#each TABS.filter((t) => MOBILE_TABS.includes(t.label)) as t}
			<a href={t.href} class:active={active(t.href)}>{t.label}</a>
		{/each}
		<button class="ghost" onclick={() => (moreOpen = !moreOpen)} aria-expanded={moreOpen}>More</button>
		{#if moreOpen}
			<div class="more card">
				{#each TABS.filter((t) => !MOBILE_TABS.includes(t.label)) as t}
					<a href={t.href} onclick={() => (moreOpen = false)}>{t.label}</a>
				{/each}
			</div>
		{/if}
	</nav>

	<div class="toasts" aria-live="polite">
		{#each app.toasts as t (t.id)}
			<div class="toast">
				<span>{t.text}</span>
				{#if t.undo}<button class="ghost" onclick={() => { t.undo!(); app.toasts = app.toasts.filter((x) => x.id !== t.id); }}>Undo</button>{/if}
			</div>
		{/each}
	</div>
</div>

<style>
	.shell { min-height: 100vh; display: flex; flex-direction: column; }
	.topbar {
		position: sticky; top: 0; z-index: 10;
		display: flex; align-items: center; gap: 1rem;
		padding: 0.55rem var(--pad);
		background: color-mix(in srgb, var(--surface) 92%, transparent);
		backdrop-filter: blur(8px);
		border-bottom: 1px solid var(--border);
	}
	.brand { display: flex; align-items: center; gap: 0.5rem; font-weight: 700; color: var(--text); text-decoration: none; white-space: nowrap; }
	.tabs { display: flex; gap: 0.15rem; overflow-x: auto; flex: 1; scrollbar-width: none; }
	.tabs a {
		padding: 0.4rem 0.75rem; border-radius: 999px; color: var(--muted); text-decoration: none; white-space: nowrap; font-weight: 500;
	}
	.tabs a:hover { background: var(--surface-2); color: var(--text); }
	.tabs a.active { background: var(--accent-soft); color: var(--text); }
	.actions { display: flex; align-items: center; gap: 0.35rem; margin-left: auto; }
	.bell { position: relative; color: var(--text); padding: 0.4rem; display: inline-flex; border-radius: 999px; }
	.bell:hover { background: var(--surface-2); }
	.badge {
		position: absolute; top: -2px; right: -4px; background: var(--danger); color: #fff;
		font-size: 0.7rem; min-width: 1.15rem; height: 1.15rem; border-radius: 999px; display: grid; place-items: center; padding: 0 0.25rem;
	}
	.icon { padding: 0.4rem; border-radius: 999px; }
	main { flex: 1; }
	.offline { background: var(--warm-soft); padding: 0.5rem var(--pad); text-align: center; }
	.bottombar { display: none; }
	.toasts { position: fixed; bottom: 1rem; left: 50%; transform: translateX(-50%); display: flex; flex-direction: column; gap: 0.5rem; z-index: 50; }
	.toast {
		background: var(--text); color: var(--bg); border-radius: var(--radius-sm); padding: 0.55rem 0.9rem;
		display: flex; gap: 0.75rem; align-items: center; box-shadow: var(--shadow); max-width: 90vw;
	}
	.toast button { color: var(--bg); text-decoration: underline; padding: 0; }

	@media (max-width: 760px) {
		.tabs, .desktop { display: none; }
		.bottombar {
			display: flex; position: sticky; bottom: 0; justify-content: space-around;
			background: var(--surface); border-top: 1px solid var(--border);
			padding: 0.4rem 0 calc(0.4rem + env(safe-area-inset-bottom));
		}
		.bottombar a, .bottombar > button { color: var(--muted); text-decoration: none; padding: 0.4rem 0.6rem; font-weight: 500; }
		.bottombar a.active { color: var(--accent); }
		.more { position: absolute; bottom: 3.4rem; right: 0.5rem; display: flex; flex-direction: column; gap: 0.4rem; padding: 0.75rem; }
		.more a { color: var(--text); text-decoration: none; padding: 0.3rem 0.5rem; }
		.toasts { bottom: 4.5rem; }
	}
</style>
