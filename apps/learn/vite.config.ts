import { fileURLToPath } from 'node:url';
import adapter from '@sveltejs/adapter-static';
import { sveltekit } from '@sveltejs/kit/vite';
import { defineConfig, loadEnv } from 'vite';
import { learnDevServerOptions } from './dev-port.ts';

export default defineConfig(({ mode }) => {
	// The repository-root .env holds LEARN_PORT, shared with the dev runner and tunnel.
	const env = loadEnv(mode, fileURLToPath(new URL('../..', import.meta.url)), '');

	return {
		// The dev server is reached through an HTTPS tunnel for phone testing.
		server: {
			host: '0.0.0.0',
			allowedHosts: true,
			...learnDevServerOptions(env.LEARN_PORT),
			proxy: { '/api': 'http://localhost:3000' }
		},
		preview: { host: '0.0.0.0', allowedHosts: true },
		plugins: [
			sveltekit({
				compilerOptions: {
					// Force runes mode for the project, except for libraries.
					runes: ({ filename }) =>
						filename.split(/[/\\]/).includes('node_modules') ? undefined : true
				},

				// The learner app is a static SPA behind the shared `/learn` path (ADR 0001, 0004).
				paths: { base: '/learn' },
				adapter: adapter({ fallback: '200.html' })
			})
		]
	};
});
