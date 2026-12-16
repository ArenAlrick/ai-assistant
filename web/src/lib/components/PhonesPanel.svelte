<script lang="ts">
	// Settings > Connectors on the computer: phones signed in with the PIN, and a Sign out for each.
	import { api } from '#lib/api.ts';
	import { app, toast } from '#lib/state.svelte.ts';

	type Device = { id: number; name: string; tailscaleUser: string | null; createdAt: string; lastSeenAt: string; expiresAt: string; notifications: boolean };
	let devices = $state<Device[] | null>(null);

	async function load() {
		devices = await api.get('/api/remote/devices');
	}
	$effect(() => {
		app.phonesVersion;
		load();
	});

	async function signOut(d: Device) {
		if (!confirm(`Sign out this ${d.name}? It will need the PIN again.`)) return;
		await api.del(`/api/remote/devices/${d.id}`);
		toast(`${d.name} signed out`);
		load();
	}
	const day = (iso: string) => new Date(iso).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
	const ago = (iso: string) => {
		const m = Math.round((Date.now() - new Date(iso).getTime()) / 60_000);
		return m < 10 ? 'just now' : m < 60 ? `${m} minutes ago` : m < 1440 ? `${Math.round(m / 60)} hours ago` : `${Math.round(m / 1440)} days ago`;
	};
</script>

{#if devices && (devices.length || app.connectors.find((c) => c.id === 'iphone')?.connected)}
	<div class="card stack phones">
		<h3>Signed-in phones</h3>
		{#if !devices.length}
			<p class="small muted">None yet. Open the app's address on your iPhone and enter the PIN.</p>
		{:else}
			<ul>
				{#each devices as d (d.id)}
					<li>
						<div>
							<strong>{d.name}</strong>
							<span class="chip" class:accent={d.notifications}>{d.notifications ? 'Notifications on' : 'Notifications off'}</span>
							<p class="small muted">Last used {ago(d.lastSeenAt)} · signed in {day(d.createdAt)} · asks for the PIN again after {day(d.expiresAt)}</p>
						</div>
						<button class="ghost danger" onclick={() => signOut(d)}>Sign out</button>
					</li>
				{/each}
			</ul>
		{/if}
	</div>
{/if}

<style>
	.phones { margin-top: 1rem; }
	.phones h3 { margin: 0; }
	ul { list-style: none; margin: 0; padding: 0; display: grid; gap: 0.6rem; }
	li { display: flex; justify-content: space-between; align-items: center; gap: 1rem; border-top: 1px solid var(--border); padding-top: 0.6rem; }
	li p { margin: 0.2rem 0 0; }
</style>
