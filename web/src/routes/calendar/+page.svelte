<script lang="ts">
	// The Calendar tab: Google and Skylight events for the next two weeks (more on request), then
	// birthdays and holidays. An event on both calendars is shown once, marked with both.
	import { onMount } from 'svelte';
	import { api } from '#lib/api.ts';
	import { app } from '#lib/state.svelte.ts';

	type Ev = {
		id: string; title: string; start: string; end: string | null; allDay: boolean; location: string | null; who: string[];
		sources: string[]; calendar?: string; color?: string; url?: string; notes?: string;
	};
	type Status = { connected: boolean; error?: string };
	const NAMES: Record<string, string> = { google: 'Google', skylight: 'Skylight' };
	const FILTER_KEY = 'calendar.hidden';

	let occasions = $state<any[]>([]);
	let events = $state<Ev[]>([]);
	let status = $state<Record<string, Status>>({});
	let loading = $state(true);
	let loadingMore = $state(false);
	let weeks = $state(2);
	let until = $state(new Date()); // the day after the last one loaded
	let hidden = $state<string[]>(JSON.parse(localStorage.getItem(FILTER_KEY) ?? '[]'));
	let open = $state<Ev | null>(null);
	let dlg = $state<HTMLDialogElement>();

	const connected = (id: string) => app.connectors.find((c) => c.id === id)?.connected;
	const anyConnected = $derived(connected('google') || connected('skylight'));
	const sourcesOn = $derived(Object.keys(NAMES).filter((s) => status[s]?.connected));

	const ymd = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
	const addDays = (d: Date, n: number) => { const x = new Date(d); x.setDate(x.getDate() + n); return x; };

	async function load(from: Date, days: number) {
		const to = addDays(from, days);
		const r = await api.get(`/api/calendar/events?from=${ymd(from)}&to=${ymd(to)}`);
		until = to;
		status = r.sources ?? {};
		return r.events as Ev[];
	}

	onMount(async () => {
		occasions = (await api.get('/api/occasions')).filter((o: any) => o.daysLeft <= 120);
		try {
			events = await load(new Date(), 15); // the next two weeks (the end date is exclusive)
		} finally {
			loading = false;
		}
	});

	async function more() {
		loadingMore = true;
		try {
			events = [...events, ...(await load(until, 14))];
			weeks += 2;
		} finally {
			loadingMore = false;
		}
	}

	function toggle(s: string) {
		hidden = hidden.includes(s) ? hidden.filter((h) => h !== s) : [...hidden, s];
		localStorage.setItem(FILTER_KEY, JSON.stringify(hidden));
	}

	function show(e: Ev) {
		open = e;
		queueMicrotask(() => dlg?.showModal());
	}

	const shown = $derived(events.filter((e) => e.sources.some((s) => !hidden.includes(s))));
	const dayKey = (e: Ev) => (e.allDay ? e.start.slice(0, 10) : ymd(new Date(e.start)));
	const days = $derived([...new Set(shown.map(dayKey))].sort());
	const dayLabel = (k: string) => {
		const d = new Date(k + 'T12:00');
		if (k === ymd(new Date())) return 'Today';
		if (k === ymd(addDays(new Date(), 1))) return 'Tomorrow';
		return d.toLocaleDateString(undefined, { weekday: 'long', month: 'short', day: 'numeric' });
	};
	const clock = (s: string) => new Date(s).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
	const time = (e: Ev) => (e.allDay ? 'All day' : clock(e.start));
	const longWhen = (e: Ev) => {
		const day = (k: string) => new Date(k + 'T12:00').toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric' });
		if (e.allDay) {
			const first = e.start.slice(0, 10);
			const last = e.end ? ymd(addDays(new Date(e.end.slice(0, 10) + 'T12:00'), -1)) : first; // Google's end date is exclusive
			return last > first ? `${day(first)} to ${day(last)}, all day` : `${day(first)}, all day`;
		}
		return `${day(dayKey(e))}, ${clock(e.start)}${e.end ? ` to ${clock(e.end)}` : ''}`;
	};
	const where = (e: Ev) => e.sources.map((s) => (s === 'google' && e.calendar ? e.calendar : NAMES[s] ?? s)).join(' + ');
	/** Google event notes can be HTML; show them as plain text with line breaks kept. */
	const plain = (html: string) => {
		const doc = new DOMParser().parseFromString(html.replace(/<br\s*\/?>/gi, '\n').replace(/<\/(p|div|li)>/gi, '\n'), 'text/html');
		return (doc.body.textContent ?? '').replace(/\n{3,}/g, '\n\n').trim();
	};
	const label = (d: any) => new Date(d.y, d.m - 1, d.d).toLocaleDateString(undefined, { weekday: 'short', month: 'long', day: 'numeric' });
</script>

