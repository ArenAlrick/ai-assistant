<script lang="ts">
	// First run on a new install: your name and time zone, an OpenRouter key so the assistant can
	// think, then an offer to start the Get to know me interview (which fills in family, birthdays
	// and the rest). Every step can be done later in Settings, so "Skip" is always there.
	import { goto } from '$app/navigation';
	import { api } from '#lib/api.ts';
	import { app } from '#lib/state.svelte.ts';

	let step = $state<1 | 2 | 3>(1);
	let error = $state('');
	let busy = $state(false);

	const guessTz = Intl.DateTimeFormat().resolvedOptions().timeZone || 'America/New_York';
	const listed: string[] = (Intl as any).supportedValuesOf ? (Intl as any).supportedValuesOf('timeZone') : [];
	const zones = listed.includes(guessTz) ? listed : [guessTz, ...listed];
	let about = $state({
		userName: app.settings?.general.userName ?? '',
		assistantName: app.settings?.general.assistantName ?? '',
		timezone: guessTz
	});
	let apiKey = $state('');
	let keyDone = $state(app.connectors.some((c) => c.id === 'openrouter' && c.connected));

	async function saveAbout(e: Event) {
		e.preventDefault();
		busy = true;
		error = '';
		try {
			await api.post('/api/welcome/about', about);
			step = keyDone ? 3 : 2;
		} catch (err) {
			error = (err as Error).message;
		} finally {
			busy = false;
		}
	}
	async function saveKey(e: Event) {
		e.preventDefault();
		busy = true;
		error = '';
		try {
			const r = await api.post('/api/connectors/openrouter/submit', { step: 'key', inputs: { apiKey } });
			if (r.error) error = r.error;
			else {
				keyDone = true;
				app.connectors = (await api.get('/api/bootstrap')).connectors;
				step = 3;
			}
		} catch (err) {
			error = (err as Error).message;
		} finally {
			busy = false;
		}
	}
	async function finish(startInterview: boolean) {
		await api.post('/api/welcome/done').catch(() => {});
		app.welcome = false;
		if (startInterview) {
			const v = await api.get('/api/about-you').catch(() => null);
			const first = v?.sections?.find((s: any) => s.enabled && s.mode === 'chat' && s.status === 'todo');
			if (first) sessionStorage.setItem('send', `Let's do the ${first.title} part of the Get to know me interview.`);
			goto('/');
		}
	}
</script>

<div class="backdrop">
	<div class="card welcome" role="dialog" aria-modal="true" aria-labelledby="welcome-title">
		<p class="small muted">Getting started · Step {step} of 3</p>

		{#if step === 1}
			<h2 id="welcome-title">Welcome! Let's set up your assistant</h2>
			<p>It keeps everything on this computer: your memories, lists, plans and passwords. This takes about two minutes.</p>
			<form class="stack" onsubmit={saveAbout}>
				<label>Your name <input bind:value={about.userName} autocomplete="given-name" required /></label>
				<label>
					A name for your assistant <span class="muted small">(optional)</span>
					<input bind:value={about.assistantName} placeholder="Leave empty to pick one later" />
				</label>
				<label>
					Your time zone
					<select bind:value={about.timezone}>
						{#each zones as z}<option value={z}>{z.replace(/_/g, ' ')}</option>{/each}
					</select>
					<span class="small muted">Reminders, quiet hours and the daily plan follow this.</span>
				</label>
				{#if error}<p class="error">{error}</p>{/if}
				<div class="row end">
					<button type="button" class="ghost" onclick={() => finish(false)}>Skip setup</button>
					<button class="primary" disabled={busy}>Next</button>
				</div>
			</form>
		{:else if step === 2}
			<h2 id="welcome-title">Connect an AI model</h2>
			<p>
				The assistant thinks with AI models through <strong>OpenRouter</strong>, a service that lets you pick from many models and pay as you go.
				A typical month costs a few dollars, and the app has a monthly spending cap you can change in Settings.
			</p>
			<ol class="small">
				<li>Open OpenRouter, make an account, and add a little credit (5 dollars is plenty to start).</li>
				<li>Open <strong>Keys</strong>, choose <strong>Create key</strong>, name it "AI Assistant", and copy it.</li>
				<li>Paste it below. It's kept in this computer's protected password storage, never in a file.</li>
			</ol>
			<p><a class="btn" href="https://openrouter.ai/settings/keys" target="_blank" rel="noopener noreferrer">Open OpenRouter keys ↗</a></p>
			<form class="stack" onsubmit={saveKey}>
				<label>API key <input type="password" bind:value={apiKey} placeholder="sk-or-v1-..." autocomplete="off" required /></label>
				{#if error}<p class="error">{error}</p>{/if}
				<div class="row end">
					<button type="button" class="ghost" onclick={() => (step = 3)}>Do this later</button>
					<button class="primary" disabled={busy}>{busy ? 'Checking…' : 'Connect'}</button>
				</div>
			</form>
		{:else}
			<h2 id="welcome-title">Let it get to know you</h2>
			<p>
				A few short conversations about you and your family (birthdays, work, hobbies, goals, home) so reminders and suggestions fit your life.
				Skip any part, and pick it up any time from the Memory tab.
			</p>
			{#if !keyDone}<p class="small muted">The interview needs the OpenRouter key from the last step. You can add it in Settings &gt; Connectors.</p>{/if}
			<div class="row end">
				<button class="ghost" onclick={() => finish(false)}>Later</button>
				<button class="primary" onclick={() => finish(true)} disabled={!keyDone}>Start the interview</button>
			</div>
		{/if}
	</div>
</div>

<style>
	.backdrop {
		position: fixed;
		inset: 0;
		background: color-mix(in srgb, var(--bg, #000) 88%, transparent);
		backdrop-filter: blur(3px);
		display: grid;
		place-items: center;
		z-index: 50;
		padding: 1rem;
		overflow: auto;
	}
	.welcome {
		max-width: 34rem;
		width: 100%;
		display: grid;
		gap: 0.8rem;
	}
	.welcome h2 { margin: 0; }
	.welcome p { margin: 0; }
	label { display: grid; gap: 0.3rem; }
	.end { justify-content: flex-end; gap: 0.5rem; }
	.error { color: var(--danger, #af4931); }
	ol { margin: 0; padding-left: 1.2rem; display: grid; gap: 0.3rem; }
</style>
