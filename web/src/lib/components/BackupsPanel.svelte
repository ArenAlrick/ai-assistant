<script lang="ts">
	// Settings > Backups, below the fields: how the last backup went, the network folder, and every
	// backup (on this computer and in the network folder) with a Restore button.
	import { onMount } from 'svelte';
	import { api } from '#lib/api.ts';
	import { toast } from '#lib/state.svelte.ts';
	import BackupNetworkDialog from './BackupNetworkDialog.svelte';

	type Entry = { name: string; where: 'local' | 'network'; bytes: number; at: string; beforeRestore: boolean };
	type Info = {
		local: Entry[];
		network: (Record<string, any> & { location: string; savedAt: string }) | null;
		status: { lastLocal?: { at: string }; lastNetwork?: { at: string }; lastError?: { at: string; where: string; message: string } };
		freshInstall: boolean;
		restoredAt: string | null;
	};

	let info = $state<Info | null>(null);
	let net = $state<{ items: Entry[]; error?: string; loading: boolean }>({ items: [], loading: false });
	let tab = $state<'local' | 'network'>('local');
	let wizard = $state(false);
	let busy = $state('');
	let confirmRestore = $state<Entry | null>(null);
	let restoring = $state<'' | 'waiting' | 'manual'>('');
	let restoreDlg = $state<HTMLDialogElement>();

	async function load() {
		info = await api.get('/api/backups');
		if (info?.network) loadNetwork();
	}
	async function loadNetwork() {
		net.loading = true;
		try {
			const r = await api.get('/api/backups/network');
			net = { items: r.items, error: r.error, loading: false };
		} catch (e) {
			net = { items: [], error: (e as Error).message, loading: false };
		}
	}
	onMount(load);

	async function backupNow() {
		busy = 'run';
		try {
			const r = await api.post('/api/backups/run');
			if (r.localError) toast(`Backup failed: ${r.localError}`);
			else if (r.networkError) toast(`Saved on this computer, but the network copy failed: ${r.networkError}`);
			else toast(r.network ? 'Backup saved here and in the network folder' : 'Backup saved');
			await load();
		} finally {
			busy = '';
		}
	}

	async function test() {
		busy = 'test';
		try {
			const r = await api.post('/api/backups/network/test', {});
			toast(r.ok ? `✓ ${r.message}` : `✗ ${r.message}`);
		} finally {
			busy = '';
		}
	}

	async function turnOff() {
		if (!confirm('Stop copying backups to the network folder? Backups already there stay where they are.')) return;
		await api.del('/api/backups/network');
		tab = 'local';
		await load();
	}

	function askRestore(e: Entry) {
		confirmRestore = e;
		queueMicrotask(() => restoreDlg?.showModal());
	}

	async function restore() {
		const e = confirmRestore!;
		busy = 'restore';
		try {
			const r = await api.post('/api/backups/restore', { where: e.where, name: e.name });
			restoreDlg?.close();
			if (r.restarting) {
				restoring = 'waiting';
				waitForRestart();
			} else restoring = 'manual';
		} catch (err) {
			toast((err as Error).message);
		} finally {
			busy = '';
		}
	}

	/** The service restarts to swap the backup in; reload once it answers again. */
	async function waitForRestart() {
		await new Promise((r) => setTimeout(r, 2000));
		for (let i = 0; i < 60; i++) {
			try {
				const h = await fetch('/api/health').then((r) => r.json());
				if (h.uptimeSec < 60) return location.reload();
			} catch { /* still restarting */ }
			await new Promise((r) => setTimeout(r, 1000));
		}
		restoring = 'manual';
	}

	const when = (iso: string) => new Date(iso).toLocaleString(undefined, { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
	const size = (b: number) => (b > 1048576 ? `${(b / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(b / 1024))} KB`);
	const list = $derived(tab === 'local' ? (info?.local ?? []) : net.items);
</script>

{#if info}
	<div class="card stack status">
		<div class="row head"><h3>Status</h3><button disabled={!!busy} onclick={backupNow}>{busy === 'run' ? 'Backing up…' : 'Back up now'}</button></div>
		{#if info.status.lastError}
			<p class="bad" role="alert">✗ {info.status.lastError.where === 'network' ? 'The network copy' : 'The backup'} failed {when(info.status.lastError.at)}: {info.status.lastError.message}</p>
		{/if}
		<p class="small">On this computer: {info.status.lastLocal ? `last backup ${when(info.status.lastLocal.at)}` : 'no backups yet. The first one runs tonight.'}</p>
		{#if info.network}
			<p class="small">Network folder: {info.status.lastNetwork ? `last copy ${when(info.status.lastNetwork.at)}` : 'no copies yet. The first one goes tonight.'}</p>
		{/if}
		{#if info.restoredAt}<p class="small muted">Last restore: {when(info.restoredAt)}.</p>{/if}
	</div>
	<br />
	<div class="card stack">
		<div class="row head"><h3>Network folder</h3></div>
		{#if info.network}
			<p><strong>{info.network.location}</strong>{#if info.network.user}<span class="muted">&nbsp;· as {info.network.user}</span>{/if}</p>
			<p class="small muted">Every backup is copied here too, 🔒 encrypted with your passphrase. It keeps the nightly backups plus weekly and monthly ones (how many is set above).</p>
			{#if !info.network.encrypted}
				<p class="bad" role="alert">Network backups are encrypted now, and no passphrase is set, so nothing is being copied there. Choose Change to pick one.</p>
			{/if}
			<div class="row">
				<button disabled={!!busy} onclick={test}>{busy === 'test' ? 'Testing…' : 'Test'}</button>
				<button disabled={!!busy} onclick={() => (wizard = true)}>Change</button>
				<button class="ghost danger" disabled={!!busy} onclick={turnOff}>Turn off</button>
			</div>
		{:else}
			<p class="small muted">Backups only go to the folder on this computer. Add a NAS or another computer so a copy survives if this one breaks.</p>
			<div class="row"><button class="primary" onclick={() => (wizard = true)}>Set up a network folder</button></div>
		{/if}
	</div>
	<br />
	<div class="card stack">
		<div class="row head">
			<h3>Backups</h3>
			{#if info.network}
				<div class="row tabs" role="tablist">
					<button role="tab" aria-selected={tab === 'local'} class:on={tab === 'local'} onclick={() => (tab = 'local')}>This computer</button>
					<button role="tab" aria-selected={tab === 'network'} class:on={tab === 'network'} onclick={() => (tab = 'network')}>Network folder</button>
				</div>
			{/if}
		</div>
		{#if tab === 'network' && net.loading}
			<p class="small muted">Connecting to the network folder…</p>
		{:else if tab === 'network' && net.error}
			<p class="bad small">✗ {net.error}</p>
			<div class="row"><button onclick={loadNetwork}>Try again</button></div>
		{:else}
			{#each list as b (b.name)}
				<div class="row entry">
					<span class="grow">{when(b.at)}{#if b.beforeRestore} <span class="chip">Before restore</span>{/if}<br /><span class="small muted">{size(b.bytes)}</span></span>
					<button disabled={!!busy} onclick={() => askRestore(b)}>Restore</button>
				</div>
			{:else}
				<p class="small muted">No backups here yet.</p>
			{/each}
		{/if}
	</div>
{/if}

{#if wizard}
	<BackupNetworkDialog current={info?.network as any} hasPassphrase={!!info?.network?.encrypted} onclose={() => (wizard = false)} onsaved={load} />
{/if}

{#if confirmRestore}
	<dialog bind:this={restoreDlg} onclose={() => (confirmRestore = null)} aria-labelledby="restore-title">
		<div class="stack">
			<h2 id="restore-title">Restore the backup from {when(confirmRestore.at)}?</h2>
			<p>Memories, lists, spaces, plans, settings and your family profile go back to how they were then. Anything added since is replaced.</p>
			<p class="small muted">First, a copy of how things are right now is saved on this computer (it shows as "Before restore"), so you can undo this. Then the assistant restarts, which takes about 10 seconds. Backup settings and the network folder stay as they are. Connected services (OpenRouter, Skylight) stay connected on this computer; on a new computer, connect them again once.</p>
			<div class="row end">
				<button class="ghost" onclick={() => restoreDlg?.close()}>Cancel</button>
				<button class="primary" disabled={busy === 'restore'} onclick={restore}>{busy === 'restore' ? 'Checking the backup…' : 'Restore'}</button>
			</div>
		</div>
	</dialog>
{/if}

{#if restoring}
	<div class="overlay" role="status">
		<div class="card stack">
			{#if restoring === 'waiting'}
				<h2>Restoring…</h2>
				<p>The assistant is restarting with the backup. This page reloads on its own.</p>
			{:else}
				<h2>Almost done</h2>
				<p>The backup is ready. Restart the assistant to finish: close it and open it again from the app menu, or run <code>./start-assistant.sh</code>.</p>
			{/if}
		</div>
	</div>
{/if}

<style>
	.head { justify-content: space-between; }
	.head h3 { margin: 0; }
	.bad { color: var(--danger); margin: 0; }
	.status p { margin: 0; }
	.entry { border-top: 1px solid var(--border); padding-top: 0.5rem; }
	.grow { flex: 1; min-width: 0; }
	.tabs { gap: 0.25rem; }
	.tabs button { padding: 0.25rem 0.6rem; }
	.tabs button.on { background: var(--accent-soft); font-weight: 600; }
	dialog { border: 1px solid var(--border); border-radius: var(--radius); background: var(--surface); color: var(--text); padding: var(--pad); width: min(480px, 92vw); box-shadow: var(--shadow); }
	dialog::backdrop { background: rgb(0 0 0 / 0.35); }
	dialog h2 { margin: 0; }
	.end { justify-content: flex-end; }
	.overlay { position: fixed; inset: 0; background: rgb(0 0 0 / 0.45); display: grid; place-items: center; z-index: 100; }
	.overlay .card { max-width: 420px; }
</style>
