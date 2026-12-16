<script lang="ts">
	// Set up (or change) the network folder that nightly backups are copied to: SMB, NFS or SFTP.
	// Step 1 picks the type, step 2 asks for the details, and "Test and save" only saves once a test
	// file has been written, read back and removed.
	import { api } from '#lib/api.ts';
	import { app } from '#lib/state.svelte.ts';

	type Kind = 'smb' | 'nfs' | 'sftp';
	type Config = { kind: Kind; server: string; share: string; folder: string; user: string; domain: string; port: number | null };
	let { current = null, hasPassphrase = false, onclose, onsaved }: { current?: Config | null; hasPassphrase?: boolean; onclose: () => void; onsaved: () => void } = $props();

	const KINDS: { kind: Kind; title: string; body: string }[] = ([
		{ kind: 'smb', title: 'SMB (Windows file sharing)', body: 'Most NAS boxes (Synology, QNAP, TrueNAS), Windows PCs, and Macs with file sharing on. Pick this if you are not sure.' },
		{ kind: 'nfs', title: 'NFS', body: 'Linux servers and NAS boxes with NFS turned on. No password; the server decides which computers may connect.' },
		{ kind: 'sftp', title: 'SFTP (SSH)', body: 'Any computer you can sign in to with SSH, such as another Linux machine or a Raspberry Pi.' }
	] as { kind: Kind; title: string; body: string }[]).filter((k) => k.kind !== 'nfs' || app.system.platform === 'linux'); // NFS works on Linux only

	let dlg: HTMLDialogElement;
	// svelte-ignore state_referenced_locally
	let step = $state<1 | 2>(current ? 2 : 1);
	// svelte-ignore state_referenced_locally
	let form = $state({
		kind: current?.kind ?? ('smb' as Kind),
		server: current?.server ?? '',
		share: current?.share ?? '',
		folder: current?.folder ?? (current ? '' : 'AI Assistant'),
		user: current?.user ?? '',
		domain: current?.domain ?? 'WORKGROUP',
		port: current?.port ? String(current.port) : '',
		password: '',
		passphrase: '',
		passphrase2: ''
	});
	let busy = $state(false);
	let result = $state<{ ok: boolean; message: string; freeBytes?: number | null; newServer?: boolean } | null>(null);
	let showMore = $state(false);
	$effect(() => dlg.showModal());

	function pick(kind: Kind) {
		form.kind = kind;
		if (kind === 'sftp' && (!form.folder || form.folder === 'AI Assistant')) form.folder = '';
		if (kind !== 'sftp' && !form.folder && !current) form.folder = 'AI Assistant';
		result = null;
		step = 2;
	}

	const config = () => ({ kind: form.kind, server: form.server, share: form.share, folder: form.folder, user: form.user, domain: form.domain, port: form.port });

	async function save(trustNewServer = false) {
		if (form.passphrase !== form.passphrase2) {
			result = { ok: false, message: "The two passphrases don't match. Type it again in both boxes." };
			return;
		}
		busy = true;
		result = null;
		try {
			result = await api.post('/api/backups/network', { config: config(), password: form.password, trustNewServer, passphrase: form.passphrase });
			if (result?.ok) onsaved();
		} catch (e) {
			result = { ok: false, message: (e as Error).message };
		} finally {
			busy = false;
		}
	}

	const gb = (b: number) => (b / 1e9).toFixed(b > 1e11 ? 0 : 1);
	const needsPassword = $derived(form.kind !== 'nfs');
	const canSave = $derived(!!form.server.trim() && (form.kind === 'sftp' ? !!form.folder.trim() && !!form.user.trim() : !!form.share.trim()) && (form.kind !== 'smb' || !!form.user.trim()));
</script>

