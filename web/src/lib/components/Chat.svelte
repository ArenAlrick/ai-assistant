<script lang="ts">
	import { onMount, tick } from 'svelte';
	import { api } from '#lib/api.ts';
	import { markdown } from '#lib/markdown.ts';
	import { app, toast, type Nudge } from '#lib/state.svelte.ts';
	import NudgeCard from '#lib/components/NudgeCard.svelte';

	let { space = '', placeholder = '', suggestions: customSuggestions = null as string[] | null, greeting = '', embedded = false }:
		{ space?: string; placeholder?: string; suggestions?: string[] | null; greeting?: string; embedded?: boolean } = $props();

	type Saved = { id: number; content: string; action: string };
	type Msg = { role: string; text: string; meta?: { saved?: Saved[]; error?: boolean; system?: boolean }; pending?: boolean };

	let messages = $state<Msg[]>([]);
	let input = $state('');
	let sending = $state(false);
	let replyTo = $state<Nudge | null>(null);
	let focused = $state(false);
	let scroller: HTMLDivElement;
	let box: HTMLTextAreaElement;
	const noKey = $derived(!app.connectors.find((c) => c.id === 'openrouter')?.connected);

	async function load() {
		const r = await api.get(`/api/chat${space ? `?space=${encodeURIComponent(space)}` : ''}`);
		messages = r.messages;
		await scrollDown();
	}
	onMount(() => {
		const draft = sessionStorage.getItem('draft');
		if (draft) {
			input = draft;
			sessionStorage.removeItem('draft');
		}
		// "Get to know me" Start buttons open the chat with a first message to send.
		const queued = sessionStorage.getItem('send');
		sessionStorage.removeItem('send');
		load().then(() => {
			if (queued && !space) {
				input = queued;
				send();
			}
		});
		// On a computer, put the cursor in the message box right away. Not on phones, where it would pop up the keyboard.
		if (matchMedia('(hover: hover) and (pointer: fine)').matches) box?.focus();
	});

	async function scrollDown() {
		await tick();
		scroller?.scrollTo({ top: scroller.scrollHeight, behavior: 'smooth' });
	}

	async function send() {
		const text = input.trim();
		if (!text || sending) return;
		sending = true;
		input = '';
		const nudge = replyTo;
		replyTo = null;
		messages.push({ role: 'user', text }, { role: 'assistant', text: '', pending: true });
		await scrollDown();
		try {
			const r = await api.post('/api/chat', { text, nudgeId: nudge?.id, space: space || undefined });
			messages[messages.length - 1] = { role: 'assistant', text: r.reply, meta: { saved: r.saved, error: !!r.error } };
			if (nudge) app.nudges = app.nudges.filter((n) => n.id !== nudge.id);
			if (r.warning) toast(r.warning);
		} catch (e) {
			messages[messages.length - 1] = { role: 'assistant', text: (e as Error).message, meta: { error: true } };
		} finally {
			sending = false;
			await scrollDown();
			box?.focus();
		}
	}

	function answer(n: Nudge) {
		replyTo = n;
		box?.focus();
	}

	async function newChat() {
		await api.post('/api/chat/new', { space: space || undefined });
		messages = [];
		toast('Started a new chat. The last one will be summarized into memory tonight.');
	}

	async function undoSave(s: Saved) {
		if (s.action !== 'saved') return;
		await api.del(`/api/memory/${s.id}`);
		toast('Removed from memory');
		for (const m of messages) if (m.meta?.saved) m.meta.saved = m.meta.saved.filter((x) => x.id !== s.id);
	}

	function onKey(e: KeyboardEvent) {
		if (e.key === 'Enter' && !e.shiftKey) {
			e.preventDefault();
			send();
		}
	}

	const hello = $derived.by(() => {
		const h = new Date().getHours();
		const who = app.settings?.general.userName ? `, ${app.settings.general.userName}` : '';
		return `${h < 12 ? 'Good morning' : h < 17 ? 'Good afternoon' : 'Good evening'}${who}`;
	});
	const defaults = ['What\'s coming up this month?', 'Add milk and eggs to the grocery list', 'Plan dinners for next week', 'Help me plan Sweetest Day'];
	const suggestions = $derived(customSuggestions ?? defaults);
</script>

