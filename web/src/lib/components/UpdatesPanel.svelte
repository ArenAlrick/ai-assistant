<script lang="ts">
	// Settings > About, in the installed desktop app: the version, update news, and Check / Restart buttons.
	// The app itself checks at startup and every 6 hours; this only shows where that stands.
	import { onMount } from 'svelte';
	import { api } from '#lib/api.ts';
	import { app, toast, type UpdateStatus } from '#lib/state.svelte.ts';

	let busy = $state(false);
	const u = $derived(app.update);

	onMount(async () => {
		try {
			app.update = await api.get<UpdateStatus>('/api/desktop/updates');
		} catch {
			/* shown as "not checked yet" */
		}
	});

	async function check() {
		busy = true;
		try {
			app.update = await api.post<UpdateStatus>('/api/desktop/updates/check');
			if (app.update?.state === 'none') toast("You're on the newest version.");
		} catch (e) {
			toast((e as Error).message);
		} finally {
			busy = false;
		}
	}
	async function install() {
		await api.post('/api/desktop/updates/install');
		toast('Restarting to finish the update…');
	}
</script>

<div class="card stack">
	<h3>Updates</h3>
	{#if u?.state === 'ready'}
		<p>Version {u.version} is downloaded and ready. Restarting takes a few seconds; nothing you've saved is lost.</p>
		<div class="row"><button class="primary" onclick={install}>Restart now</button></div>
	{:else if u?.state === 'manual'}
		<p>Version {u.version} is out. On a Mac, updates are installed by hand for now: download it, open the file, and drag the app to Applications to replace this one.</p>
		<div class="row"><a class="btn primary" href={u.url} target="_blank" rel="noopener noreferrer">Download version {u.version} ↗</a></div>
	{:else if u?.state === 'downloading'}
		<p>Downloading version {u.version}{u.percent ? ` (${Math.round(u.percent)}%)` : ''}. It asks to restart when it's ready.</p>
	{:else if u?.state === 'available'}
		<p>Version {u.version} is out and downloading.</p>
	{:else if u?.state === 'checking' || busy}
		<p>Checking for updates…</p>
	{:else if u?.state === 'none'}
		<p>You're on the newest version.</p>
	{:else if u?.state === 'error'}
		<p>The last check didn't work: {u.error}</p>
	{:else}
		<p>The app checks for updates when it starts and every 6 hours.</p>
	{/if}
	{#if u?.state !== 'ready'}
		<div class="row"><button onclick={check} disabled={busy || u?.state === 'checking' || u?.state === 'downloading'}>Check for updates</button></div>
	{/if}
</div>
