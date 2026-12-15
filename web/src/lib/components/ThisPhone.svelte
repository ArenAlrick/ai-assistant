<script lang="ts">
	// Settings > This iPhone (shown only on the phone): notifications on or off, a test, and sign out.
	import { onMount } from 'svelte';
	import { toast } from '#lib/state.svelte.ts';
	import { disableNotifications, enableNotifications, pushState, sendTestNotification, signOutThisPhone, type PushState } from '#lib/phone.ts';

	let pushSt = $state<PushState | null>(null);
	let busy = $state(false);
	onMount(async () => (pushSt = await pushState()));

	async function run(fn: () => Promise<string | null | void>) {
		busy = true;
		try {
			const msg = await fn();
			if (msg) toast(msg, undefined, 9000);
			pushSt = await pushState();
		} catch (e) {
			toast((e as Error).message);
		} finally {
			busy = false;
		}
	}

	const label: Record<PushState, string> = {
		on: 'On. Reminders arrive here and on the computer.',
		off: 'Off.',
		blocked: 'Blocked in the iPhone’s Settings > Notifications. Turn them on there first.',
		'needs-home-screen': 'Only available in the Home Screen app. In Safari, tap Share, then Add to Home Screen, and open it from there.',
		unsupported: 'This phone can’t get web notifications (iOS 16.4 or newer is needed).'
	};
</script>

<div class="card stack">
	<h3>Notifications</h3>
	{#if pushSt}
		<p>{label[pushSt]}</p>
		<div class="row">
			{#if pushSt === 'off'}<button class="primary" disabled={busy} onclick={() => run(enableNotifications)}>Turn on notifications</button>{/if}
			{#if pushSt === 'on'}
				<button disabled={busy} onclick={() => run(sendTestNotification)}>Send a test</button>
				<button class="ghost" disabled={busy} onclick={() => run(async () => (await disableNotifications(), 'Notifications are off on this iPhone.'))}>Turn off</button>
			{/if}
		</div>
	{/if}
</div>
<br />
<div class="card stack">
	<h3>Sign out</h3>
	<p class="small muted">Signs this phone out and stops its notifications. You'll need the PIN to get back in. Connectors, the PIN and backups can only be changed on the computer.</p>
	<div class="row"><button class="ghost danger" onclick={() => confirm('Sign out of this iPhone?') && signOutThisPhone()}>Sign out of this iPhone</button></div>
</div>
