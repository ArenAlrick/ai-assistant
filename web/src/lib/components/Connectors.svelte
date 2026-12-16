<script lang="ts">
	import { onMount, untrack } from 'svelte';
	import { api } from '#lib/api.ts';
	import { markdown } from '#lib/markdown.ts';
	import { app, toast } from '#lib/state.svelte.ts';

	type Step = { id: string; title: string; body: string; link?: { label: string; url: string }; image?: { src: string; alt: string }; inputs?: { name: string; label: string; type: string; placeholder?: string; help?: string; value?: string; options?: { value: string; label: string }[] }[]; submitLabel?: string };
	type Status = { connected: boolean; account?: string; detail?: string; error?: string };
	type Conn = { id: string; name: string; description: string; available: boolean; comingIn: string | null; steps: Step[]; status: Status; manage: { label: string; step: string } | null; rerunLabel: string | null };

	let list = $state<Conn[]>([]);
	let wizard = $state<{ conn: Conn; index: number; inputs: Record<string, string>; error: string; busy: boolean; done: string; loading?: boolean } | null>(null);
	let testing = $state<string | null>(null);

	async function load() {
		list = await api.get('/api/connectors');
		app.connectors = list.map((c) => ({ id: c.id, name: c.name, connected: c.status.connected }));
	}
	onMount(load);

	const prefill = (step: Step) => Object.fromEntries((step.inputs ?? []).filter((i) => i.value).map((i) => [i.name, i.value!]));

	function start(conn: Conn) {
		wizard = { conn, index: 0, inputs: prefill(conn.steps[0]), error: '', busy: false, done: '' };
	}

	/** Opens the wizard part way in, for a connected service's extra button (e.g. Change calendars). */
	function manage(conn: Conn) {
		wizard = { conn, index: 0, inputs: {}, error: '', busy: false, done: '', loading: true };
		submit(conn.manage!.step).finally(() => wizard && (wizard.loading = false));
	}

	// A browser sign-in finished (Google sends the browser back to the app): move on without a click.
	let handledReturn = 0;
	$effect(() => {
		const r = app.connectorReturn;
		untrack(() => {
			if (r.n === handledReturn) return;
			handledReturn = r.n;
			if (wizard && !wizard.busy && wizard.conn.id === r.id && wizard.conn.steps[wizard.index]?.link) submit();
		});
	});

	/** Ticks or unticks one option of a checklist input (stored as comma-joined values). */
	function toggle(name: string, value: string, on: boolean) {
		if (!wizard) return;
		const cur = new Set((wizard.inputs[name] ?? '').split(',').filter(Boolean));
		if (on) cur.add(value);
		else cur.delete(value);
		wizard.inputs[name] = [...cur].join(',');
	}

	async function submit(stepId?: string) {
		if (!wizard) return;
		const step = wizard.conn.steps[wizard.index];
		wizard.busy = true;
		wizard.error = '';
		try {
			const r = await api.post(`/api/connectors/${wizard.conn.id}/submit`, { step: stepId ?? step.id, inputs: stepId ? {} : wizard.inputs });
			if (r.error) {
				wizard.error = r.error;
				if (r.steps) wizard.conn = { ...wizard.conn, steps: r.steps }; // e.g. a Download button appears
			} else if (r.done) {
				wizard.done = r.message ?? 'Connected.';
				await load();
			} else if (r.next) {
				if (r.steps) wizard.conn = { ...wizard.conn, steps: r.steps };
				wizard.index = wizard.conn.steps.findIndex((s) => s.id === r.next);
				wizard.inputs = prefill(wizard.conn.steps[wizard.index]);
			}
		} catch (e) {
			wizard.error = (e as Error).message;
		} finally {
			if (wizard) wizard.busy = false;
		}
	}

	async function test(conn: Conn) {
		testing = conn.id;
		try {
			const s: Status = await api.post(`/api/connectors/${conn.id}/test`);
			toast(s.error ? `${conn.name}: ${s.error}` : `${conn.name}: ${s.detail ?? 'working'}`);
		} finally {
			testing = null;
		}
	}

	async function disconnect(conn: Conn) {
		if (!confirm(`Disconnect ${conn.name}? Saved credentials are removed. Your lists, plans and memories stay.`)) return;
		await api.post(`/api/connectors/${conn.id}/disconnect`);
		toast(`${conn.name} disconnected`);
		await load();
	}
</script>

