import { defineConfig } from 'vitest/config';

/**
 * The API suite tests CLIs at the process boundary, spawning real subprocesses
 * (tsx + pdfjs startup) whose own child timeout is 20s. Vitest's 5s default is too
 * tight for the multi-run tests under parallel load, so the test and hook timeouts
 * match the subprocess budget.
 */
export default defineConfig({
	test: {
		testTimeout: 20_000,
		hookTimeout: 20_000
	}
});
