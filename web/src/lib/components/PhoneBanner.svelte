<script lang="ts">
	// On a phone: in a browser tab, explains how to install the app (Add to Home Screen on iPhone; a
	// one-tap Install button on Android when Chrome offers it). In the installed app, offers to turn on
	// notifications. Either can be put off with "Not now".
	import { onMount } from 'svelte';
	import { isAndroid, isStandalone, phoneWord, toast } from '#lib/state.svelte.ts';
	import { enableNotifications, installApp, pushState, watchInstall, type PushState } from '#lib/phone.ts';

	let pushSt = $state<PushState | null>(null);
	let standalone = $state(false);
	let android = $state(false);
	let canInstall = $state(false);
	let hidden = $state(false);
	let busy = $state(false);
	const key = $derived(standalone ? 'banner:notifications' : 'banner:homescreen');

	onMount(() => {
		standalone = isStandalone();
		android = isAndroid();
		const stop = watchInstall((v) => (canInstall = v));
		(async () => {
			pushSt = await pushState();
			// "Not now" waits a week before asking again.
			hidden = Date.now() - Number(localStorage.getItem(key) ?? 0) < 7 * 86_400_000;
		})();
		return stop;
	});

	function later() {
		localStorage.setItem(key, String(Date.now()));
		hidden = true;
	}

	async function install() {
		busy = true;
		try {
			if (await installApp()) toast('Installed. Open it from its new icon on your home screen, then turn on notifications there.', undefined, 9000);
		} finally {
			busy = false;
		}
	}

	async function turnOn() {
		busy = true;
		try {
			const msg = await enableNotifications();
			if (msg) toast(msg, undefined, 9000);
			else toast(`Notifications are on. Reminders will show up on this ${phoneWord()}.`);
			pushSt = await pushState();
		} catch (e) {
			toast((e as Error).message);
		} finally {
			busy = false;
		}
	}
</script>

{#if pushSt && !hidden}
	{#if !standalone && pushSt === 'needs-home-screen'}
		{#if android}
			<div class="phone-banner" role="region" aria-label="Install the app">
				{#if canInstall}
					<p><strong>Install this app on your phone</strong> for a full-screen app and reminders as notifications.</p>
					<div class="row">
						<button class="primary" onclick={install} disabled={busy}>Install</button>
						<button class="ghost" onclick={later}>Not now</button>
					</div>
				{:else}
					<p><strong>Install this app on your phone</strong> for a full-screen app and reminders as notifications: tap Chrome’s <strong>⋮</strong> menu, then <strong>Install app</strong> (or <strong>Add to Home screen</strong>).</p>
					<button class="ghost" onclick={later}>Not now</button>
				{/if}
			</div>
		{:else}
			<div class="phone-banner" role="region" aria-label="Add to Home Screen">
				<p><strong>Add this app to your Home Screen</strong> for a full-screen app and reminders as notifications: tap <strong>Share</strong> <span aria-hidden="true">(□↑)</span>, then <strong>Add to Home Screen</strong>.</p>
				<button class="ghost" onclick={later}>Not now</button>
			</div>
		{/if}
	{:else if standalone && pushSt === 'off'}
		<div class="phone-banner" role="region" aria-label="Notifications">
			<p><strong>Get reminders on this {phoneWord()}?</strong> They follow your quiet hours and daily limit.</p>
			<div class="row">
				<button class="primary" onclick={turnOn} disabled={busy}>{busy ? 'Turning on…' : 'Turn on notifications'}</button>
				<button class="ghost" onclick={later}>Not now</button>
			</div>
		</div>
	{/if}
{/if}

<style>
	.phone-banner { display: flex; flex-wrap: wrap; align-items: center; gap: 0.5rem 1rem; justify-content: space-between; padding: 0.7rem var(--pad); background: var(--accent-soft); border-bottom: 1px solid var(--border); }
	.phone-banner p { margin: 0; flex: 1 1 16rem; }
	.row { display: flex; gap: 0.4rem; }
</style>
