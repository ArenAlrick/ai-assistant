<script lang="ts">
	// Settings > Privacy: which models are offered by an AI provider that keeps nothing (zero data
	// retention), with a one-click switch to a suggested model, and a plain list of what leaves the computer.
	import { api } from '#lib/api.ts';
	import { app, toast } from '#lib/state.svelte.ts';

	type Status = { zeroRetention: boolean; checkedAt: string | null; models: { job: string; label: string; model: string; zdr: boolean | null }[]; suggestion: string | null };
	let st = $state<Status | null>(null);

	async function load() {
		st = await api.get('/api/privacy');
	}
	$effect(() => {
		app.settings;
		load();
	});
	const bad = $derived(st?.models.filter((m) => m.zdr === false) ?? []);

	async function useSuggestion() {
		if (!st?.suggestion) return;
		const changes = Object.fromEntries(bad.map((m) => [`models.${m.job}`, st!.suggestion]));
		try {
			await api.patch('/api/settings', { changes });
			toast(`Switched ${bad.length === 1 ? bad[0].label.toLowerCase() : `${bad.length} jobs`} to ${st.suggestion}.`);
			load();
		} catch (e) {
			toast((e as Error).message);
		}
	}
</script>

{#if st}
	<div class="card stack">
		<h3>Your models</h3>
		{#if !st.zeroRetention}
			<p class="small warn">"Only use AI providers that keep nothing" is off, so a provider may keep or learn from your messages.</p>
		{:else if !st.checkedAt}
			<p class="small muted">Not checked yet. The check runs when OpenRouter is connected and every night after that.</p>
		{:else if bad.length}
			<p class="small warn">{bad.length === 1 ? 'One model isn’t' : `${bad.length} models aren’t`} offered by any provider that keeps nothing, so {bad.length === 1 ? 'its' : 'their'} requests would fail.{#if st.suggestion}{" "}A model that is: <strong>{st.suggestion}</strong>.{/if}</p>
			{#if st.suggestion}<div><button class="primary" onclick={useSuggestion}>Use {st.suggestion} for {bad.length === 1 ? 'it' : 'them'}</button></div>{/if}
		{:else}
			<p class="small ok">All your models are offered by providers that keep nothing.</p>
		{/if}
		<ul class="models">
			{#each st.models as m (m.job)}
				<li><span>{m.label}</span><code>{m.model}</code><span class="small">{m.zdr === true ? '✓ keeps nothing' : m.zdr === false ? '✗ not offered' : '? not checked'}</span></li>
			{/each}
		</ul>
		{#if st.checkedAt}<p class="small muted">Checked {new Date(st.checkedAt).toLocaleString()}.</p>{/if}
	</div>
	<br />
	<div class="card stack">
		<h3>What leaves this computer</h3>
		<ul class="small leaves">
			<li><strong>The AI model</strong> sees your message, the recent chat, and the few memories that matter for it. 🔒 Private memories only when you ask about that topic.</li>
			<li><strong>Gmail and Skylight</strong> get meal plans, grocery lists and recipes. Never memories.</li>
			<li><strong>The coding team</strong> sends code and your job description to its model. Never memories.</li>
			<li><strong>Network backups</strong> are encrypted with your passphrase before they leave.</li>
			<li><strong>Your iPhone</strong> reaches the app only through Tailscale, with your PIN.</li>
		</ul>
	</div>
{/if}

<style>
	h3 { margin: 0; }
	p { margin: 0; }
	.warn { color: var(--danger, #af4931); }
	.ok { color: var(--ok); }
	.models { list-style: none; margin: 0; padding: 0; }
	.models li { display: grid; grid-template-columns: 11rem 1fr auto; gap: 0.6rem; padding: 0.35rem 0; border-top: 1px solid var(--border); align-items: center; }
	.models code { overflow-wrap: anywhere; }
	.leaves { margin: 0; padding-left: 1.1rem; display: flex; flex-direction: column; gap: 0.3rem; }
	@media (max-width: 640px) { .models li { grid-template-columns: 1fr; gap: 0.1rem; } }
</style>
