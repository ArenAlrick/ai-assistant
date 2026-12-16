/// <reference lib="webworker" />
// Shows reminders sent to the phone (Web Push) and opens the app when one is tapped. It doesn't
// cache pages, so the app is always the version the computer is running.
declare const self: ServiceWorkerGlobalScope;

type Payload = { title: string; body: string; url?: string; tag?: string; badge?: number };

self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));

self.addEventListener('push', (e) => {
	let p: Payload;
	try {
		p = e.data?.json() as Payload;
	} catch {
		p = { title: 'Assistant', body: e.data?.text() ?? '' };
	}
	const nav = self.navigator as WorkerNavigator & { setAppBadge?: (n?: number) => Promise<void> };
	e.waitUntil(Promise.all([
		self.registration.showNotification(p.title, { body: p.body, tag: p.tag, icon: '/icon-192.png', badge: '/badge-96.png', data: { url: p.url ?? '/today' } }),
		typeof p.badge === 'number' && nav.setAppBadge ? nav.setAppBadge(p.badge).catch(() => {}) : Promise.resolve()
	]));
});

self.addEventListener('notificationclick', (e) => {
	e.notification.close();
	const url = new URL((e.notification.data?.url as string) ?? '/today', self.location.origin).href;
	e.waitUntil((async () => {
		const open = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
		for (const c of open) {
			if ('focus' in c) {
				await (c as WindowClient).navigate(url).catch(() => {});
				return (c as WindowClient).focus();
			}
		}
		return self.clients.openWindow(url);
	})());
});
