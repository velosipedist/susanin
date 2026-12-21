import { describe, expect, it } from 'vitest';
import type {
	AdminSectionDraft,
	AdminSectionOrderResponse,
	Run,
	SectionRun
} from '@susanin/shared';
import { fieldStates, topics } from '../src/db/schema';
import {
	cookieForLearner,
	createTestApi,
	onboardLearner,
	signIn,
	type TestApi
} from './helpers';

const ADMIN_TELEGRAM_ID = 8401;
const LEARNER_TELEGRAM_ID = 8402;

function createAdminApi(): TestApi {
	return createTestApi({ adminIds: [ADMIN_TELEGRAM_ID] });
}

async function adminCookie(api: TestApi): Promise<string> {
	await onboardLearner(api, {
		telegramId: ADMIN_TELEGRAM_ID,
		firstName: 'Niko'
	});
	const { cookie } = await signIn(api, { telegramId: ADMIN_TELEGRAM_ID, firstName: 'Niko' });
	return cookie;
}

async function draftFor(api: TestApi, cookie: string, section = 1): Promise<AdminSectionDraft> {
	const response = await api.app.request(`/api/admin/tours/HARTCO-2026/sections/${section}`, {
		headers: { cookie }
	});
	expect(response.status).toBe(200);
	return (await response.json()) as AdminSectionDraft;
}

async function reorder(
	api: TestApi,
	cookie: string,
	topicIds: number[],
	section = 1
): Promise<Response> {
	return api.app.request(`/api/admin/tours/HARTCO-2026/sections/${section}/order`, {
		method: 'PUT',
		headers: { cookie, 'content-type': 'application/json' },
		body: JSON.stringify({ topicIds })
	});
}

type ApiRoute = {
	method: string;
	path: string;
	body?: unknown;
};

async function callRoute(api: TestApi, route: ApiRoute, cookie?: string): Promise<Response> {
	const headers: Record<string, string> = {};
	if (cookie !== undefined) headers.cookie = cookie;
	if (route.body !== undefined) headers['content-type'] = 'application/json';

	return api.app.request(route.path, {
		method: route.method,
		headers,
		...(route.body === undefined ? {} : { body: JSON.stringify(route.body) })
	});
}

async function sectionCards(api: TestApi, cookie: string, section = 1): Promise<SectionRun> {
	const response = await api.app.request(`/api/sections/${section}/cards`, {
		headers: { cookie }
	});
	expect(response.status).toBe(200);
	return (await response.json()) as SectionRun;
}

/** Grades every gradeable field of one section-1 topic as a complete card. */
async function gradeAll(api: TestApi, learnerCookie: string, topicId: number): Promise<void> {
	const run = await sectionCards(api, learnerCookie);
	const card = run.cards.find((candidate) => candidate.id === topicId);
	expect(card).toBeDefined();

	const verdicts = Object.fromEntries(card!.fields.map((field) => [field.key, 'learned']));
	const response = await api.app.request(`/api/topics/${topicId}/progress`, {
		method: 'POST',
		headers: { cookie: learnerCookie, 'content-type': 'application/json' },
		body: JSON.stringify({ verdicts })
	});
	expect(response.status).toBe(200);
}

describe('removed topic create and delete routes', () => {
	it('does not create a topic through POST /api/admin/tours/HARTCO-2026/sections/:number/topics', async () => {
		const api = createAdminApi();
		const cookie = await adminCookie(api);
		const before = await draftFor(api, cookie);
		const topicCount = api.db.select().from(topics).all().length;

		const adminResponse = await api.app.request('/api/admin/tours/HARTCO-2026/sections/1/topics', {
			method: 'POST',
			headers: { cookie }
		});
		const learner = await cookieForLearner(api, LEARNER_TELEGRAM_ID);
		const learnerResponse = await api.app.request('/api/admin/tours/HARTCO-2026/sections/1/topics', {
			method: 'POST',
			headers: { cookie: learner }
		});

		expect(adminResponse.status).toBe(404);
		expect(learnerResponse.status).toBe(404);
		expect(await draftFor(api, cookie)).toEqual(before);
		expect(api.db.select().from(topics).all()).toHaveLength(topicCount);
		api.close();
	});

	it('does not delete a topic through DELETE /api/admin/tours/HARTCO-2026/topics/:topicId', async () => {
		const api = createAdminApi();
		const cookie = await adminCookie(api);
		const learner = await cookieForLearner(api, LEARNER_TELEGRAM_ID);
		const draft = await draftFor(api, cookie);
		const victim = draft.topics[0];
		await gradeAll(api, learner, victim.id);

		const adminResponse = await api.app.request(`/api/admin/tours/HARTCO-2026/topics/${victim.id}`, {
			method: 'DELETE',
			headers: { cookie }
		});
		const resetResponse = await api.app.request(`/api/admin/tours/HARTCO-2026/topics/${victim.id}`, {
			method: 'DELETE',
			headers: { cookie, 'content-type': 'application/json' },
			body: JSON.stringify({ resetProgress: true })
		});
		const learnerResponse = await api.app.request(`/api/admin/tours/HARTCO-2026/topics/${victim.id}`, {
			method: 'DELETE',
			headers: { cookie: learner }
		});

		expect(adminResponse.status).toBe(404);
		expect(resetResponse.status).toBe(404);
		expect(learnerResponse.status).toBe(404);
		expect((await draftFor(api, cookie)).topics.map((topic) => topic.id)).toEqual(
			draft.topics.map((topic) => topic.id)
		);
		expect(api.db.select().from(fieldStates).all()).toHaveLength(4);
		api.close();
	});
});

