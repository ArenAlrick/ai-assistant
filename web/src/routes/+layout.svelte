<script lang="ts">
	import '../app.css';
	import { onMount } from 'svelte';
	import { page } from '$app/state';
	import { api } from '#lib/api.ts';
	import { app, boot, toast, updateSettings } from '#lib/state.svelte.ts';
	import { GROUPS, MOBILE_TABS, TABS } from '#lib/nav.ts';
	import SpaceDialog from '#lib/components/SpaceDialog.svelte';
	import PinScreen from '#lib/components/PinScreen.svelte';
	import PhoneBanner from '#lib/components/PhoneBanner.svelte';
	import Welcome from '#lib/components/Welcome.svelte';
	import { refreshNudges, updateBadge } from '#lib/state.svelte.ts';

	let { children } = $props();
	let moreOpen = $state(false);
	let collapsed = $state(false);
	let newSpace = $state(false);
	const sideSpaces = $derived(app.spaces.filter((s) => s.id !== 1));

	onMount(() => {
		collapsed = localStorage.getItem('navCollapsed') === '1';
		boot();
		// Coming back to the Home Screen app: catch up on reminders answered elsewhere.
		const onVisible = () => {
			if (document.visibilityState === 'visible' && app.ready) refreshNudges().then(updateBadge).catch(() => {});
		};
		document.addEventListener('visibilitychange', onVisible);
		return () => document.removeEventListener('visibilitychange', onVisible);
	});

	function toggleNav() {
		collapsed = !collapsed;
		localStorage.setItem('navCollapsed', collapsed ? '1' : '0');
	}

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
			toast(
				r.method === 'xdg-open'
					? 'No app-mode browser found, so it opened in your browser.'
					: r.method === 'focused'
						? 'The desktop app was already open, so it was brought to the front.'
						: r.method === 'already-open'
							? 'The desktop app is already open. Look for its flashing title in your taskbar.'
							: 'Opening the desktop app…'
			);
		} catch (e) {
			toast((e as Error).message);
		}
	}
</script>

