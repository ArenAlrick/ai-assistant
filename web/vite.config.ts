import adapter from '@sveltejs/adapter-static';
import { sveltekit } from '@sveltejs/kit/vite';
import { defineConfig } from 'vite';

// The UI is a static single-page app served by the assistant service (server/src/http.ts).
export default defineConfig({
	plugins: [
		sveltekit({
			compilerOptions: {
				runes: ({ filename }) => (filename.split(/[/\\]/).includes('node_modules') ? undefined : true)
			},
			adapter: adapter({ fallback: 'index.html' })
		})
	],
	server: {
		// `npm run dev -w web` talks to the running service.
		proxy: { '/api': 'http://127.0.0.1:8765' }
	}
});
