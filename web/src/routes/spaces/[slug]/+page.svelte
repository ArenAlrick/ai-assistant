<script lang="ts">
	// A space: its own chat, lists and notes, like a project. Tabs: Overview, Chat, Lists, Notes.
	import { page } from '$app/state';
	import { api } from '#lib/api.ts';
	import { app, refreshSpaces, spaceWhen, toast, type ListInfo, type Space } from '#lib/state.svelte.ts';
	import Chat from '#lib/components/Chat.svelte';
	import ListCard from '#lib/components/ListCard.svelte';
	import NewListDialog from '#lib/components/NewListDialog.svelte';
	import SpaceDialog from '#lib/components/SpaceDialog.svelte';

	type Note = { id: number; content: string; subject: string | null; updatedAt?: string };
	const TABS = ['Overview', 'Chat', 'Lists', 'Notes'] as const;

	let space = $state<Space | null>(null);
	let lists = $state<ListInfo[]>([]);
	let notes = $state<Note[]>([]);
	let missing = $state(false);
	const tabFromUrl = () => {
		const t = new URLSearchParams(location.search).get('tab');
		return (TABS as readonly string[]).includes(t ?? '') ? (t as (typeof TABS)[number]) : 'Overview';
	};
	let tab = $state<(typeof TABS)[number]>(tabFromUrl());
	let editing = $state(false);
	let newList = $state(false);
	let noteText = $state('');
	const slug = $derived(page.params.slug ?? '');

	async function load() {
		try {
			const r = await api.get(`/api/spaces/${encodeURIComponent(slug)}`);
			space = r.space;
			lists = r.lists;
			notes = r.notes;
			missing = false;
		} catch {
			missing = true;
		}
	}
	$effect(() => {
		slug;
		app.spaces;
		app.listsVersion;
		app.memoryVersion;
		load();
	});
	$effect(() => {
		slug;
		tab = tabFromUrl();
	});

	async function setArchived(archived: boolean) {
		if (!space) return;
		await api.post(`/api/spaces/${space.slug}/archive`, { archived });
		await refreshSpaces();
		toast(archived ? `Archived "${space.name}". Find it under Spaces > Archived.` : `Restored "${space.name}"`);
		load();
	}
	async function addNote() {
		if (!noteText.trim() || !space) return;
		await api.post('/api/memory', { content: noteText.trim(), subject: space.name, kind: 'fact', spaceId: space.id });
		noteText = '';
		load();
	}
	async function editNote(n: Note) {
		const t = prompt('Edit note', n.content)?.trim();
		if (!t || t === n.content) return;
		await api.patch(`/api/memory/${n.id}`, { content: t });
		load();
	}
	async function delNote(n: Note) {
		await api.del(`/api/memory/${n.id}`);
		toast('Note deleted');
		load();
	}
	const isHome = $derived(space?.id === 1);
</script>

