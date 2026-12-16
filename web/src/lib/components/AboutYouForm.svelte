<script lang="ts">
	// The private Money and Health forms of "Get to know me". Answers are saved straight to the
	// database on this computer as private memories; they never pass through the AI while you type.
	import { api } from '#lib/api.ts';
	import { toast } from '#lib/state.svelte.ts';

	type Q = { id: string; label: string; question: string; hint: string };
	let { section, onclose }: { section: { id: string; title: string; blurb: string; questions?: Q[]; answers?: Record<string, string> }; onclose: () => void } = $props();

	let dlg: HTMLDialogElement;
	// svelte-ignore state_referenced_locally
	let answers = $state<Record<string, string>>({ ...(section.answers ?? {}) });
	let busy = $state(false);
	let error = $state('');
	$effect(() => dlg.showModal());

	async function save() {
		busy = true;
		error = '';
		try {
			const all = Object.fromEntries((section.questions ?? []).map((q) => [q.id, answers[q.id] ?? '']));
			await api.post(`/api/about-you/${section.id}/answers`, { answers: all });
			toast(`${section.title} saved privately on this computer.`);
			dlg.close();
		} catch (e) {
			error = (e as Error).message;
		} finally {
			busy = false;
		}
	}
</script>

<dialog bind:this={dlg} {onclose} aria-labelledby="ayf-title">
	<form class="stack" onsubmit={(e) => { e.preventDefault(); save(); }}>
		<h2 id="ayf-title">🔒 {section.title}</h2>
		<p class="small muted">{section.blurb}</p>
		<p class="small note">These answers stay in the database on this computer. The AI only sees one when you ask about {section.id === 'money' ? 'money' : 'health'}, and never any account, card or ID numbers (those are blocked). Leave anything empty.</p>
		{#each section.questions ?? [] as q (q.id)}
			<label class="q">
				<span>{q.question}</span>
				<textarea rows="2" placeholder={q.hint} bind:value={answers[q.id]}></textarea>
			</label>
		{/each}
		{#if error}<p class="err" role="alert">{error}</p>{/if}
		<div class="row end">
			<button type="button" class="ghost" onclick={() => dlg.close()}>Cancel</button>
			<button class="primary" type="submit" disabled={busy}>{busy ? 'Saving…' : 'Save'}</button>
		</div>
	</form>
</dialog>

<style>
	h2 { margin: 0; }
	p { margin: 0; }
	.note { background: var(--accent-soft); border-radius: var(--radius-sm); padding: 0.45rem 0.7rem; }
	.q { display: flex; flex-direction: column; gap: 0.25rem; }
	.q span { font-weight: 500; }
	.err { color: var(--danger, #af4931); }
	.end { justify-content: flex-end; }
	dialog { border: 1px solid var(--border); border-radius: var(--radius); background: var(--surface); color: var(--text); padding: var(--pad); width: min(600px, 94vw); max-height: 90vh; overflow: auto; box-shadow: var(--shadow); }
	dialog::backdrop { background: rgb(0 0 0 / 0.35); }
</style>
