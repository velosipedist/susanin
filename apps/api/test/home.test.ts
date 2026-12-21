import { and, eq } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import type { HomeResponse } from '@susanin/shared';
import { accounts, topics, topicFields } from '../src/db/schema';
import { writeTopicFieldStates } from '../src/store/field-states';
import {
	clearAllFields,
	clearSectionFields,
	createTestApi,
	getHome,
	onboardLearner,
	signIn,
	type TestApi
} from './helpers';

async function homeFor(api: TestApi, telegramId: number): Promise<HomeResponse> {
	await onboardLearner(api, { telegramId, firstName: 'Mei' });
	const { cookie } = await signIn(api, { telegramId, firstName: 'Mei' });
	const response = await getHome(api, cookie);
	expect(response.status).toBe(200);
	return (await response.json()) as HomeResponse;
}

describe('home over HTTP', () => {
	it('reads the account and every filled section from the database', async () => {
		const api = createTestApi();

		const home = await homeFor(api, 7001);

		expect(home.account).toEqual({ firstName: 'Mei' });
		expect(home.totalSections).toBe(5);
		expect(home.sections.map((section) => section.number)).toEqual([1, 2, 3, 4, 5]);
		expect(home.sections.every((section) => section.name.length > 0)).toBe(true);
		api.close();
	});

	it('omits an empty section but counts every filled section', async () => {
		const api = createTestApi();
		clearSectionFields(api, 2);

		const home = await homeFor(api, 7005);

		expect(home.sections.map((section) => section.number)).toEqual([1, 3, 4, 5]);
		expect(home.totalSections).toBe(4);
		api.close();
	});

	it('reports a zero filled count when no section has authored content', async () => {
		const api = createTestApi();
		clearAllFields(api);

		const home = await homeFor(api, 7006);

		expect(home.sections).toEqual([]);
		expect(home.totalSections).toBe(0);
		api.close();
	});

	it('serves every filled section to an account with no Group membership', async () => {
		const api = createTestApi();
		await onboardLearner(api, { telegramId: 7002, firstName: 'Mei' });
		const { cookie } = await signIn(api, { telegramId: 7002, firstName: 'Mei' });

		const account = api.db
			.select({ groupName: accounts.groupName })
			.from(accounts)
			.where(eq(accounts.telegramId, 7002))
			.get();
		expect(account?.groupName).toBeNull();

		const response = await getHome(api, cookie);
		const home = (await response.json()) as HomeResponse;

		expect(response.status).toBe(200);
		expect(home.account).toEqual({ firstName: 'Mei' });
		expect('group' in home.account).toBe(false);
		expect(home.sections.map((section) => section.number)).toEqual([1, 2, 3, 4, 5]);
		api.close();
	});

	it('counts learned, unlearned and untouched authored fields per section', async () => {
		const api = createTestApi();
		await onboardLearner(api, { telegramId: 7003, firstName: 'Mei' });
		const { cookie } = await signIn(api, { telegramId: 7003, firstName: 'Mei' });

		const first = api.db
			.select()
			.from(topics)
			.where(eq(topics.sectionNumber, 2))
			.orderBy(topics.position)
			.get();
		expect(first).toBeDefined();

		const account = api.db.select({ id: accounts.id }).from(accounts).get();

		writeTopicFieldStates(api.db, {
			accountId: account?.id as number,
			topicId: first!.id,
			gradedAt: api.config.now(),
			states: { what: 'learned', when: 'learned', where: 'learned', why: 'unlearned' }
		});

		const response = await getHome(api, cookie);
		const home = (await response.json()) as HomeResponse;
		const section2 = home.sections.find((section) => section.number === 2);

		expect(section2).toEqual({
			number: 2,
			name: 'Sample Old Town',
			learned: 3,
			unlearned: 1,
			untouched: 6
		});
		api.close();
	});

	it('excludes marked-not-applicable and empty fields from every count', async () => {
		const api = createTestApi();
		await onboardLearner(api, { telegramId: 7004, firstName: 'Mei' });
		const { cookie } = await signIn(api, { telegramId: 7004, firstName: 'Mei' });

		const first = api.db
			.select()
			.from(topics)
			.where(eq(topics.sectionNumber, 2))
			.orderBy(topics.position)
			.get();

		api.db
			.update(topicFields)
			.set({ notApplicable: true })
			.where(and(eq(topicFields.topicId, first!.id), eq(topicFields.key, 'what')))
			.run();
		api.db
			.update(topicFields)
			.set({ text: '' })
			.where(and(eq(topicFields.topicId, first!.id), eq(topicFields.key, 'when')))
			.run();

		const response = await getHome(api, cookie);
		const home = (await response.json()) as HomeResponse;
		const section2 = home.sections.find((section) => section.number === 2);

		expect(section2?.untouched).toBe(8);
		api.close();
	});
});
