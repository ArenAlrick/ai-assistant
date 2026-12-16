// App-wide reactive state, kept fresh by server events.
import { api, ApiError, subscribe, whenSignInNeeded } from './api.ts';

export type Nudge = { id: number; key: string; kind: string; ref: string | null; title: string; body: string; priority: number; dueAt: string; status: string };
export type Field = { path: string; label: string; type: string; help?: string; options?: { value: string; label: string }[]; min?: number; max?: number };
export type Space = { id: number; slug: string; name: string; color: string; date: string | null; description: string; budget: string; occasionKey: string | null; archived: boolean };
export type ListInfo = { id: number; key: string; title: string; spaceId: number; sync: boolean; open: number; total: number };
export type Item = { id: number; text: string; done: number; added_by?: string };
export type Section = { id: string; title: string; description: string; fields: Field[] };

export const app = $state({
	ready: false,
	offline: false,
	settings: null as any,
	schema: [] as Section[],
	nudges: [] as Nudge[],
	grocery: [] as { id: number; text: string; done: number }[],
	usage: null as null | { costUsd: number; capUsd: number; percent: number; calls: number },
	connectors: [] as { id: string; name: string; connected: boolean }[],
	/** Bumped when a browser sign-in (Google) comes back, so an open Connect wizard can move on. */
	connectorReturn: { id: '', n: 0 },
	toasts: [] as { id: number; text: string; undo?: () => void }[],
	isAppWindow: false,
	grocerySync: null as null | { ok: boolean; at: string; error?: string },
	memoryVersion: 0,
	plansVersion: 0,
	mealsVersion: 0,
	spaces: [] as Space[],
	listsVersion: 0,
	/** True on a phone (reached through Tailscale); false on this computer. */
	remote: false,
	/** The phone needs its PIN before anything else loads. */
	needsPin: false,
	/** Signed-in phones changed (sign-ins, sign-outs, notifications turned on). */
	phonesVersion: 0,
	agentsVersion: 0,
	/** Coding jobs waiting on you (a question, or approval to push or open a pull request). */
	agentsNeedYou: 0,
	/** The computer the assistant runs on, and whether it's the installed desktop app. */
	system: { platform: 'linux', desktopApp: false, version: '' },
	/** Update news from the desktop app (see Settings > About). */
	update: null as null | UpdateStatus,
	/** A new install: show the welcome wizard. */
	welcome: false
});

export type UpdateStatus = { state: 'idle' | 'checking' | 'available' | 'downloading' | 'ready' | 'none' | 'error' | 'manual' | 'unavailable'; version?: string; percent?: number; error?: string; url?: string; current?: string };

/** True when running as the installed app (not a Safari or Chrome tab). */
export const isStandalone = () => matchMedia('(display-mode: standalone)').matches || (navigator as any).standalone === true;

/** An Android phone (Chrome installs the app and shows notifications its own way). */
export const isAndroid = () => /Android/i.test(navigator.userAgent);

/** "iPhone" on an iPhone, "phone" anywhere else, so wording matches the device in your hand. */
export const phoneWord = () => (/iPhone/.test(navigator.userAgent) ? 'iPhone' : 'phone');

/** The number on the Home Screen icon follows the reminders waiting. */
export function updateBadge() {
	const n = navigator as Navigator & { setAppBadge?: (n?: number) => Promise<void>; clearAppBadge?: () => Promise<void> };
	if (!n.setAppBadge) return;
	(app.nudges.length ? n.setAppBadge(app.nudges.length) : n.clearAppBadge!()).catch(() => {});
}

const NEEDS_YOU = ['waiting', 'ready', 'pushed'];
let agentsTimer: ReturnType<typeof setTimeout> | null = null;
/** Recount coding jobs that need you (debounced: jobs change often while they run). */
export function refreshAgents() {
	app.agentsVersion++;
	if (agentsTimer) return;
	agentsTimer = setTimeout(async () => {
		agentsTimer = null;
		try {
			const jobs: { status: string }[] = await api.get('/api/agents/jobs');
			app.agentsNeedYou = jobs.filter((j) => NEEDS_YOU.includes(j.status)).length;
		} catch {
			/* offline; next event retries */
		}
	}, 400);
}

export async function refreshSpaces() {
	app.spaces = await api.get('/api/spaces');
}

/** "Thu, Dec 31 · 17 days" for a space's date. */
export function spaceWhen(date: string | null): string {
	if (!date) return '';
	const d = new Date(`${date}T12:00:00`);
	const today = new Date();
	today.setHours(12, 0, 0, 0);
	const days = Math.round((d.getTime() - today.getTime()) / 86_400_000);
	const label = d.toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric', year: d.getFullYear() === today.getFullYear() ? undefined : 'numeric' });
	const rel = days === 0 ? 'today' : days === 1 ? 'tomorrow' : days > 0 ? `${days} days` : days === -1 ? 'yesterday' : `${-days} days ago`;
	return `${label} · ${rel}`;
}

