<script lang="ts">
	import { app, toast, updateSettings, type Field } from '#lib/state.svelte.ts';

	let { field }: { field: Field } = $props();
	const id = $derived('f-' + field.path.replace(/\./g, '-'));
	const value = $derived(field.path.split('.').reduce((o: any, k) => o?.[k], app.settings));
	let error = $state('');

	async function save(v: unknown) {
		error = '';
		try {
			await updateSettings({ [field.path]: v });
		} catch (e) {
			error = (e as Error).message;
		}
	}
	function listText(v: unknown) {
		return Array.isArray(v) ? v.join(', ') : '';
	}
</script>

<div class="field" class:toggle={field.type === 'toggle'}>
	{#if field.type === 'toggle'}
		<label for={id}>{field.label}</label>
		<input id={id} type="checkbox" role="switch" checked={!!value} onchange={(e) => save(e.currentTarget.checked)} />
	{:else}
		<label for={id}>{field.label}</label>
		{#if field.type === 'select'}
			<select id={id} value={value} onchange={(e) => save(e.currentTarget.value)}>
				{#each field.options ?? [] as o}<option value={o.value}>{o.label}</option>{/each}
			</select>
		{:else if field.type === 'time'}
			<input id={id} type="time" value={value} onchange={(e) => save(e.currentTarget.value)} />
		{:else if field.type === 'number'}
			<input id={id} type="number" min={field.min} max={field.max} value={value} onchange={(e) => save(Number(e.currentTarget.value))} />
		{:else if field.type === 'numberList' || field.type === 'textList'}
			<input id={id} type="text" value={listText(value)} placeholder="Separate with commas" onchange={(e) => save(e.currentTarget.value)} />
		{:else}
			<input id={id} type={field.type === 'email' ? 'email' : 'text'} value={value} onchange={(e) => save(e.currentTarget.value)} />
		{/if}
	{/if}
	{#if field.help}<p class="help small muted">{field.help}</p>{/if}
	{#if error}<p class="err small" role="alert">{error}</p>{/if}
</div>

<style>
	.field { padding: 0.65rem 0; border-bottom: 1px solid var(--border); }
	.field:last-child { border-bottom: 0; }
	.toggle { display: grid; grid-template-columns: 1fr auto; align-items: center; }
	.toggle label { margin: 0; font-weight: 500; }
	.toggle .help, .toggle .err { grid-column: 1 / -1; }
	input[type='checkbox'] {
		appearance: none; width: 2.6rem; height: 1.5rem; border-radius: 999px; background: var(--chip);
		position: relative; cursor: pointer; padding: 0; border: 1px solid var(--border); transition: background 0.15s;
	}
	input[type='checkbox']::after {
		content: ''; position: absolute; top: 2px; left: 2px; width: 1.1rem; height: 1.1rem; border-radius: 50%;
		background: var(--surface); box-shadow: var(--shadow); transition: transform 0.15s;
	}
	input[type='checkbox']:checked { background: var(--accent); }
	input[type='checkbox']:checked::after { transform: translateX(1.1rem); }
	input[type='time'], input[type='number'], select { max-width: 16rem; }
	.help, .err { margin: 0.3rem 0 0; }
	.err { color: var(--danger); }
</style>
