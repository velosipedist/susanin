import assert from 'node:assert/strict';
import { afterEach, beforeEach, test } from 'node:test';
import {
	loadQuizList,
	loadSectionList,
	loadSectionRun,
	loadTourHome,
	loadTourHomeForSession,
	loadTourList,
	loadTourRun,
	saveBlindDontKnow,
	saveBlindReply,
	saveMilestoneProgress
} from '../src/lib/api.ts';

type Call = { path: string; init: RequestInit };

const realFetch = globalThis.fetch;
let calls: Call[] = [];

function installFetch(handler: (call: Call) => Response | Promise<Response>): void {
	calls = [];
	globalThis.fetch = (async (input: RequestInfo | URL, init: RequestInit = {}) => {
		const call = { path: String(input), init };
		calls.push(call);
		return handler(call);
	}) as typeof fetch;
}

function json(body: unknown, status = 200): Response {
	return new Response(JSON.stringify(body), {
		status,
		headers: { 'content-type': 'application/json' }
	});
}

beforeEach(() => {
	(globalThis as { window?: unknown }).window = {
		Telegram: {
			WebApp: {
				initData: 'init-data',
				ready() {},
				expand() {}
			}
		}
	};
});

afterEach(() => {
	globalThis.fetch = realFetch;
	delete (globalThis as { window?: unknown }).window;
});

test('a learner load reuses the session cookie instead of re-exchanging initData', async () => {
	installFetch((call) =>
		call.path === '/api/quizzes' ? json({ quizzes: [] }) : json({ error: 'unexpected' }, 500)
	);

	const result = await loadQuizList();

	assert.deepEqual(result, { status: 'ready', list: { quizzes: [] } });
	assert.deepEqual(
		calls.map((call) => call.path),
		['/api/quizzes']
	);
});

test('a missing session opens one from Telegram initData and retries the request', async () => {
	let quizzes = 0;
	installFetch((call) => {
		if (call.path === '/api/auth/telegram') return json({ ok: true });
		if (call.path === '/api/quizzes') {
			quizzes += 1;
			return quizzes === 1 ? json({ error: 'unauthorized' }, 401) : json({ quizzes: [] });
		}
		return json({ error: 'unexpected' }, 500);
	});

	const first = await loadQuizList();
	assert.deepEqual(first, { status: 'ready', list: { quizzes: [] } });

	// A later screen reuses the cookie: no second Telegram exchange.
	const second = await loadQuizList();
	assert.deepEqual(second, { status: 'ready', list: { quizzes: [] } });

	assert.deepEqual(
		calls.map((call) => call.path),
		['/api/quizzes', '/api/auth/telegram', '/api/quizzes', '/api/quizzes']
	);
	const auth = calls.find((call) => call.path === '/api/auth/telegram');
	assert.equal(auth?.init.method, 'POST');
	assert.deepEqual(JSON.parse(String(auth?.init.body)), { initData: 'init-data' });
});

test('stale initData with no usable cookie still reports signed out', async () => {
	installFetch((call) => {
		if (call.path === '/api/quizzes') return json({ error: 'unauthorized' }, 401);
		if (call.path === '/api/auth/telegram') return json({ error: 'invalid-init-data' }, 401);
		return json({ error: 'unexpected' }, 500);
	});

	assert.deepEqual(await loadQuizList(), { status: 'signed-out' });
});

test('an account that has not redeemed the invite code is sent back to onboarding', async () => {
	installFetch((call) => {
		if (call.path === '/api/quizzes') return json({ error: 'unauthorized' }, 401);
		if (call.path === '/api/auth/telegram') return json({ error: 'onboarding-required' }, 403);
		return json({ error: 'unexpected' }, 500);
	});

	assert.deepEqual(await loadQuizList(), { status: 'onboarding-required' });
});

test('a rejected write retries with the same method and body', async () => {
	const path = '/api/quizzes/demo/blind-run/questions/1';
	const run = {
		code: 'demo',
		name: 'Demo',
		status: 'incomplete',
		answered: 1,
		total: 1,
		questions: [],
		replies: {}
	};
	let writes = 0;
	installFetch((call) => {
		if (call.path === '/api/auth/telegram') return json({ ok: true });
		if (call.path === path) {
			writes += 1;
			return writes === 1 ? json({ error: 'unauthorized' }, 401) : json(run);
		}
		return json({ error: 'unexpected' }, 500);
	});

	const choices = [{ slot: null, optionId: 1 }];
	assert.deepEqual(await saveBlindReply('demo', 1, choices), { status: 'ready', run });

	const attempts = calls.filter((call) => call.path === path);
	assert.equal(attempts.length, 2);
	for (const attempt of attempts) {
		assert.equal(attempt.init.method, 'PUT');
		assert.deepEqual(JSON.parse(String(attempt.init.body)), { choices });
	}
});