{#if app.needsPin}
	<PinScreen />
{:else}
<div class="shell" class:collapsed>
	<aside class="sidebar" aria-label="Main">
		<div class="side-head">
			<a class="brand" href="/" aria-label="{name} home" title={collapsed ? name : undefined}>
				<img src="/icon.svg" alt="" width="28" height="28" />
				<span class="label">{name}</span>
			</a>
		</div>
		<nav class="side-nav">
			{#each GROUPS as g}
				<div class="group">
					{#if g.label}<div class="group-label">{g.label}</div>{/if}
					{#each TABS.filter((t) => t.group === g.id) as t}
						<a href={t.href} class:active={active(t.href)} aria-current={active(t.href) ? 'page' : undefined} title={collapsed ? t.label : undefined}>
							<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d={t.icon} /></svg>
							<span class="label">{t.label}</span>
							{#if t.href === '/today' && app.nudges.length}<span class="count" aria-label="{app.nudges.length} waiting">{app.nudges.length}</span>{/if}
							{#if t.href === '/agents' && app.agentsNeedYou}<span class="count" aria-label="{app.agentsNeedYou} coding jobs need you">{app.agentsNeedYou}</span>{/if}
						</a>
					{/each}
				</div>
				{#if g.id === 'home'}
					<div class="group spaces">
						<div class="group-label row space-label">
							<span>Spaces</span>
							<button class="ghost plus" onclick={() => (newSpace = true)} aria-label="New space" title="New space">+</button>
						</div>
						{#if collapsed}
							<button class="ghost collapse" onclick={() => (newSpace = true)} aria-label="New space" title="New space">
								<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M12 5v14M5 12h14" /></svg>
							</button>
						{/if}
						{#each sideSpaces as s (s.id)}
							<a href="/spaces/{s.slug}" class:active={page.url.pathname === `/spaces/${s.slug}`} aria-current={page.url.pathname === `/spaces/${s.slug}` ? 'page' : undefined} title={collapsed ? s.name : undefined}>
								<span class="sdot" style:background={s.color} aria-hidden="true"></span>
								<span class="label">{s.name}</span>
							</a>
						{/each}
						<a href="/spaces" class="all-spaces" class:active={page.url.pathname === '/spaces'} title={collapsed ? 'All spaces' : undefined}>
							<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="3" width="7" height="7" rx="1" /><rect x="14" y="3" width="7" height="7" rx="1" /><rect x="3" y="14" width="7" height="7" rx="1" /><rect x="14" y="14" width="7" height="7" rx="1" /></svg>
							<span class="label">{sideSpaces.length ? 'All spaces' : 'Spaces'}</span>
						</a>
					</div>
				{/if}
			{/each}
		</nav>
		<div class="side-foot">
			{#each TABS.filter((t) => t.group === 'footer') as t}
				<a href={t.href} class:active={active(t.href)} aria-current={active(t.href) ? 'page' : undefined} title={collapsed ? t.label : undefined}>
					<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d={t.icon} /></svg>
					<span class="label">{t.label}</span>
				</a>
			{/each}
			<button class="ghost collapse" onclick={toggleNav} aria-expanded={!collapsed} aria-label={collapsed ? 'Expand sidebar' : 'Collapse sidebar'} title={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}>
				<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="3" width="18" height="18" rx="2" /><path d="M9 3v18" /><path d={collapsed ? 'm14 9 3 3-3 3' : 'm16 15-3-3 3-3'} /></svg>
				<span class="label">Collapse</span>
			</button>
		</div>
	</aside>

	<div class="content">
	<header class="topbar">
		<a class="brand mobile-brand" href="/" aria-label="{name} home">
			<img src="/icon.svg" alt="" width="26" height="26" />
			<span>{name}</span>
		</a>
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

	{#if app.remote && app.ready}<PhoneBanner />{/if}

	{#if app.offline}
		<div class="offline" role="status">Can't reach the assistant service. Retrying… If this lasts, quit the app (from its icon by the clock) and open it again.</div>
	{/if}

	<main>
		{#if app.ready}
			{@render children()}
		{:else if !app.offline}
			<div class="empty">Starting…</div>
		{/if}
	</main>

	</div>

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
				<a href="/spaces" onclick={() => (moreOpen = false)}>Spaces</a>
			</div>
		{/if}
	</nav>

	{#if newSpace}<SpaceDialog onclose={() => (newSpace = false)} />{/if}
	{#if app.ready && app.welcome && !app.remote}<Welcome />{/if}

	<div class="toasts" aria-live="polite">
		{#each app.toasts as t (t.id)}
			<div class="toast">
				<span>{t.text}</span>
				{#if t.undo}<button class="ghost" onclick={() => { t.undo!(); app.toasts = app.toasts.filter((x) => x.id !== t.id); }}>Undo</button>{/if}
			</div>
		{/each}
	</div>
</div>
{/if}

<style>
	.shell { min-height: 100vh; display: grid; grid-template-columns: 232px 1fr; transition: grid-template-columns 0.18s ease; }
	.shell.collapsed { grid-template-columns: 64px 1fr; }
	.content { display: flex; flex-direction: column; min-width: 0; }

	.sidebar {
		position: sticky; top: 0; height: 100vh; display: flex; flex-direction: column;
		background: var(--surface); border-right: 1px solid var(--border); padding: 0.6rem 0.6rem 0.75rem; overflow: hidden;
	}
	.side-head { padding: 0.2rem 0.35rem 0.9rem; }
	.brand { display: flex; align-items: center; gap: 0.6rem; font-weight: 700; color: var(--text); text-decoration: none; white-space: nowrap; }
	.side-nav { flex: 1; overflow-y: auto; display: flex; flex-direction: column; gap: 0.9rem; scrollbar-width: thin; }
	.group { display: flex; flex-direction: column; gap: 0.1rem; }
	.group-label { font-size: 0.72rem; text-transform: uppercase; letter-spacing: 0.06em; color: var(--muted); padding: 0 0.7rem 0.25rem; white-space: nowrap; }
	.sidebar a, .collapse {
		display: flex; align-items: center; gap: 0.7rem; padding: 0.5rem 0.7rem; border-radius: var(--radius-sm);
		color: var(--muted); text-decoration: none; font-weight: 500; white-space: nowrap; position: relative; width: 100%; text-align: left;
	}
	.sidebar a svg, .collapse svg { flex: none; }
	.side-nav a:hover, .side-foot a:hover, .collapse:hover { background: var(--surface-2); color: var(--text); }
	.side-nav a.active, .side-foot a.active { background: var(--accent-soft); color: var(--text); }
	.side-nav a.active::before, .side-foot a.active::before {
		content: ''; position: absolute; left: -0.6rem; top: 0.45rem; bottom: 0.45rem; width: 3px; border-radius: 0 3px 3px 0; background: var(--accent);
	}
	.count { margin-left: auto; background: var(--danger); color: #fff; font-size: 0.7rem; min-width: 1.2rem; height: 1.2rem; border-radius: 999px; display: grid; place-items: center; padding: 0 0.3rem; }
	.space-label { justify-content: space-between; flex-wrap: nowrap; padding-right: 0.35rem; }
	.plus { padding: 0 0.4rem; line-height: 1.3; font-size: 1rem; border: 1px solid var(--border); border-radius: 6px; color: var(--muted); }
	.plus:hover { color: var(--text); background: var(--surface-2); }
	.sdot { width: 0.7rem; height: 0.7rem; margin: 0 0.3rem 0 0.3rem; border-radius: 3px; }
	.all-spaces { font-size: 0.9rem; }
	.collapsed .space-label { display: none; }
	.side-foot { display: flex; flex-direction: column; gap: 0.1rem; border-top: 1px solid var(--border); padding-top: 0.6rem; }
	.collapsed .label, .collapsed .group-label { display: none; }
	.collapsed .group-label + a { margin-top: 0; }
	.collapsed .group { border-top: 1px solid var(--border); padding-top: 0.6rem; }
	.collapsed .group:first-child { border-top: 0; padding-top: 0; }
	.collapsed .sidebar a, .collapsed .collapse { justify-content: center; padding: 0.55rem; }
	.collapsed .side-head { padding: 0.2rem 0 0.9rem; display: flex; justify-content: center; }
	.collapsed .count { position: absolute; top: 0.1rem; right: 0.1rem; min-width: 1rem; height: 1rem; font-size: 0.62rem; }

	.topbar {
		position: sticky; top: 0; z-index: 10;
		display: flex; align-items: center; gap: 1rem;
		padding: 0.55rem var(--pad);
		background: color-mix(in srgb, var(--bg) 92%, transparent);
		backdrop-filter: blur(8px);
		border-bottom: 1px solid var(--border);
	}
	.mobile-brand { display: none; }
	.actions { display: flex; align-items: center; gap: 0.35rem; margin-left: auto; }
	/* On desktop the sidebar's Today count replaces the bell. */
	.bell { position: relative; color: var(--text); padding: 0.4rem; display: none; border-radius: 999px; }
	.bell:hover { background: var(--surface-2); }
	.badge {
		position: absolute; top: -2px; right: -4px; background: var(--danger); color: #fff;
		font-size: 0.7rem; min-width: 1.15rem; height: 1.15rem; border-radius: 999px; display: grid; place-items: center; padding: 0 0.25rem;
	}
	.icon { padding: 0.4rem; border-radius: 999px; }
	main { flex: 1; }
	/* Full-screen chat: the page fits the visible screen exactly (dvh follows the phone's
	   toolbars and banners), so the message box always sits at the bottom, never below it. */
	.shell:has(:global(.chat.full)) { height: 100vh; height: 100dvh; min-height: 0; overflow: hidden; }
	.shell:has(:global(.chat.full)) .content { display: flex; flex-direction: column; min-height: 0; }
	.shell:has(:global(.chat.full)) main { min-height: 0; display: flex; flex-direction: column; }
	.offline { background: var(--warm-soft); padding: 0.5rem var(--pad); text-align: center; }
	.bottombar { display: none; }
	.toasts { position: fixed; bottom: 1rem; left: 50%; transform: translateX(-50%); display: flex; flex-direction: column; gap: 0.5rem; z-index: 50; }
	.toast {
		background: var(--text); color: var(--bg); border-radius: var(--radius-sm); padding: 0.55rem 0.9rem;
		display: flex; gap: 0.75rem; align-items: center; box-shadow: var(--shadow); max-width: 90vw;
	}
	.toast button { color: var(--bg); text-decoration: underline; padding: 0; }

	@media (prefers-reduced-motion: reduce) { .shell { transition: none; } }

	@media (max-width: 760px) {
		.shell, .shell.collapsed { display: flex; flex-direction: column; }
		.sidebar, .desktop { display: none; }
		.mobile-brand, .bell { display: inline-flex; }
		.content { flex: 1; }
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
