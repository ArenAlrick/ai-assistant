<script lang="ts">
	import { onMount } from 'svelte';
	import { api } from '#lib/api.ts';
	import { app, toast } from '#lib/state.svelte.ts';
	import AboutYouCard from '#lib/components/AboutYouCard.svelte';

	type Mem = { id: number; kind: string; subject: string; content: string; importance: number; pinned: boolean; source: string; updatedAt: string; private: boolean };
	let q = $state('');
	let mems = $state<Mem[]>([]);
	let log = $state<any[]>([]);
	let view = $state<'all' | 'log'>('all');
	let editing = $state<number | null>(null);
	let draft = $state('');
	let adding = $state({ content: '', subject: '' });

	async function load() {
		mems = await api.get(q.trim() ? `/api/memory?q=${encodeURIComponent(q)}` : '/api/memory');
		if (view === 'log') log = await api.get('/api/memory/log');
	}
	onMount(load);
	$effect(() => {
		app.memoryVersion;
		view;
		load();
	});

	const groups = $derived.by(() => {
		const g = new Map<string, Mem[]>();
		for (const m of mems) {
			const k = m.pinned ? '📌 Pinned' : m.subject || 'General';
			g.set(k, [...(g.get(k) ?? []), m]);
		}
		return [...g.entries()].sort((a, b) => (a[0].startsWith('📌') ? -1 : b[0].startsWith('📌') ? 1 : a[0].localeCompare(b[0])));
	});

	async function togglePin(m: Mem) {
		await api.patch(`/api/memory/${m.id}`, { pinned: !m.pinned });
		load();
	}
	async function togglePrivate(m: Mem) {
		await api.patch(`/api/memory/${m.id}`, { private: !m.private });
		toast(m.private ? 'Now a normal memory: the AI sees it when it matters.' : 'Now private: the AI only sees it when you ask about it.');
		load();
	}
	async function saveEdit(m: Mem) {
		try {
			await api.patch(`/api/memory/${m.id}`, { content: draft });
			editing = null;
			load();
		} catch (e) {
			toast((e as Error).message);
		}
	}
	async function remove(m: Mem) {
		await api.del(`/api/memory/${m.id}`);
		toast('Deleted', async () => {
			await api.post('/api/memory', { content: m.content, subject: m.subject, kind: m.kind, importance: m.importance, pinned: m.pinned, private: m.private });
			load();
		});
		load();
	}
	async function add() {
		if (!adding.content.trim()) return;
		try {
			await api.post('/api/memory', adding);
			adding = { content: '', subject: '' };
			load();
		} catch (e) {
			toast((e as Error).message);
		}
	}
</script>

<div class="page stack">
	<div class="row head">
		<h1>Memory</h1>
		<div class="row" role="group" aria-label="View">
			<button class:primary={view === 'all'} onclick={() => (view = 'all')}>Everything</button>
			<button class:primary={view === 'log'} onclick={() => (view = 'log')}>What was saved when</button>
		</div>
	</div>

	{#if view === 'all'}
		<AboutYouCard />
		<p class="small muted legend">🔒 Private memories (money, health, or ones you lock) only go to the AI when you ask about that topic. Everything here is stored on this computer.</p>
		<form class="row" onsubmit={(e) => { e.preventDefault(); load(); }}>
			<input type="search" placeholder="Search memories" bind:value={q} aria-label="Search memories" oninput={() => load()} />
		</form>
		{#each groups as [subject, list]}
			<section class="card">
				<h2>{subject}</h2>
				<ul class="mems">
					{#each list as m (m.id)}
						<li>
							{#if editing === m.id}
								<form class="row edit" onsubmit={(e) => { e.preventDefault(); saveEdit(m); }}>
									<input bind:value={draft} aria-label="Edit memory" />
									<button class="primary" type="submit">Save</button>
									<button type="button" class="ghost" onclick={() => (editing = null)}>Cancel</button>
								</form>
							{:else}
								<span class="text">{#if m.private}<span class="lock" title="Private: only sent to the AI when you ask about this">🔒</span> {/if}{m.content} <span class="chip small">{m.kind}</span></span>
								<span class="row acts">
									<button class="ghost small" onclick={() => togglePrivate(m)} title={m.private ? 'Let the AI see this whenever it is relevant' : 'Only send this to the AI when you ask about it'}>{m.private ? 'Unlock' : 'Lock'}</button>
									<button class="ghost small" onclick={() => togglePin(m)}>{m.pinned ? 'Unpin' : 'Pin'}</button>
									<button class="ghost small" onclick={() => { editing = m.id; draft = m.content; }}>Edit</button>
									<button class="ghost small danger" onclick={() => remove(m)}>Delete</button>
								</span>
							{/if}
						</li>
					{/each}
				</ul>
			</section>
		{:else}
			<div class="card empty">Nothing remembered yet. Tell the assistant about your family, routines and preferences and it will save them here.</div>
		{/each}
		<form class="card row add" onsubmit={(e) => { e.preventDefault(); add(); }}>
			<input placeholder="Add something to remember" bind:value={adding.content} aria-label="New memory" />
			<input placeholder="About (person or topic)" bind:value={adding.subject} aria-label="Subject" class="subj" />
			<button type="submit">Add</button>
		</form>
	{:else}
		<ul class="card log">
			{#each log as l (l.id)}
				<li><span class="muted small">{new Date(l.at).toLocaleString()}</span> <strong>{l.action}</strong> {l.detail}</li>
			{:else}
				<li class="muted">No changes yet.</li>
			{/each}
		</ul>
	{/if}
</div>

<style>
	.head { justify-content: space-between; }
	.mems, .log { list-style: none; padding: 0; margin: 0; }
	.mems li, .log li { display: flex; justify-content: space-between; gap: 0.75rem; padding: 0.45rem 0; border-bottom: 1px solid var(--border); align-items: center; }
	.mems li:last-child, .log li:last-child { border-bottom: 0; }
	.log { padding: 0.25rem var(--pad); }
	.log li { justify-content: flex-start; }
	.acts { flex-wrap: nowrap; }
	.edit { flex: 1; flex-wrap: nowrap; }
	.add { flex-wrap: nowrap; }
	.subj { max-width: 14rem; }
	.legend { margin: 0; }
	.lock { font-size: 0.9em; }
</style>