<dialog bind:this={dlg} onclose={onclose} aria-labelledby="bk-dlg-title">
	<div class="stack">
		<h2 id="bk-dlg-title">{current ? 'Change the network folder' : 'Set up a network folder'}</h2>

		{#if step === 1}
			<p class="muted">Backups keep going to this computer every night. A network folder gets a copy too, so they survive if this computer doesn't. How does the other computer share files?</p>
			<div class="stack kinds">
				{#each KINDS as k}
					<button type="button" class="kind" onclick={() => pick(k.kind)}>
						<strong>{k.title}</strong>
						<span class="small muted">{k.body}</span>
					</button>
				{/each}
			</div>
			<div class="row end"><button type="button" class="ghost" onclick={() => dlg.close()}>Cancel</button></div>
		{:else}
			<form class="stack" onsubmit={(e) => { e.preventDefault(); save(); }}>
				<p class="small"><strong>{KINDS.find((k) => k.kind === form.kind)?.title}</strong> · <button type="button" class="link" onclick={() => (step = 1)}>change type</button></p>
				<div>
					<label for="bk-server">Server</label>
					<!-- svelte-ignore a11y_autofocus -->
					<input id="bk-server" autofocus required placeholder="nas.local or 192.168.1.20" bind:value={form.server} autocomplete="off" />
					<p class="small muted hint">The other computer's name or address. On a NAS it's shown in its control panel.</p>
				</div>
				{#if form.kind === 'smb'}
					<div>
						<label for="bk-share">Share</label>
						<input id="bk-share" required placeholder="backups" bind:value={form.share} autocomplete="off" />
						<p class="small muted hint">The shared folder's name, the part after the server in \\nas\backups.</p>
					</div>
				{:else if form.kind === 'nfs'}
					<div>
						<label for="bk-share">Export path</label>
						<input id="bk-share" required placeholder="/volume1/backups" bind:value={form.share} autocomplete="off" />
						<p class="small muted hint">The shared path on the server. The export needs the "insecure" option (on a Synology: "Allow connections from non-privileged ports").</p>
					</div>
				{/if}
				<div>
					<label for="bk-folder">{form.kind === 'sftp' ? 'Folder on the server' : 'Folder inside the share'} {#if form.kind !== 'sftp'}<span class="muted small">(optional)</span>{/if}</label>
					<input id="bk-folder" required={form.kind === 'sftp'} placeholder={form.kind === 'sftp' ? '/home/you/backups' : 'AI Assistant'} bind:value={form.folder} autocomplete="off" />
					<p class="small muted hint">{form.kind === 'sftp' ? 'The full path. It is made if it does not exist yet.' : 'Made if it does not exist yet.'}</p>
				</div>
				{#if needsPassword}
					<div class="row two">
						<div>
							<label for="bk-user">User name</label>
							<input id="bk-user" required placeholder="you" bind:value={form.user} autocomplete="off" />
						</div>
						<div>
							<label for="bk-pw">Password</label>
							<input id="bk-pw" type="password" bind:value={form.password} autocomplete="new-password" placeholder={current ? 'Leave empty to keep the saved one' : form.kind === 'sftp' ? 'Empty to use your SSH key' : ''} />
						</div>
					</div>
					<p class="small muted hint">The password is kept in this computer's keyring, never in backups.</p>
				{/if}
				<fieldset class="phrase">
					<legend>🔒 Encryption passphrase</legend>
					<p class="small muted hint">Backups are encrypted with this before they leave this computer, so nobody with access to that folder can read them. You'll need it to restore one on a new computer: write it down somewhere safe. It's kept in this computer's keyring.</p>
					<div class="row two">
						<div>
							<label for="bk-phrase">Passphrase</label>
							<input id="bk-phrase" type="password" required={!hasPassphrase} minlength="8" bind:value={form.passphrase} autocomplete="new-password" placeholder={hasPassphrase ? 'Leave empty to keep the saved one' : 'At least 8 characters'} />
						</div>
						<div>
							<label for="bk-phrase2">Type it again</label>
							<input id="bk-phrase2" type="password" required={!hasPassphrase || !!form.passphrase} bind:value={form.passphrase2} autocomplete="new-password" />
						</div>
					</div>
					{#if hasPassphrase && form.passphrase}<p class="small hint">Backups already there keep the old passphrase. Only new ones use this one.</p>{/if}
				</fieldset>
				<button type="button" class="link small" onclick={() => (showMore = !showMore)} aria-expanded={showMore}>{showMore ? 'Fewer options' : 'More options'}</button>
				{#if showMore}
					<div class="row two">
						{#if form.kind === 'smb'}
							<div>
								<label for="bk-domain">Domain or workgroup</label>
								<input id="bk-domain" bind:value={form.domain} autocomplete="off" />
							</div>
						{/if}
						<div>
							<label for="bk-port">Port <span class="muted small">(optional)</span></label>
							<input id="bk-port" inputmode="numeric" placeholder={form.kind === 'smb' ? '445' : form.kind === 'nfs' ? '2049' : '22'} bind:value={form.port} />
						</div>
					</div>
				{/if}

				{#if result}
					<div class="result" class:ok={result.ok} role="status">
						<p>{result.ok ? '✓' : '✗'} {result.message}</p>
						{#if result.ok && result.freeBytes != null}<p class="small">{gb(result.freeBytes)} GB free there.</p>{/if}
						{#if result.newServer}
							<p class="small">Only trust it if this is a computer you know, on your own network.</p>
							<button type="button" disabled={busy} onclick={() => save(true)}>Trust this server and test again</button>
						{/if}
					</div>
				{/if}

				<div class="row end">
					{#if result?.ok}
						<button type="button" class="primary" onclick={() => dlg.close()}>Done</button>
					{:else}
						<button type="button" class="ghost" onclick={() => dlg.close()}>Cancel</button>
						<button type="submit" class="primary" disabled={!canSave || busy}>{busy ? 'Testing…' : 'Test and save'}</button>
					{/if}
				</div>
			</form>
		{/if}
	</div>
</dialog>

<style>
	dialog { border: 1px solid var(--border); border-radius: var(--radius); background: var(--surface); color: var(--text); padding: var(--pad); width: min(520px, 94vw); box-shadow: var(--shadow); }
	dialog::backdrop { background: rgb(0 0 0 / 0.35); }
	h2 { margin: 0; }
	.kind { display: flex; flex-direction: column; align-items: flex-start; gap: 0.2rem; text-align: left; padding: 0.75rem 0.9rem; }
	.hint { margin: 0.3rem 0 0; }
	.end { justify-content: flex-end; }
	.two { align-items: flex-start; }
	.two > div { flex: 1; min-width: 0; }
	.link { background: none; border: 0; padding: 0; color: var(--accent); text-decoration: underline; cursor: pointer; align-self: flex-start; }
	.phrase { border: 1px solid var(--border); border-radius: var(--radius-sm); padding: 0.6rem 0.8rem; margin: 0; }
	.phrase legend { font-weight: 600; padding: 0 0.3rem; }
	.result { border-left: 4px solid var(--danger); background: var(--surface-2); border-radius: var(--radius-sm); padding: 0.6rem 0.8rem; }
	.result.ok { border-left-color: var(--ok); }
	.result p { margin: 0 0 0.3rem; }
	@media (max-width: 520px) { .two { flex-direction: column; align-items: stretch; } }
</style>
