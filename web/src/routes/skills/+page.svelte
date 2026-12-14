<script lang="ts">
	import { onMount } from 'svelte';
	import { goto } from '$app/navigation';
	import { api } from '#lib/api.ts';
	import { markdown } from '#lib/markdown.ts';

	let skills = $state<{ name: string; description: string; files: string[] }[]>([]);
	let open = $state<{ name: string; file: string; text: string } | null>(null);
	onMount(async () => (skills = await api.get('/api/skills')));

	async function view(name: string, file = 'SKILL.md') {
		const r = await api.get(`/api/skills/${name}?file=${encodeURIComponent(file)}`);
		open = { name, file, text: r.text.replace(/^---[\s\S]*?---\n/, '') };
	}
	function create() {
		sessionStorage.setItem('draft', "I'd like to make a new skill.");
		goto('/');
	}
</script>

<div class="page stack">
	<div class="row head">
		<h1>Skills</h1>
		<button class="primary" onclick={create}>Create a new skill</button>
	</div>
	<p class="muted">What the assistant knows how to do. Each skill has instructions, background, known pitfalls and helper scripts.</p>
	<div class="grid">
		{#each skills as s (s.name)}
			<article class="card">
				<h2>{s.name}</h2>
				<p class="small">{s.description}</p>
				<div class="row files">
					{#each s.files as f}<button class="ghost small" onclick={() => view(s.name, f)}>{f}</button>{/each}
				</div>
			</article>
		{/each}
	</div>
	{#if open}
		<div class="overlay" role="presentation" onclick={(e) => e.target === e.currentTarget && (open = null)}>
			<div class="card dialog" role="dialog" aria-modal="true" aria-label="{open.name} {open.file}">
				<div class="row head"><h2>{open.name} / {open.file}</h2><button class="ghost" onclick={() => (open = null)}>Close</button></div>
				{#if open.file.endsWith('.md')}<div class="md">{@html markdown(open.text)}</div>{:else}<pre>{open.text}</pre>{/if}
			</div>
		</div>
	{/if}
</div>

<style>
	.head { justify-content: space-between; }
	.files { gap: 0.1rem; }
	.files button { padding: 0.15rem 0.4rem; color: var(--accent); }
	.overlay { position: fixed; inset: 0; background: rgb(0 0 0 / 0.4); display: grid; place-items: center; z-index: 40; padding: 1rem; }
	.dialog { width: min(820px, 100%); max-height: 85vh; overflow: auto; }
	pre { white-space: pre-wrap; font-size: 0.85rem; background: var(--surface-2); padding: 1rem; border-radius: var(--radius-sm); }
</style>
