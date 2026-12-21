import assert from 'node:assert/strict';
import { test } from 'node:test';
import { SusaninService } from './service';

test('start returns only the onboarding stage', async () => {
	const originalFetch = globalThis.fetch;
	let requestedUrl = '';
	let requestedBody: unknown;

	globalThis.fetch = (async (input, init) => {
		requestedUrl = String(input);
		requestedBody = JSON.parse(String(init?.body));
		return new Response(JSON.stringify({ stage: 'ready', extra: 'ignored' }), {
			status: 200,
			headers: { 'content-type': 'application/json' }
		});
	}) as typeof fetch;

	try {
		const service = new SusaninService('http://api.test/', 'secret');
		const result = await service.start({ telegramId: 42, firstName: 'Mei' });

		assert.deepEqual(result, { stage: 'ready' });
		assert.equal(requestedUrl, 'http://api.test/api/bot/start');
		assert.deepEqual(requestedBody, { telegramId: 42, firstName: 'Mei' });
		assert.equal('chooseGroup' in service, false);
	} finally {
		globalThis.fetch = originalFetch;
	}
});

test('start rejects the retired choosing-group stage', async () => {
	const originalFetch = globalThis.fetch;

	globalThis.fetch = (async () =>
		new Response(JSON.stringify({ stage: 'choosing-group' }), {
			status: 200,
			headers: { 'content-type': 'application/json' }
		})) as typeof fetch;

	try {
		const service = new SusaninService('http://api.test/', 'secret');
		await assert.rejects(
			service.start({ telegramId: 42, firstName: 'Mei' }),
			/Unknown onboarding stage/
		);
	} finally {
		globalThis.fetch = originalFetch;
	}
});
