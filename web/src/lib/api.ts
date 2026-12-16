// Thin client for the local service. Every write carries X-Assistant (the server requires it).
export class ApiError extends Error {
	status: number;
	constructor(status: number, message: string) {
		super(message);
		this.status = status;
	}
}

/** Called when a phone's sign-in is missing or has ended (the server answers 401 with signIn). */
let onSignInNeeded: () => void = () => {};
export function whenSignInNeeded(fn: () => void) {
	onSignInNeeded = fn;
}

async function request<T>(method: string, path: string, body?: unknown): Promise<T> {
	const res = await fetch(path, {
		method,
		headers: { 'Content-Type': 'application/json', 'X-Assistant': '1' },
		body: body === undefined ? undefined : JSON.stringify(body)
	});
	const data = await res.json().catch(() => ({}));
	if (res.status === 401 && data?.signIn) onSignInNeeded();
	if (!res.ok) throw new ApiError(res.status, data?.error ?? `Request failed (${res.status})`);
	return data as T;
}

export const api = {
	get: <T = any>(p: string) => request<T>('GET', p),
	post: <T = any>(p: string, b: unknown = {}) => request<T>('POST', p, b),
	patch: <T = any>(p: string, b: unknown = {}) => request<T>('PATCH', p, b),
	del: <T = any>(p: string) => request<T>('DELETE', p)
};

/** Subscribe to server events. Reconnects automatically. The desktop app window says so (`app`),
 *  which lets the launcher know a window is already open. */
export function subscribe(handlers: Record<string, (data: any) => void>, opts: { app?: boolean } = {}): () => void {
	const es = new EventSource(opts.app ? '/api/events?app=1' : '/api/events');
	for (const [type, fn] of Object.entries(handlers)) {
		es.addEventListener(type, (e) => fn(JSON.parse((e as MessageEvent).data)));
	}
	return () => es.close();
}
