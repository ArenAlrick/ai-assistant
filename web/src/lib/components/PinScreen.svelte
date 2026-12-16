<script lang="ts">
	// The iPhone's sign-in: a 6-digit PIN on a phone-style keypad. It stays signed in for 90 days.
	import { onMount } from 'svelte';
	import { api } from '#lib/api.ts';
	import { boot } from '#lib/state.svelte.ts';

	let pin = $state('');
	let length = $state(6);
	let error = $state('');
	let busy = $state(false);
	let lockedFor = $state(0);
	let shake = $state(false);
	let timer: ReturnType<typeof setInterval> | null = null;

	onMount(() => {
		api.get('/api/remote/me').then((me) => {
			length = me.pinLength ?? 6;
			if (me.lockedForSec) lock(me.lockedForSec);
		}).catch(() => {});
		return () => timer && clearInterval(timer);
	});

	function lock(sec: number) {
		lockedFor = sec;
		timer && clearInterval(timer);
		timer = setInterval(() => {
			lockedFor = Math.max(0, lockedFor - 1);
			if (!lockedFor && timer) {
				clearInterval(timer);
				error = '';
			}
		}, 1000);
	}

	async function submit() {
		busy = true;
		try {
			await api.post('/api/remote/login', { pin });
			await boot();
		} catch (e) {
			error = (e as Error).message;
			pin = '';
			shake = true;
			setTimeout(() => (shake = false), 400);
			const m = error.match(/in (\d+) minutes/);
			if (m) lock(Number(m[1]) * 60);
		} finally {
			busy = false;
		}
	}

	function press(d: string) {
		if (busy || lockedFor) return;
		if (pin.length < length) pin += d;
		if (pin.length === length) submit();
	}
	const back = () => (pin = pin.slice(0, -1));

	function onkey(e: KeyboardEvent) {
		if (/^\d$/.test(e.key)) press(e.key);
		else if (e.key === 'Backspace') back();
	}
	const mmss = (s: number) => `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
</script>

<svelte:window onkeydown={onkey} />

<div class="pin-screen">
	<img src="/icon.svg" alt="" width="64" height="64" />
	<h1>Enter your PIN</h1>
	<p class="muted small">You'll stay signed in on this phone for 90 days.</p>
	<div class="dots" class:shake aria-label="{pin.length} of {length} digits entered" role="status">
		{#each Array(length) as _, i}<span class:on={i < pin.length}></span>{/each}
	</div>
	<p class="msg" role="alert">
		{#if lockedFor}Too many wrong PINs. Try again in {mmss(lockedFor)}.{:else}{error}{/if}
	</p>
	<div class="pad" aria-label="Keypad">
		{#each ['1', '2', '3', '4', '5', '6', '7', '8', '9'] as d}
			<button onclick={() => press(d)} disabled={busy || !!lockedFor}>{d}</button>
		{/each}
		<span></span>
		<button onclick={() => press('0')} disabled={busy || !!lockedFor}>0</button>
		<button class="ghost" onclick={back} aria-label="Delete" disabled={!pin.length}>⌫</button>
	</div>
	<p class="small muted forgot">Forgot it? Set a new PIN on the computer in Settings &gt; Connectors &gt; iPhone.</p>
</div>

<style>
	.pin-screen { min-height: 100vh; display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 0.4rem; padding: 2rem 1rem calc(2rem + env(safe-area-inset-bottom)); text-align: center; }
	h1 { margin: 0.6rem 0 0; font-size: 1.4rem; }
	.dots { display: flex; gap: 0.9rem; margin: 1.2rem 0 0.4rem; }
	.dots span { width: 0.9rem; height: 0.9rem; border-radius: 999px; border: 2px solid var(--accent); }
	.dots span.on { background: var(--accent); }
	.shake { animation: shake 0.35s; }
	@keyframes shake { 25% { transform: translateX(-8px); } 75% { transform: translateX(8px); } }
	@media (prefers-reduced-motion: reduce) { .shake { animation: none; } }
	.msg { min-height: 1.4rem; color: var(--danger); margin: 0; }
	.pad { display: grid; grid-template-columns: repeat(3, 4.5rem); gap: 0.9rem; margin-top: 0.6rem; }
	.pad button { height: 4.5rem; border-radius: 999px; font-size: 1.6rem; font-weight: 500; background: var(--surface); border: 1px solid var(--border); }
	.pad button:active:not(:disabled) { background: var(--accent-soft); }
	.pad .ghost { background: transparent; border: 0; }
	.forgot { margin-top: 1.5rem; max-width: 18rem; }
</style>
