import { eq } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import type { AdminPeopleResponse } from '@susanin/shared';
import { accounts, topics } from '../src/db/schema';
import { writeTopicFieldStates } from '../src/store/field-states';
import { createTestApi, onboardLearner, signIn, type TestApi } from './helpers';

const ADMIN_TELEGRAM_ID = 9001;
const LEARNER_TELEGRAM_ID = 9002;

function put(
	api: TestApi,
	cookie: string,
	path: string,
	body: unknown
): Response | Promise<Response> {
	return api.app.request(path, {
		method: 'PUT',
		headers: { cookie, 'content-type': 'application/json' },
		body: JSON.stringify(body)
	});
}

async function adminSession(api: TestApi): Promise<string> {
	await onboardLearner(api, {
		telegramId: ADMIN_TELEGRAM_ID,
		firstName: 'Niko',
		group: 'A'
	});
	const { cookie } = await signIn(api, {
		telegramId: ADMIN_TELEGRAM_ID,
		firstName: 'Niko'
	});
	return cookie;
}

async function readPeople(api: TestApi, cookie: string): Promise<AdminPeopleResponse> {
	const response = await api.app.request('/api/admin/people', { headers: { cookie } });
	expect(response.status).toBe(200);
	return (await response.json()) as AdminPeopleResponse;
}

function topicInSection(api: TestApi, sectionNumber: number) {
	const topic = api.db
		.select()
		.from(topics)
		.where(eq(topics.sectionNumber, sectionNumber))
		.orderBy(topics.position)
		.get();
	expect(topic).toBeDefined();
	return topic!;
}

describe('admin people list over HTTP', () => {
	it('lists every account without Group fields and counts touched sections', async () => {
		const api = createTestApi({ adminIds: [ADMIN_TELEGRAM_ID] });
		const cookie = await adminSession(api);
		await onboardLearner(api, { telegramId: 9004, firstName: 'Mei', group: 'B' });
		await onboardLearner(api, { telegramId: 9008, firstName: 'Una', group: 'C' });
		api.db
			.update(accounts)
			.set({ groupName: null })
			.where(eq(accounts.telegramId, 9008))
			.run();

		const learner = api.db
			.select({ id: accounts.id })
			.from(accounts)
			.where(eq(accounts.telegramId, 9004))
			.get();

		writeTopicFieldStates(api.db, {
			accountId: learner!.id,
			topicId: topicInSection(api, 2).id,
			gradedAt: api.config.now(),
			states: { what: 'learned' }
		});
		writeTopicFieldStates(api.db, {
			accountId: learner!.id,
			topicId: topicInSection(api, 3).id,
			gradedAt: api.config.now(),
			states: { what: 'learned', when: 'unlearned' }
		});

		let people = await readPeople(api, cookie);

		expect(people).toEqual({
			people: [
				{ telegramId: 9004, displayName: 'Mei', touchedSections: 2, isAdmin: false },
				{ telegramId: ADMIN_TELEGRAM_ID, displayName: 'Niko', touchedSections: 0, isAdmin: true },
				{ telegramId: 9008, displayName: 'Una', touchedSections: 0, isAdmin: false }
			]
		});
		for (const row of people.people) {
			expect(Object.keys(row).sort()).toEqual([
				'displayName',
				'isAdmin',
				'telegramId',
				'touchedSections'
			]);
		}

		// One more verdict inside an already touched section does not add a section.
		writeTopicFieldStates(api.db, {
			accountId: learner!.id,
			topicId: topicInSection(api, 2).id,
			gradedAt: api.config.now(),
			states: { what: 'learned', when: 'learned', where: 'learned', why: 'learned' }
		});

		people = await readPeople(api, cookie);
		expect(people.people.find((person) => person.telegramId === 9004)?.touchedSections).toBe(2);
		api.close();
	});

	it('retires the cohort and Group assignment and move routes', async () => {
		const api = createTestApi({ adminIds: [ADMIN_TELEGRAM_ID] });
		const cookie = await adminSession(api);
		await onboardLearner(api, { telegramId: 9005, firstName: 'Mei', group: 'B' });

		const responses = await Promise.all([
			api.app.request('/api/admin/cohort', { headers: { cookie } }),
			put(api, cookie, '/api/admin/sections/1/group', { group: 'C' }),
			put(api, cookie, '/api/admin/sections/1/group', { group: null }),
			put(api, cookie, '/api/admin/accounts/9005/group', { group: 'D' })
		]);

		expect(responses.map((response) => response.status)).toEqual([404, 404, 404, 404]);
		api.close();
	});
});

