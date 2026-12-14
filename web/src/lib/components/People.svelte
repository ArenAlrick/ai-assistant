<script lang="ts">
	import { onMount } from 'svelte';
	import { api } from '#lib/api.ts';
	import { toast } from '#lib/state.svelte.ts';

	type Person = { name: string; relation: string; birthday: string | null; birth_year: number | null };
	let people = $state<Person[]>([]);
	let others = $state<{ key: string; name: string; kind: string; date: { m: number; d: number } }[]>([]);
	let form = $state({ name: '', relation: '', birthday: '' });
	let occ = $state({ name: '', date: '', kind: 'anniversary' });

	async function load() {
		people = await api.get('/api/people');
		others = (await api.get('/api/occasions')).filter((o: any) => o.kind === 'anniversary' || o.kind === 'custom');
	}
	onMount(load);

	// <input type=date> gives YYYY-MM-DD; the server stores MM-DD (+ year when it's a birth year).
	async function addPerson() {
		if (!form.name.trim()) return;
		const [y, m, d] = form.birthday ? form.birthday.split('-') : [];
		await api.post('/api/people', { name: form.name.trim(), relation: form.relation.trim(), birthday: m ? `${m}-${d}` : undefined, birthYear: y && Number(y) < new Date().getFullYear() ? Number(y) : undefined });
		form = { name: '', relation: '', birthday: '' };
		toast('Saved. Birthday reminders are on.');
		load();
	}
	async function removePerson(p: Person) {
		if (!confirm(`Remove ${p.name}?`)) return;
		await api.del(`/api/people/${encodeURIComponent(p.name)}`);
		load();
	}
	async function addOccasion() {
		if (!occ.name.trim() || !occ.date) return;
		const [y, m, d] = occ.date.split('-');
		await api.post('/api/occasions', { name: occ.name.trim(), kind: occ.kind, date: `${m}-${d}`, startYear: Number(y) < new Date().getFullYear() ? Number(y) : undefined });
		occ = { name: '', date: '', kind: 'anniversary' };
		load();
	}
	async function removeOccasion(key: string) {
		await api.del(`/api/occasions/${encodeURIComponent(key)}`);
		load();
	}
	const md = (s: string | null) => (s ? new Date(`2000-${s}T12:00:00`).toLocaleDateString(undefined, { month: 'long', day: 'numeric' }) : '—');
</script>

<ul class="list">
	{#each people as p (p.name)}
		<li class="row">
			<strong>{p.name}</strong><span class="muted">{p.relation}</span><span>Birthday {md(p.birthday)}</span>
			<button class="ghost danger small" onclick={() => removePerson(p)} aria-label="Remove {p.name}">Remove</button>
		</li>
	{:else}
		<li class="muted">No one yet.</li>
	{/each}
	{#each others as o (o.key)}
		<li class="row">
			<strong>{o.name}</strong><span class="muted">{o.kind}</span><span>{new Date(2000, o.date.m - 1, o.date.d).toLocaleDateString(undefined, { month: 'long', day: 'numeric' })}</span>
			<button class="ghost danger small" onclick={() => removeOccasion(o.key)}>Remove</button>
		</li>
	{/each}
</ul>

<form class="row add" onsubmit={(e) => { e.preventDefault(); addPerson(); }}>
	<input placeholder="Name" bind:value={form.name} aria-label="Name" />
	<input placeholder="Relation (wife, son…)" bind:value={form.relation} aria-label="Relation" />
	<input type="date" bind:value={form.birthday} aria-label="Birthday" />
	<button type="submit">Add person</button>
</form>
<form class="row add" onsubmit={(e) => { e.preventDefault(); addOccasion(); }}>
	<input placeholder="Other yearly date (e.g. Wedding anniversary)" bind:value={occ.name} aria-label="Occasion name" />
	<input type="date" bind:value={occ.date} aria-label="Date" />
	<button type="submit">Add date</button>
</form>

<style>
	.list { list-style: none; padding: 0; margin: 0 0 0.75rem; }
	.list li { padding: 0.45rem 0; border-bottom: 1px solid var(--border); gap: 0.9rem; }
	.list li button { margin-left: auto; }
	.add { flex-wrap: nowrap; margin-top: 0.5rem; }
	.add input { flex: 1; }
	@media (max-width: 760px) { .add { flex-wrap: wrap; } }
</style>