describe('loading a topic for its detail route', () => {
	it('returns the section draft that owns the topic', async () => {
		const api = createAdminApi();
		const cookie = await adminCookie(api);
		const draft = await draftFor(api, cookie, 2);
		const topic = draft.topics[0];

		const response = await api.app.request(`/api/admin/tours/HARTCO-2026/topics/${topic.id}`, {
			headers: { cookie }
		});

		expect(response.status).toBe(200);
		expect(await response.json()).toEqual(draft);
		api.close();
	});

	it('returns 404 for a missing or malformed topic id', async () => {
		const api = createAdminApi();
		const cookie = await adminCookie(api);

		const missing = await api.app.request('/api/admin/tours/HARTCO-2026/topics/9999', {
			headers: { cookie }
		});
		const malformed = await api.app.request('/api/admin/tours/HARTCO-2026/topics/not-a-number', {
			headers: { cookie }
		});

		expect(missing.status).toBe(404);
		expect(malformed.status).toBe(404);
		api.close();
	});
});

describe('reordering topics', () => {
	it('persists the dragged order and cards follow it immediately', async () => {
		const api = createAdminApi();
		const cookie = await adminCookie(api);
		const draft = await draftFor(api, cookie);
		const [first, second, third] = draft.topics;

		const response = await reorder(api, cookie, [third.id, first.id, second.id]);
		expect(response.status).toBe(200);
		const saved = (await response.json()) as AdminSectionOrderResponse;
		expect(saved.draft.topics.map((topic) => topic.id)).toEqual([
			third.id,
			first.id,
			second.id
		]);

		const reread = await draftFor(api, cookie);
		expect(reread.topics.map((topic) => topic.id)).toEqual([third.id, first.id, second.id]);

		const run = await sectionCards(api, cookie);
		expect(run.cards.map((card) => card.id)).toEqual([third.id, first.id, second.id]);

		const tourRun = await api.app.request('/api/runs/learn-new', { headers: { cookie } });
		const tourBody = (await tourRun.json()) as Run;
		expect(
			tourBody.cards
				.filter((card) => card.section.number === 1)
				.map((card) => card.id)
		).toEqual([third.id, first.id, second.id]);

		api.close();
	});

	it('never prompts about progress and keeps every verdict', async () => {
		const api = createAdminApi();
		const cookie = await adminCookie(api);
		const learner = await cookieForLearner(api, LEARNER_TELEGRAM_ID);
		const draft = await draftFor(api, cookie);
		const [first, second, third] = draft.topics;
		await gradeAll(api, learner, first.id);

		const response = await reorder(api, cookie, [second.id, third.id, first.id]);

		expect(response.status).toBe(200);
		expect(api.db.select().from(fieldStates).all()).toHaveLength(4);
		api.close();
	});

	it('rejects a list that does not name exactly the stored topics', async () => {
		const api = createAdminApi();
		const cookie = await adminCookie(api);
		const draft = await draftFor(api, cookie);
		const [first, second, third] = draft.topics;
		const otherSection = await draftFor(api, cookie, 2);

		const missing = await reorder(api, cookie, [first.id, second.id]);
		const duplicate = await reorder(api, cookie, [first.id, first.id, second.id]);
		const foreign = await reorder(api, cookie, [first.id, second.id, otherSection.topics[0].id]);

		expect(missing.status).toBe(400);
		expect(duplicate.status).toBe(400);
		expect(foreign.status).toBe(400);
		expect((await draftFor(api, cookie)).topics.map((topic) => topic.id)).toEqual([
			first.id,
			second.id,
			third.id
		]);
		api.close();
	});

	it('refuses a non-admin caller', async () => {
		const api = createAdminApi();
		const admin = await adminCookie(api);
		const learner = await cookieForLearner(api, LEARNER_TELEGRAM_ID);
		const before = await draftFor(api, admin);
		const response = await reorder(
			api,
			learner,
			[...before.topics].reverse().map((topic) => topic.id)
		);

		expect(response.status).toBe(403);
		expect((await draftFor(api, admin)).topics.map((topic) => topic.id)).toEqual(
			before.topics.map((topic) => topic.id)
		);
		api.close();
	});
});

describe('admin routes still require admin', () => {
	const routes: ApiRoute[] = [
		{ method: 'GET', path: '/api/admin/tours' },
		{ method: 'GET', path: '/api/admin/tours/HARTCO-2026' },
		{ method: 'GET', path: '/api/admin/tours/HARTCO-2026/sections/1' },
		{ method: 'GET', path: '/api/admin/tours/HARTCO-2026/topics/1' },
		{
			method: 'POST',
			path: '/api/admin/tours/HARTCO-2026/sections/1/review',
			body: { name: 'x', topics: [] }
		},
		{ method: 'PUT', path: '/api/admin/tours/HARTCO-2026/sections/1', body: { name: 'x', topics: [] } },
		{ method: 'PUT', path: '/api/admin/tours/HARTCO-2026/sections/1/order', body: { topicIds: [] } },
		{ method: 'GET', path: '/api/admin/people' },
		{
			method: 'PUT',
			path: `/api/admin/accounts/${LEARNER_TELEGRAM_ID}/admin`,
			body: { isAdmin: true }
		}
	];

	it('returns 401 without a session and 403 for a non-admin on every remaining admin route', async () => {
		const api = createAdminApi();
		const learner = await cookieForLearner(api, LEARNER_TELEGRAM_ID);

		for (const route of routes) {
			const response = await callRoute(api, route, learner);
			expect(response.status, `${route.method} ${route.path} as learner`).toBe(403);

			const unauthenticated = await callRoute(api, route);
			expect(unauthenticated.status, `${route.method} ${route.path} unauthenticated`).toBe(
				401
			);
		}

		api.close();
	});
});