describe('admin rights over HTTP', () => {
	async function learnerSession(
		api: TestApi,
		input: { telegramId?: number; firstName?: string } = {}
	): Promise<string> {
		const telegramId = input.telegramId ?? LEARNER_TELEGRAM_ID;
		const firstName = input.firstName ?? 'Mei';

		await onboardLearner(api, { telegramId, firstName, group: 'B' });
		const { cookie } = await signIn(api, { telegramId, firstName });
		return cookie;
	}

	it('promotes and demotes an account, enforcing the change on the next request', async () => {
		const api = createTestApi({ adminIds: [ADMIN_TELEGRAM_ID] });
		const cookie = await adminSession(api);
		const learner = await learnerSession(api, { telegramId: 9006 });

		const refused = await api.app.request('/api/admin/people', { headers: { cookie: learner } });
		expect(refused.status).toBe(403);

		const promoted = await put(api, cookie, '/api/admin/accounts/9006/admin', { isAdmin: true });
		expect(promoted.status).toBe(200);
		expect(
			((await promoted.json()) as AdminPeopleResponse).people.find(
				(person) => person.telegramId === 9006
			)?.isAdmin
		).toBe(true);

		// The session cookie was issued before the promotion; the next request sees it.
		const allowed = await api.app.request('/api/admin/people', { headers: { cookie: learner } });
		expect(allowed.status).toBe(200);

		// A fresh Mini App sign-in must not undo the in-app promotion.
		const fresh = await signIn(api, { telegramId: 9006, firstName: 'Mei' });
		const stillAllowed = await api.app.request('/api/admin/people', {
			headers: { cookie: fresh.cookie }
		});
		expect(stillAllowed.status).toBe(200);

		const demoted = await put(api, cookie, '/api/admin/accounts/9006/admin', { isAdmin: false });
		expect(demoted.status).toBe(200);
		const refusedAgain = await api.app.request('/api/admin/people', {
			headers: { cookie: learner }
		});
		expect(refusedAgain.status).toBe(403);
		api.close();
	});

	it('keeps ADMIN_IDS as an admin grant even after an in-app revoke', async () => {
		const api = createTestApi({ adminIds: [ADMIN_TELEGRAM_ID] });
		const cookie = await adminSession(api);

		const revoked = await put(api, cookie, `/api/admin/accounts/${ADMIN_TELEGRAM_ID}/admin`, {
			isAdmin: false
		});
		expect(revoked.status).toBe(200);

		const people = await api.app.request('/api/admin/people', { headers: { cookie } });
		expect(people.status).toBe(200);
		expect(
			((await people.json()) as AdminPeopleResponse).people.find(
				(person) => person.telegramId === ADMIN_TELEGRAM_ID
			)?.isAdmin
		).toBe(true);

		const session = await api.app.request('/api/admin/session', { headers: { cookie } });
		expect(((await session.json()) as { account: { isAdmin: boolean } }).account.isAdmin).toBe(
			true
		);
		api.close();
	});

	it('refuses a non-admin every remaining people route', async () => {
		const api = createTestApi({ adminIds: [ADMIN_TELEGRAM_ID] });
		await adminSession(api);
		const learner = await learnerSession(api, { telegramId: 9007 });

		const attempts = await Promise.all([
			api.app.request('/api/admin/people', { headers: { cookie: learner } }),
			put(api, learner, '/api/admin/accounts/9007/admin', { isAdmin: true })
		]);

		expect(attempts.map((response) => response.status)).toEqual([403, 403]);
		api.close();
	});
});
