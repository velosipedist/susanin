import assert from 'node:assert/strict';
import { test } from 'node:test';
import { defaultLearnPort, learnDevServerOptions } from '../dev-port.ts';

test('the learner dev server defaults to 5173', () => {
	assert.equal(defaultLearnPort, 5173);
	assert.deepEqual(learnDevServerOptions(undefined), { port: 5173, strictPort: true });
});

test('LEARN_PORT moves the learner dev server', () => {
	assert.deepEqual(learnDevServerOptions('6001'), { port: 6001, strictPort: true });
});

test('an invalid LEARN_PORT fails with a clear message', () => {
	for (const value of ['', 'not-a-port', '0', '65536', '6001.5', '-1']) {
		assert.throws(
			() => learnDevServerOptions(value),
			/LEARN_PORT must be a whole number between 1 and 65535/,
			`expected ${JSON.stringify(value)} to be rejected`
		);
	}
});

test('the dev server refuses to fall back to another port', () => {
	// Without strictPort, Vite quietly tries the next free port instead of failing.
	assert.equal(learnDevServerOptions(undefined).strictPort, true);
});