<div class="chat" class:embedded class:full={!embedded}>
	<div class="scroll" bind:this={scroller}>
		<div class="inner">
			{#if app.nudges.length && !space}
				<section class="nudges" aria-label="Questions from the assistant">
					{#each app.nudges as n (n.id)}
						<NudgeCard nudge={n} onanswer={answer} />
					{/each}
				</section>
			{/if}

			{#if noKey}
				<div class="card setup">
					<h2>One step to go</h2>
					<p>Connect OpenRouter so I can think. It takes about a minute.</p>
					<a class="btn primary" href="/settings?section=connectors">Open Connectors</a>
				</div>
			{/if}

			{#if !messages.length}
				<div class="welcome">
					<h1>{greeting || hello}</h1>
					<p class="muted">Ask me anything, or try one of these:</p>
					<div class="row">
						{#each suggestions as s}<button onclick={() => { input = s; send(); }}>{s}</button>{/each}
					</div>
				</div>
			{/if}

			{#each messages as m, i (i)}
				<div class="msg {m.role}" class:error={m.meta?.error}>
					{#if m.pending}
						<div class="bubble typing" aria-label="Thinking"><span></span><span></span><span></span></div>
					{:else if m.role === 'user'}
						<div class="bubble">{m.text}</div>
					{:else}
						<div class="bubble md">{@html markdown(m.text)}</div>
						{#if app.settings?.memory.showSaved && m.meta?.saved?.length}
							<div class="saved row">
								{#each m.meta.saved as s (s.id + s.action)}
									<span class="chip accent" title={s.content}>
										{s.action === 'deleted' ? 'Forgot' : s.action === 'updated' ? 'Updated memory' : 'Saved to memory'}: {s.content.length > 60 ? s.content.slice(0, 60) + '…' : s.content}
										{#if s.action === 'saved'}<button class="ghost undo" onclick={() => undoSave(s)}>Undo</button>{/if}
									</span>
								{/each}
							</div>
						{/if}
					{/if}
				</div>
			{/each}
		</div>
	</div>

	<form class="composer" onsubmit={(e) => { e.preventDefault(); send(); }}>
		{#if replyTo}
			<div class="replying chip warm">Answering: {replyTo.title} <button type="button" class="ghost" onclick={() => (replyTo = null)} aria-label="Cancel">✕</button></div>
		{/if}
		<div class="box" class:focused>
			<textarea bind:this={box} bind:value={input} onkeydown={onKey} onfocus={() => (focused = true)} onblur={() => (focused = false)} rows="2" placeholder={placeholder || `Message ${app.settings?.general.assistantName || 'your assistant'}…`} aria-label="Message"></textarea>
			<button class="primary send" type="submit" disabled={sending || !input.trim()} aria-label="Send" title="Send (Enter)">
				<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 19V5M5 12l7-7 7 7" /></svg>
			</button>
		</div>
		<div class="row foot small muted">
			<button type="button" class="ghost small" onclick={newChat}>New chat</button>
			{#if app.usage}<span>AI spend this month: ${app.usage.costUsd.toFixed(2)} of ${app.usage.capUsd}</span>{/if}
		</div>
	</form>
</div>

<style>
	.chat { display: flex; flex-direction: column; height: calc(100vh - 57px); }
	.chat.full { flex: 1; height: auto; min-height: 0; }
	.scroll { flex: 1; overflow-y: auto; }
	.inner { max-width: 820px; margin: 0 auto; padding: var(--pad); display: flex; flex-direction: column; gap: var(--gap); }
	.nudges { display: flex; flex-direction: column; gap: 0.6rem; }
	.welcome { padding: 2rem 0 1rem; }
	.welcome .row button { border-radius: 999px; }
	.setup { border-left: 4px solid var(--warm); }
	.msg { display: flex; flex-direction: column; }
	.msg.user { align-items: flex-end; }
	.bubble { max-width: min(680px, 88%); padding: 0.65rem 0.95rem; border-radius: var(--radius); white-space: pre-wrap; overflow-wrap: anywhere; }
	.user .bubble { background: var(--accent); color: var(--accent-text); border-bottom-right-radius: 4px; }
	.assistant .bubble { background: var(--surface); border: 1px solid var(--border); border-bottom-left-radius: 4px; white-space: normal; }
	.error .bubble { border-color: var(--danger); }
	.md :global(p:last-child) { margin-bottom: 0; }
	.md :global(ul), .md :global(ol) { margin: 0.25rem 0 0.5rem; padding-left: 1.3rem; }
	.saved { margin-top: 0.35rem; }
	.undo { padding: 0 0.2rem; font-size: 0.8rem; text-decoration: underline; }
	.typing { display: flex; gap: 4px; }
	.typing span { width: 7px; height: 7px; border-radius: 50%; background: var(--muted); animation: blink 1.2s infinite; }
	.typing span:nth-child(2) { animation-delay: 0.2s; }
	.typing span:nth-child(3) { animation-delay: 0.4s; }
	@keyframes blink { 0%, 80%, 100% { opacity: 0.25; } 40% { opacity: 1; } }
	/* The message box: a raised card with a teal edge so the eye lands on it. */
	.composer { background: linear-gradient(to bottom, transparent, var(--bg) 1.2rem); padding: 0.5rem var(--pad) 0.5rem; }
	.composer > * { max-width: 820px; margin-left: auto; margin-right: auto; }
	.box {
		display: flex; align-items: flex-end; gap: 0.5rem;
		background: var(--surface); border: 2px solid color-mix(in srgb, var(--accent) 55%, var(--border));
		border-radius: 1.4rem; padding: 0.45rem 0.45rem 0.45rem 1rem;
		box-shadow: 0 2px 6px rgb(0 0 0 / 0.06), 0 10px 28px rgb(0 0 0 / 0.1);
		transition: border-color 0.15s, box-shadow 0.15s;
	}
	.box.focused { border-color: var(--accent); box-shadow: 0 0 0 4px var(--accent-soft), 0 10px 28px rgb(0 0 0 / 0.12); }
	.box textarea {
		border: 0; background: transparent; padding: 0.55rem 0; resize: none; outline: none;
		font-size: max(1.06rem, 16px); line-height: 1.45;
		min-height: 3.1rem; max-height: 40vh; field-sizing: content;
	}
	.box textarea::placeholder { color: var(--muted); }
	.send { flex: none; width: 2.75rem; height: 2.75rem; padding: 0; border-radius: 50%; justify-content: center; }
	.send:disabled { opacity: 0.35; }
	.replying { margin-bottom: 0.4rem; }
	.foot { justify-content: space-between; margin-top: 0.25rem; padding: 0 0.6rem; }
	@media (max-width: 760px) {
		.chat:not(.full) { height: calc(100vh - 57px - 52px); }
		.composer { padding: 0.4rem 0.6rem 0.4rem; }
	}
	.chat.embedded { height: 100%; min-height: 0; }
</style>