let toastId = 0;
export function toast(text: string, undo?: () => void, ms = 6000) {
	const id = ++toastId;
	app.toasts.push({ id, text, undo });
	setTimeout(() => (app.toasts = app.toasts.filter((t) => t.id !== id)), ms);
}

export function applyAppearance() {
	const a = app.settings?.appearance;
	if (!a) return;
	localStorage.setItem('appearance', JSON.stringify(a));
	const dark = a.theme === 'dark' || (a.theme === 'system' && matchMedia('(prefers-color-scheme: dark)').matches);
	const el = document.documentElement;
	el.dataset.theme = dark ? 'dark' : 'light';
	el.dataset.palette = a.palette;
	el.dataset.density = a.density;
	el.style.fontSize = `calc(var(--text-size) * ${(a.textScale ?? 100) / 100})`;
	document.title = app.settings.general.assistantName || 'Assistant';
}

export async function updateSettings(changes: Record<string, unknown>) {
	const r = await api.patch('/api/settings', { changes });
	app.settings = r.settings;
	applyAppearance();
}

export async function refreshNudges() {
	app.nudges = (await api.get('/api/nudges')).active;
}

let stopEvents: (() => void) | null = null;
let colorListener = false;

export async function boot() {
	const params = new URLSearchParams(location.search);
	if (params.get('app') === '1') sessionStorage.setItem('appWindow', '1');
	app.isAppWindow = sessionStorage.getItem('appWindow') === '1' || matchMedia('(display-mode: standalone)').matches;
	whenSignInNeeded(() => {
		app.needsPin = true;
		app.ready = false;
		stopEvents?.();
		stopEvents = null;
	});
	try {
		const b = await api.get('/api/bootstrap');
		Object.assign(app, { remote: !!b.remote, needsPin: false, settings: b.settings, schema: b.schema, nudges: b.nudges, grocery: b.grocery, usage: b.usage, connectors: b.connectors, spaces: b.spaces ?? [], system: b.system ?? app.system, welcome: !!b.welcome, ready: true });
		applyAppearance();
	} catch (e) {
		if (e instanceof ApiError && e.status === 401) return; // the PIN screen shows; it calls boot() again
		app.offline = true;
		setTimeout(boot, 3000);
		return;
	}
	app.offline = false;
	updateBadge();
	if (!colorListener) {
		colorListener = true;
		matchMedia('(prefers-color-scheme: dark)').addEventListener('change', applyAppearance);
	}
	refreshAgents();
	stopEvents?.();
	stopEvents = subscribe({
		nudge: (n: Nudge) => {
			if (!app.nudges.some((x) => x.id === n.id)) app.nudges = [n, ...app.nudges];
			updateBadge();
		},
		nudges: () => refreshNudges().then(updateBadge),
		phones: () => app.phonesVersion++,
		list: (d: { list: string; items: any[]; sync?: any }) => {
			if (d.list === 'grocery') app.grocery = d.items;
			app.listsVersion++;
			if (d.sync) app.grocerySync = d.sync;
		},
		settings: (s: any) => {
			app.settings = s;
			applyAppearance();
		},
		usage: (u: any) => (app.usage = u),
		memory: () => app.memoryVersion++,
		plans: () => app.plansVersion++,
		spaces: () => refreshSpaces(),
		meals: () => app.mealsVersion++,
		agents: () => refreshAgents(),
		'agents-log': () => app.agentsVersion++,
		connectors: async () => (app.connectors = (await api.get('/api/bootstrap')).connectors),
		update: (u: UpdateStatus) => (app.update = u),
		'connector-return': (d: { id: string }) => (app.connectorReturn = { id: d.id, n: app.connectorReturn.n + 1 }),
		attention: () => {
			if (app.isAppWindow) callAttention();
		}
	}, { app: app.isAppWindow });
}

let flashing: ReturnType<typeof setInterval> | null = null;

/** The app was launched again while this window was open but couldn't be raised: ask the
 *  desktop to bring it forward and flash the title until it's looked at. */
function callAttention() {
	window.focus();
	if (flashing || document.hasFocus()) return;
	const original = document.title;
	let on = false;
	const stop = () => {
		if (flashing) clearInterval(flashing);
		flashing = null;
		document.title = original;
		window.removeEventListener('focus', stop);
	};
	flashing = setInterval(() => {
		on = !on;
		document.title = on ? `● Already open: ${original}` : original;
	}, 800);
	window.addEventListener('focus', stop);
	setTimeout(stop, 30_000);
}