<div class="page stack">
	<h1>Calendar</h1>

	<div class="head">
		<h2>Next {weeks} weeks</h2>
		{#if sourcesOn.length > 1}
			<div class="filters" role="group" aria-label="Show events from">
				{#each sourcesOn as s}
					<button class="chip" aria-pressed={!hidden.includes(s)} onclick={() => toggle(s)}>{NAMES[s]}</button>
				{/each}
			</div>
		{/if}
	</div>

	{#if !anyConnected}
		<div class="card">
			<p>Connect Google Calendar or Skylight to see your family's events here.</p>
			<a class="btn" href="/settings?section=connectors">Connect a calendar</a>
		</div>
	{:else if loading}
		<p class="muted">Loading your calendars…</p>
	{:else}
		{#each Object.entries(status) as [s, st]}
			{#if st.error}<p class="notice" role="status">Couldn't load {NAMES[s] ?? s} events: {st.error}</p>{/if}
		{/each}
		{#each days as k (k)}
			<section class="card day">
				<h3>{dayLabel(k)}</h3>
				<ul class="list">
					{#each shown.filter((e) => dayKey(e) === k) as e (e.sources.join() + e.id)}
						<li>
							<button class="row" onclick={() => show(e)}>
								<span class="when">{time(e)}</span>
								<span class="what">
									<span class="dot" style:background={e.color ?? 'var(--muted)'} aria-hidden="true"></span>
									{e.title}{#if e.location}<span class="muted small">&nbsp;· {e.location}</span>{/if}
								</span>
								<span class="muted small">{where(e)}{#if e.who.length && !e.sources.includes('google')}&nbsp;· {e.who.join(', ')}{/if}</span>
							</button>
						</li>
					{/each}
				</ul>
			</section>
		{:else}
			<p class="muted">Nothing on {hidden.length ? 'the calendars you picked' : 'your calendars'} for these weeks.</p>
		{/each}
		<button class="more" onclick={more} disabled={loadingMore}>{loadingMore ? 'Loading…' : 'Show 2 more weeks'}</button>
		{#if !connected('google')}
			<p class="muted small">Want your Google Calendar here too? <a href="/settings?section=connectors">Connect Google</a>.</p>
		{:else if !connected('skylight')}
			<p class="muted small">Want the Skylight calendar here too? <a href="/settings?section=connectors">Connect Skylight</a>.</p>
		{/if}
	{/if}

	<h2>Birthdays and holidays (next 4 months)</h2>
	<ul class="card list">
		{#each occasions as o (o.key)}
			<li><span class="when">{label(o.date)}</span><span>{o.name}</span><span class="muted small">{o.daysLeft} days</span></li>
		{/each}
	</ul>
</div>

{#if open}
	<dialog bind:this={dlg} onclose={() => (open = null)} aria-labelledby="ev-title">
		<div class="stack">
			<h2 id="ev-title"><span class="dot" style:background={open.color ?? 'var(--muted)'} aria-hidden="true"></span>{open.title}</h2>
			<p>{longWhen(open)}</p>
			{#if open.location}<p><span class="muted">Where:</span> {open.location}</p>{/if}
			{#if open.who.length}<p><span class="muted">Who:</span> {open.who.join(', ')}</p>{/if}
			<p><span class="muted">Calendar:</span> {where(open)}</p>
			{#if open.notes}<p class="notes">{plain(open.notes)}</p>{/if}
			<div class="actions">
				{#if open.url}<a class="btn" href={open.url} target="_blank" rel="noopener">Open in Google Calendar</a>{/if}
				<button class="primary" onclick={() => dlg?.close()}>Close</button>
			</div>
		</div>
	</dialog>
{/if}

<style>
	.head { display: flex; align-items: center; justify-content: space-between; gap: 0.75rem; flex-wrap: wrap; }
	.head h2 { margin: 0; }
	.filters { display: flex; gap: 0.4rem; }
	.filters .chip { cursor: pointer; border: 1px solid var(--border); }
	.filters .chip[aria-pressed='false'] { background: transparent; color: var(--muted); text-decoration: line-through; }
	.list { list-style: none; padding: 0.25rem var(--pad); margin: 0; }
	.day .list { padding: 0; }
	.day h3 { margin: 0 0 0.25rem; }
	.list li { display: grid; grid-template-columns: 12rem 1fr auto; gap: 0.5rem; padding: 0.5rem 0; border-bottom: 1px solid var(--border); }
	.day .list li { display: block; padding: 0; }
	.row { all: unset; box-sizing: border-box; width: 100%; display: grid; grid-template-columns: 6rem 1fr auto; gap: 0.5rem; padding: 0.5rem 0.25rem; cursor: pointer; border-radius: var(--radius-sm); }
	.row:hover { background: var(--surface-2); }
	.row:focus-visible { outline: 2px solid var(--accent); }
	.list li:last-child { border-bottom: 0; }
	.when { color: var(--muted); }
	.dot { display: inline-block; width: 0.6rem; height: 0.6rem; border-radius: 50%; margin-right: 0.45rem; vertical-align: 0.05em; }
	.notice { background: var(--warm-soft); border-radius: var(--radius-sm); padding: 0.6rem 0.8rem; }
	.more { align-self: flex-start; }
	dialog { border: 1px solid var(--border); border-radius: var(--radius); background: var(--surface); color: var(--text); padding: var(--pad); width: min(32rem, 92vw); box-shadow: var(--shadow); }
	dialog::backdrop { background: rgb(0 0 0 / 0.35); }
	dialog h2 { margin: 0; }
	dialog p { margin: 0; }
	.notes { white-space: pre-wrap; background: var(--surface-2); border-radius: var(--radius-sm); padding: 0.6rem 0.8rem; max-height: 14rem; overflow: auto; }
	.actions { display: flex; gap: 0.5rem; justify-content: flex-end; flex-wrap: wrap; }
	@media (max-width: 760px) {
		.list li, .row { grid-template-columns: 1fr; gap: 0.1rem; }
	}
</style>
