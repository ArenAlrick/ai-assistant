// Phone notifications (Web Push) and installing the app. On an iPhone they only work in the Home
// Screen app (iOS 16.4+); on Android they work once the app is installed from Chrome. Phones only show
// the permission prompt in answer to a tap, so these run from buttons.
import { api } from './api.ts';
import { isAndroid, isStandalone } from './state.svelte.ts';

/** `needs-home-screen`: install the app first (Add to Home Screen on iPhone, Install app on Android). */
export type PushState = 'unsupported' | 'needs-home-screen' | 'off' | 'on' | 'blocked';

export async function pushState(): Promise<PushState> {
	if (!('serviceWorker' in navigator)) return 'unsupported';
	if (!('PushManager' in window) || !('Notification' in window)) return isStandalone() ? 'unsupported' : 'needs-home-screen';
	// Chrome on Android could do notifications in a tab, but installing first keeps one setup path.
	if (isAndroid() && !isStandalone()) return 'needs-home-screen';
	if (Notification.permission === 'denied') return 'blocked';
	const reg = await navigator.serviceWorker.getRegistration();
	const sub = await reg?.pushManager.getSubscription();
	return sub && Notification.permission === 'granted' ? 'on' : 'off';
}

/** What to do when notifications can't be turned on yet, worded for this phone. */
export function pushHelp(st: PushState): string {
	if (isAndroid()) {
		if (st === 'needs-home-screen') return 'Install the app first: tap Install on the banner, or Chrome’s ⋮ menu, then Install app. Then open it from its icon.';
		if (st === 'blocked') return 'Notifications are blocked for this app. Long-press its icon, tap App info, then Notifications, and turn them on.';
		if (st === 'unsupported') return 'This browser can’t get web notifications. Open the app in Chrome instead.';
	} else {
		if (st === 'needs-home-screen') return 'Add the app to your Home Screen first: in Safari, tap Share, then Add to Home Screen, and open it from there.';
		if (st === 'blocked') return 'Notifications are blocked for this app. Turn them on in the iPhone’s Settings > Notifications first.';
		if (st === 'unsupported') return 'This phone can’t get web notifications. iOS 16.4 or newer is needed.';
	}
	return '';
}

// Chrome (Android) offers its own install box. It fires `beforeinstallprompt` once the page qualifies,
// often before the banner is on screen, so it's caught here as soon as the app loads.
type InstallEvent = Event & { prompt: () => Promise<void>; userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }> };
let installEvent: InstallEvent | null = null;
const installWatchers = new Set<(available: boolean) => void>();
if (typeof window !== 'undefined') {
	window.addEventListener('beforeinstallprompt', (e) => {
		e.preventDefault(); // we show our own banner with an Install button instead of Chrome's mini bar
		installEvent = e as InstallEvent;
		installWatchers.forEach((f) => f(true));
	});
	window.addEventListener('appinstalled', () => {
		installEvent = null;
		installWatchers.forEach((f) => f(false));
	});
}

/** Calls `fn` now and whenever Chrome's one-tap install becomes available or goes away. */
export function watchInstall(fn: (available: boolean) => void): () => void {
	installWatchers.add(fn);
	fn(!!installEvent);
	return () => installWatchers.delete(fn);
}

/** Opens Chrome's install box. True if the app was installed. */
export async function installApp(): Promise<boolean> {
	const e = installEvent;
	if (!e) return false;
	await e.prompt();
	const { outcome } = await e.userChoice;
	installEvent = null;
	installWatchers.forEach((f) => f(false));
	return outcome === 'accepted';
}

function keyBytes(base64url: string): Uint8Array<ArrayBuffer> {
	const b64 = (base64url + '='.repeat((4 - (base64url.length % 4)) % 4)).replace(/-/g, '+').replace(/_/g, '/');
	const raw = atob(b64);
	const out = new Uint8Array(new ArrayBuffer(raw.length));
	for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
	return out;
}

/** Asks permission, subscribes, and tells the assistant. Returns a message to show when it can't. */
export async function enableNotifications(): Promise<string | null> {
	const st = await pushState();
	if (st !== 'off' && st !== 'on') return pushHelp(st);
	if ((await Notification.requestPermission()) !== 'granted') return pushHelp('blocked');
	// The app registers its service worker on load; register it here too in case that hasn't happened.
	if (!(await navigator.serviceWorker.getRegistration())) await navigator.serviceWorker.register('/service-worker.js');
	const reg = await navigator.serviceWorker.ready;
	const { publicKey } = await api.get<{ publicKey: string }>('/api/push/key');
	let sub = await reg.pushManager.getSubscription();
	if (!sub) sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: keyBytes(publicKey) });
	await api.post('/api/push/subscribe', { subscription: sub.toJSON() });
	return null;
}

export async function disableNotifications(): Promise<void> {
	const reg = await navigator.serviceWorker.getRegistration();
	await (await reg?.pushManager.getSubscription())?.unsubscribe();
	await api.post('/api/push/unsubscribe');
}

export async function sendTestNotification(): Promise<string> {
	const r = await api.post<{ sent: number; failed: number }>('/api/push/test');
	return r.sent ? 'Test sent. It should arrive in a few seconds.' : 'The test didn’t go through. Try turning notifications off and on again.';
}

export async function signOutThisPhone(): Promise<void> {
	await disableNotifications().catch(() => {});
	await api.post('/api/remote/logout');
	location.reload();
}

