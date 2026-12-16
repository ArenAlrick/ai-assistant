<script lang="ts">
	// Food preferences for meal planning. "panel" shows every answer, editable (each saves when you
	// leave the box). "interview" asks one question at a time, the first time. Answers are memories,
	// so they also show on the Memory tab. Regular nights ("Sunday: Pizza") are always filled in.
	import { onMount } from 'svelte';
	import { api } from '#lib/api.ts';
	import { toast } from '#lib/state.svelte.ts';

	type Question = { id: string; group: string; label: string; question: string; hint: string };
	type Regular = { day: number; meal: string; who: 'everyone' | 'adults' | 'kids' };
	let { mode = 'panel', onclose, onchange }: { mode?: 'panel' | 'interview'; onclose?: () => void; onchange?: () => void } = $props();

	const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
	let questions = $state<Question[]>([]);
	let answers = $state<Record<string, string>>({});
	let saved = $state<Record<string, string>>({});
	let regular = $state<Regular[]>([]);
	let fromChat = $state<{ id: number; subject: string; content: string }[]>([]);
	let step = $state(0); // interview: 0 = regular nights, then one per question
	let dlg = $state<HTMLDialogElement>();

	onMount(async () => {
		const p = await api.get('/api/meals/preferences');
		questions = p.questions;
		answers = { ...p.answers };
		saved = { ...p.answers };
		regular = p.regular;
		fromChat = p.fromChat ?? [];
		if (mode === 'interview') dlg?.showModal();
	});
	const groups = $derived([...new Set(questions.map((q) => q.group))]);

	async function saveAnswer(id: string) {
		if ((answers[id] ?? '') === (saved[id] ?? '')) return;
		try {
			const p = await api.post('/api/meals/preferences', { answers: { [id]: answers[id] ?? '' }, started: true });
			saved = { ...p.answers };
			onchange?.();
		} catch (e) {
			toast((e as Error).message);
		}
	}
	async function saveRegular() {
		try {
			const p = await api.post('/api/meals/preferences', { regular: regular.filter((r) => r.meal.trim()), started: true });
			regular = p.regular.length ? p.regular : regular.filter((r) => r.meal.trim());
			onchange?.();
		} catch (e) {
			toast((e as Error).message);
		}
	}
	const addRegular = () => (regular = [...regular, { day: 0, meal: '', who: 'everyone' }]);
	function removeRegular(i: number) {
		regular = regular.filter((_, j) => j !== i);
		saveRegular();
	}

	async function next() {
		if (step === 0) await saveRegular();
		else await saveAnswer(questions[step - 1].id);
		if (step < questions.length) step++;
		else dlg?.close();
	}
</script>

{#snippet regularNights()}
	<div class="stack tight">
		{#each regular as r, i (i)}
			<div class="row regular">
				<select aria-label="Night" bind:value={r.day} onchange={saveRegular}>
					{#each DAYS as d, n}<option value={n}>{d}</option>{/each}
				</select>
				<input aria-label="Dinner" placeholder="Pizza" bind:value={r.meal} onblur={saveRegular} />
				<select aria-label="For" bind:value={r.who} onchange={saveRegular}>
					<option value="everyone">Everyone</option>
					<option value="adults">Adults</option>
					<option value="kids">Kids</option>
				</select>
				<button class="ghost" aria-label="Remove" onclick={() => removeRegular(i)}>✕</button>
			</div>
		{/each}
		<div><button onclick={addRegular}>Add a regular night</button></div>
	</div>
{/snippet}

{#if mode === 'panel'}
	<div class="stack">
		<section>
			<h3>Regular nights</h3>
			<p class="small muted">Dinners that are always the same night. Plans fill these in for you.</p>
			{@render regularNights()}
		</section>
		{#each groups as g}
			<section>
				<h3>{g}</h3>
				<div class="qs">
					{#each questions.filter((q) => q.group === g) as q (q.id)}
						<label for="fp-{q.id}">{q.label}</label>
						<textarea id="fp-{q.id}" rows="1" placeholder={q.hint || q.question} title={q.question} bind:value={answers[q.id]} onblur={() => saveAnswer(q.id)}></textarea>
					{/each}
				</div>
			</section>
		{/each}
		{#if fromChat.length}
			<section>
				<h3>Saved from chat</h3>
				<p class="small muted">Food notes from your conversations. Plans use these too. Change or remove them on the <a href="/memory">Memory tab</a>.</p>
				<ul class="chat-notes">{#each fromChat as n (n.id)}<li>{n.content}{#if n.subject === 'kids meals'}<span class="small muted kid-tag">(kids)</span>{/if}</li>{/each}</ul>
			</section>
		{/if}
	</div>
{:else}
	<dialog bind:this={dlg} onclose={onclose} aria-labelledby="fi-title">
		<div class="stack">
			<p class="small muted">Food interview · {step + 1} of {questions.length + 1}</p>
			{#if step === 0}
				<h2 id="fi-title">Any dinners on set nights?</h2>
				<p class="small muted">For example, pizza every Sunday. Leave it empty if not.</p>
				{@render regularNights()}
			{:else}
				{@const q = questions[step - 1]}
				<h2 id="fi-title">{q.question}</h2>
				<!-- svelte-ignore a11y_autofocus -->
				<textarea rows="3" autofocus aria-label={q.label} placeholder={q.hint} bind:value={answers[q.id]}></textarea>
			{/if}
			<div class="row between">
				<button class="ghost" onclick={() => dlg?.close()}>Finish later</button>
				<div class="row">
					{#if step > 0}<button onclick={() => step--}>Back</button>{/if}
					<button class="primary" onclick={next}>{step === questions.length ? 'Done' : 'Next'}</button>
				</div>
			</div>
		</div>
	</dialog>
{/if}

<style>
	h3 { margin: 0 0 0.3rem; }
	.chat-notes { margin: 0.3rem 0 0; padding-left: 1.2rem; }
	.kid-tag { margin-left: 0.35rem; }
	h2 { margin: 0; }
	.tight { gap: 0.4rem; }
	.regular { flex-wrap: nowrap; }
	.regular select { width: auto; }
	.regular input { flex: 1; min-width: 6rem; }
	.qs { display: grid; grid-template-columns: minmax(10rem, 14rem) 1fr; gap: 0.4rem 0.8rem; align-items: center; }
	.qs label { font-weight: 500; }
	@media (max-width: 640px) { .qs { grid-template-columns: 1fr; } }
	dialog { border: 1px solid var(--border); border-radius: var(--radius); background: var(--surface); color: var(--text); padding: var(--pad); width: min(560px, 94vw); box-shadow: var(--shadow); }
	dialog::backdrop { background: rgb(0 0 0 / 0.35); }
	.between { justify-content: space-between; }
</style>