{#if missing}
	<div class="page"><p class="empty">There's no space called "{slug}". <a href="/spaces">See all spaces</a></p></div>
{:else if space}
	<div class="page stack" style:--space={space.color}>
		<header class="row top">
			<div class="title">
				<h1 class="row"><span class="dot"></span>{space.name}
					{#if space.date}<span class="chip warm when">{spaceWhen(space.date)}</span>{/if}
					{#if space.budget}<span class="chip when" title="Budget">Budget {space.budget}</span>{/if}
					{#if space.archived}<span class="chip">Archived</span>{/if}
				</h1>
				{#if space.description}<p class="muted desc">{space.description}</p>{/if}
			</div>
			<div class="row">
				<button onclick={() => (editing = true)}>Edit space</button>
				{#if !isHome}<button onclick={() => setArchived(!space!.archived)}>{space.archived ? 'Restore' : 'Archive'}</button>{/if}
			</div>
		</header>

		<div class="tabs" role="tablist">
			{#each TABS as t}
				<button role="tab" class:on={tab === t} aria-selected={tab === t} onclick={() => (tab = t)}>
					{t}{t === 'Lists' && lists.length ? ` (${lists.length})` : ''}{t === 'Notes' && notes.length ? ` (${notes.length})` : ''}
				</button>
			{/each}
		</div>

		{#if tab === 'Overview'}
			<div class="overview">
				<section class="card chat-card">
					<div class="row chat-head"><h2>Chat in this space</h2><span class="small muted">Sees this space plus your general memory</span></div>
					<div class="chat-box">
						{#key space.slug}<Chat space={space.slug} embedded greeting="" placeholder="Message about {space.name}…" suggestions={[`What should I plan for ${space.name}?`, 'Make a to-do list for this', 'What have we decided so far?']} />{/key}
					</div>
				</section>
				<div class="stack side">
					{#each lists as l (l.key)}<ListCard list={l} onchange={load} />{/each}
					<button class="new-list" onclick={() => (newList = true)}>+ New list</button>
				</div>
			</div>
			<section class="card">
				<h2>Notes and things to remember</h2>
				{#if notes.length}
					<p class="muted">{notes.slice(0, 6).map((n) => `"${n.content}"`).join(' · ')}{notes.length > 6 ? ` and ${notes.length - 6} more` : ''}</p>
					<button class="ghost small" onclick={() => (tab = 'Notes')}>See and edit notes</button>
				{:else}
					<p class="muted small">Nothing yet. What you tell the assistant in this space's chat gets saved here.</p>
				{/if}
			</section>
		{:else if tab === 'Chat'}
			<div class="card chat-full">{#key space.slug}<Chat space={space.slug} embedded greeting={space.name} placeholder="Message about {space.name}…" suggestions={[]} />{/key}</div>
		{:else if tab === 'Lists'}
			<div class="grid">
				{#each lists as l (l.key)}<ListCard list={l} onchange={load} />{/each}
			</div>
			<div><button class="primary" onclick={() => (newList = true)}>+ New list</button></div>
		{:else}
			<form class="row add" onsubmit={(e) => { e.preventDefault(); addNote(); }}>
				<input placeholder="Add a note, like 'The neighbors bring dessert'" bind:value={noteText} aria-label="New note" />
				<button class="primary" type="submit">Add</button>
			</form>
			<ul class="card notes">
				{#each notes as n (n.id)}
					<li class="row">
						<span class="note">{n.content}</span>
						<button class="ghost small" onclick={() => editNote(n)}>Edit</button>
						<button class="ghost small" onclick={() => delNote(n)} aria-label="Delete note">✕</button>
					</li>
				{:else}
					<li class="muted">No notes yet. The assistant saves things you mention in this space's chat here, and you can add your own.</li>
				{/each}
			</ul>
		{/if}
	</div>
	{#if editing}<SpaceDialog {space} onclose={() => { editing = false; load(); }} />{/if}
	{#if newList}<NewListDialog space={space.slug} onclose={() => (newList = false)} oncreated={load} />{/if}
{/if}

<style>
	.top { justify-content: space-between; align-items: flex-start; flex-wrap: nowrap; gap: 1rem; }
	h1 { margin: 0; gap: 0.6rem; }
	h2 { margin: 0 0 0.4rem; font-size: 1.05rem; }
	.dot { width: 0.9rem; height: 0.9rem; border-radius: 4px; background: var(--space); flex: none; }
	.when { font-size: 0.85rem; font-weight: 500; }
	.desc { margin: 0.3rem 0 0; }
	.tabs { display: flex; gap: 0.25rem; border-bottom: 1px solid var(--border); overflow-x: auto; scrollbar-width: none; }
	.tabs button { white-space: nowrap; border: 0; background: none; border-radius: 0; padding: 0.55rem 0.9rem; color: var(--muted); font-weight: 500; border-bottom: 3px solid transparent; margin-bottom: -1px; }
	.tabs button.on { color: var(--text); border-bottom-color: var(--accent); }
	.overview { display: grid; grid-template-columns: minmax(0, 1.25fr) minmax(0, 1fr); gap: var(--gap); align-items: start; }
	.chat-card { padding: 0; overflow: hidden; display: flex; flex-direction: column; }
	.chat-head { justify-content: space-between; padding: var(--pad) var(--pad) 0; }
	.chat-box { height: 460px; }
	.chat-full { padding: 0; overflow: hidden; height: calc(100vh - 250px); min-height: 380px; }
	.new-list { align-self: flex-start; }
	.grid { grid-template-columns: repeat(auto-fill, minmax(300px, 1fr)); align-items: start; }
	.add { flex-wrap: nowrap; }
	.notes { list-style: none; margin: 0; padding: 0.25rem var(--pad); }
	.notes li { padding: 0.5rem 0; border-bottom: 1px solid var(--border); flex-wrap: nowrap; }
	.notes li:last-child { border-bottom: 0; }
	.note { flex: 1; }
	@media (max-width: 900px) { .overview { grid-template-columns: 1fr; } .top { flex-wrap: wrap; } }
</style>
