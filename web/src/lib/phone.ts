// iPhone notifications (Web Push). They only work in the Home Screen app (iOS 16.4+), and iOS only
// shows the permission prompt in answer to a tap, so these run from buttons.
import { api } from './api.ts';
import { isStandalone } from './state.svelte.ts';

export type PushState = 'unsupported' | 'needs-home-screen' | 'off' | 'on' | 'blocked';

export async function pushState(): Promise<PushState> {
	if (!('serviceWorker' in navigator)) return 'unsupported';
	if (!('PushManager' in window) || !('Notification' in window)) return isStandalone() ? 'unsupported' : 'needs-home-screen';
	if (Notification.permission === 'denied') return 'blocked';
	const reg = await navigator.serviceWorker.getRegistration();
	const sub = await reg?.pushManager.getSubscription();
	return sub && Notification.permission === 'granted' ? 'on' : 'off';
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
	if (st === 'needs-home-screen') return 'Add the app to your Home Screen first, then open it from there.';
	if (st === 'unsupported') return 'This phone can’t get web notifications. iOS 16.4 or newer is needed.';
	if ((await Notification.requestPermission()) !== 'granted') return 'Notifications are off for this app. Turn them on in the iPhone’s Settings > Notifications, then try again.';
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