<div class="grid">
	{#each list as c (c.id)}
		<article class="card conn" class:off={!c.available}>
			<header class="row">
				<h3>{c.name}</h3>
				{#if c.status.connected}<span class="chip accent">Connected</span>
				{:else if !c.available}<span class="chip">Coming in {c.comingIn}</span>
				{:else}<span class="chip warm">Not connected</span>{/if}
			</header>
			<p class="small">{c.description}</p>
			{#if c.status.connected}
				<p class="small muted">Account: {c.status.account}{c.status.detail ? ` · ${c.status.detail}` : ''}</p>
			{/if}
			{#if c.status.error}<p class="small err">{c.status.error}</p>{/if}
			<div class="row">
				{#if c.available && !c.status.connected}<button class="primary" onclick={() => start(c)}>Connect</button>{/if}
				{#if c.status.connected}
					<button onclick={() => test(c)} disabled={testing === c.id}>{testing === c.id ? 'Testing…' : 'Test'}</button>
					{#if c.manage}<button onclick={() => manage(c)}>{c.manage.label}</button>{/if}
					<button onclick={() => start(c)}>{c.rerunLabel ?? 'Switch account'}</button>
					<button class="ghost danger" onclick={() => disconnect(c)}>Disconnect</button>
				{/if}
			</div>
		</article>
	{/each}
</div>

{#if wizard}
	{@const step = wizard.conn.steps[wizard.index]}
	<div class="overlay" role="presentation" onclick={(e) => e.target === e.currentTarget && (wizard = null)}>
		<div class="card dialog" role="dialog" aria-modal="true" aria-labelledby="wiz-title">
			<p class="small muted">Connect {wizard.conn.name} · Step {wizard.index + 1} of {wizard.conn.steps.length}</p>
			{#if wizard.loading}
				<p class="muted" role="status">Loading…</p>
			{:else if wizard.done}
				<h2 id="wiz-title">All set</h2>
				<p>{wizard.done}</p>
				<div class="row end"><button class="primary" onclick={() => (wizard = null)}>Done</button></div>
			{:else}
				<h2 id="wiz-title">{step.title}</h2>
				<div class="md">{@html markdown(step.body)}</div>
				{#if step.image}<img class="qr" src={step.image.src} alt={step.image.alt} width="200" height="200" />{/if}
				{#if step.link}<p><a class="btn" href={step.link.url} target="_blank" rel="noopener noreferrer">{step.link.label} ↗</a></p>{/if}
				<form onsubmit={(e) => { e.preventDefault(); submit(); }} class="stack">
					{#each step.inputs ?? [] as inp}
						<div>
							{#if inp.type === 'checklist'}
								<fieldset class="checklist">
									<legend>{inp.label}</legend>
									{#each inp.options ?? [] as o}
										<label class="check"><input type="checkbox" checked={(wizard.inputs[inp.name] ?? '').split(',').includes(o.value)} onchange={(e) => toggle(inp.name, o.value, e.currentTarget.checked)} /> {o.label}</label>
									{/each}
								</fieldset>
							{:else if inp.type === 'select'}
								<label for="wiz-{inp.name}">{inp.label}</label>
								<select id="wiz-{inp.name}" bind:value={wizard.inputs[inp.name]}>
									{#each inp.options ?? [] as o}<option value={o.value}>{o.label}</option>{/each}
								</select>
							{:else}
								<label for="wiz-{inp.name}">{inp.label}</label>
								<input id="wiz-{inp.name}" type={inp.type} placeholder={inp.placeholder} autocomplete={inp.type === 'password' ? 'current-password' : 'off'} bind:value={wizard.inputs[inp.name]} />
							{/if}
							{#if inp.help}<p class="small muted">{inp.help}</p>{/if}
						</div>
					{/each}
					{#if wizard.error}<p class="err" role="alert">{wizard.error}</p>{/if}
					<div class="row end">
						<button type="button" class="ghost" onclick={() => (wizard = null)}>Cancel</button>
						<button class="primary" type="submit" disabled={wizard.busy}>{wizard.busy ? 'Checking…' : (step.submitLabel ?? 'Next')}</button>
					</div>
				</form>
			{/if}
		</div>
	</div>
{/if}

<style>
	.conn header { justify-content: space-between; margin-bottom: 0.3rem; }
	.conn h3 { margin: 0; }
	.off { opacity: 0.75; }
	.qr { display: block; margin: 0.5rem auto; border-radius: var(--radius-sm); background: #fff; padding: 0.5rem; }
	.err { color: var(--danger); }
	.overlay { position: fixed; inset: 0; background: rgb(0 0 0 / 0.4); display: grid; place-items: center; z-index: 40; padding: 1rem; }
	.dialog { width: min(520px, 100%); }
	.end { justify-content: flex-end; }
	.dialog { max-height: 90vh; overflow-y: auto; }
	.checklist { border: 0; padding: 0; margin: 0; display: grid; gap: 0.35rem; }
	.checklist legend { font-weight: 600; margin-bottom: 0.3rem; }
	.check { display: flex; gap: 0.5rem; align-items: center; font-weight: normal; }
</style>
