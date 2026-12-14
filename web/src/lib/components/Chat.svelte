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
		load();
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

<div class="chat" class:embedded>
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
		<div class="row inputrow">
			<textarea bind:this={box} bind:value={input} onkeydown={onKey} rows="1" placeholder={placeholder || `Message ${app.settings?.general.assistantName || 'your assistant'}…`} aria-label="Message"></textarea>
			<button class="primary" type="submit" disabled={sending || !input.trim()}>Send</button>
		</div>
		<div class="row foot small muted">
			<button type="button" class="ghost small" onclick={newChat}>New chat</button>
			{#if app.usage}<span>AI spend this month: ${app.usage.costUsd.toFixed(2)} of ${app.usage.capUsd}</span>{/if}
		</div>
	</form>
</div>

<style>
	.chat { display: flex; flex-direction: column; height: calc(100vh - 57px); }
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
	.composer { border-top: 1px solid var(--border); background: var(--surface); padding: 0.6rem var(--pad) 0.4rem; }
	.composer > * { max-width: 820px; margin-left: auto; margin-right: auto; }
	.inputrow { flex-wrap: nowrap; align-items: flex-end; }
	textarea { min-height: 2.8rem; max-height: 12rem; field-sizing: content; }
	.replying { margin-bottom: 0.4rem; }
	.foot { justify-content: space-between; margin-top: 0.2rem; }
	@media (max-width: 760px) { .chat { height: calc(100vh - 57px - 52px); } }
	.chat.embedded { height: 100%; min-height: 0; }
</style>