test('learner Tour calls use the Tour-keyed paths', async () => {
	const tour = { alias: 'HARTCO-2026', name: 'HARTCO-2026' };
	const home = {
		account: { firstName: 'Mei' },
		tour,
		sections: [],
		totalSections: 0
	};
	const sectionRun = {
		section: { number: 2, name: 'Sample Old Town' },
		topicCount: 1,
		cards: []
	};
	const tourRun = { kind: 'repeat-gaps', cards: [] };

	installFetch((call) => {
		switch (call.path) {
			case '/api/tours':
				return json({ tours: [tour] });
			case '/api/tours/HARTCO-2026':
			case '/api/tours/HARTCO-2026/sections':
				return json(home);
			case '/api/tours/HARTCO-2026/sections/2/cards':
				return json(sectionRun);
			case '/api/tours/HARTCO-2026/runs/repeat-gaps':
				return json(tourRun);
			case '/api/tours/HARTCO-2026/milestones/42/progress':
				return json({ ok: true });
			default:
				return json({ error: 'unexpected' }, 500);
		}
	});

	assert.deepEqual(await loadTourList(), { status: 'ready', list: { tours: [tour] } });
	assert.deepEqual(await loadTourHome('HARTCO-2026'), { status: 'ready', home });
	assert.deepEqual(await loadTourHomeForSession('HARTCO-2026'), { status: 'ready', home });
	assert.deepEqual(await loadSectionList('HARTCO-2026'), {
		status: 'ready',
		list: home
	});
	assert.deepEqual(await loadSectionRun('HARTCO-2026', 2), {
		status: 'empty'
	});
	assert.deepEqual(await loadTourRun('HARTCO-2026', 'repeat-gaps'), {
		status: 'empty'
	});
	assert.equal(await saveMilestoneProgress('HARTCO-2026', 42, { what: 'learned' }), 'ok');

	assert.deepEqual(
		calls.map((call) => call.path),
		[
			'/api/tours',
			'/api/tours/HARTCO-2026',
			'/api/tours/HARTCO-2026',
			'/api/tours/HARTCO-2026/sections',
			'/api/tours/HARTCO-2026/sections/2/cards',
			'/api/tours/HARTCO-2026/runs/repeat-gaps',
			'/api/tours/HARTCO-2026/milestones/42/progress'
		]
	);
	const write = calls.at(-1);
	assert.equal(write?.init.method, 'POST');
	assert.deepEqual(JSON.parse(String(write?.init.body)), { verdicts: { what: 'learned' } });
});

test('Tour home and sections report hidden or unknown aliases as not found', async () => {
	installFetch((call) => {
		if (
			call.path === '/api/tours/HIDDEN-1' ||
			call.path === '/api/tours/HIDDEN-1/sections'
		) {
			return json({ error: 'tour-not-found' }, 404);
		}
		return json({ error: 'unexpected' }, 500);
	});

	assert.deepEqual(await loadTourHome('HIDDEN-1'), { status: 'not-found' });
	assert.deepEqual(await loadSectionList('HIDDEN-1'), { status: 'not-found' });
});

test('a ready Tour run is returned with its cards', async () => {
	const tourRun = {
		kind: 'learn-new',
		cards: [
			{
				id: 1,
				position: 1,
				name: 'Sample Ferry Pier',
				milestones: [
					{
						id: 10,
						position: 1,
						name: 'Early Pier',
						fields: [{ key: 'what', text: 'A fact' }]
					}
				],
				section: { number: 1, name: 'Example Waterfront' },
				topicCount: 1
			}
		]
	};
	installFetch((call) =>
		call.path === '/api/tours/HARTCO-2026/runs/learn-new'
			? json(tourRun)
			: json({ error: 'unexpected' }, 500)
	);

	assert.deepEqual(await loadTourRun('HARTCO-2026', 'learn-new'), {
		status: 'ready',
		run: tourRun
	});
});

test("a Don't know write sends only the marker", async () => {
	const path = '/api/quizzes/demo/blind-run/questions/2';
	const run = {
		code: 'demo',
		name: 'Demo',
		status: 'incomplete',
		answered: 1,
		total: 1,
		questions: [],
		replies: {},
		dontKnow: [2]
	};
	installFetch((call) => (call.path === path ? json(run) : json({ error: 'unexpected' }, 500)));

	assert.deepEqual(await saveBlindDontKnow('demo', 2), { status: 'ready', run });

	assert.equal(calls.length, 1);
	assert.equal(calls[0].init.method, 'PUT');
	assert.deepEqual(JSON.parse(String(calls[0].init.body)), { dontKnow: true });
});
