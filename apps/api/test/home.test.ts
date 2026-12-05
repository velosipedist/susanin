import { and, eq, inArray } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import type { Group, HomeResponse } from '@susanin/shared';
import { accounts, topics, topicFields } from '../src/db/schema';
import { writeTopicFieldStates } from '../src/store/field-states';
import { createTestApi, getHome, onboardLearner, signIn, type TestApi } from './helpers';

/** Empties every field in one section, making it unfilled without deleting it. */
function clearSectionFields(api: TestApi, sectionNumber: number): void {
	const topicIds = api.db
		.select({ id: topics.id })
		.from(topics)
		.where(eq(topics.sectionNumber, sectionNumber))
		.all()
		.map((topic) => topic.id);

	api.db
		.update(topicFields)
		.set({ text: '', notApplicable: false })
		.where(inArray(topicFields.topicId, topicIds))
		.run();
}

async function homeFor(
	api: ReturnType<typeof createTestApi>,
	telegramId: number,
	group: Group
): Promise<HomeResponse> {
	await onboardLearner(api, { telegramId, firstName: 'Mei', group });
	const { cookie } = await signIn(api, { telegramId, firstName: 'Mei' });
	const response = await getHome(api, cookie);
	expect(response.status).toBe(200);
	return (await response.json()) as HomeResponse;
}

describe('home over HTTP', () => {
	it('reads the account and its filled group sections from the database', async () => {
		const api = createTestApi();

		const home = await homeFor(api, 7001, 'B');

		expect(home.account).toEqual({ firstName: 'Mei', group: 'B' });
		expect(home.totalSections).toBe(5);
		expect(home.sections.map((section) => section.number)).toEqual([2]);
		expect(home.sections.every((section) => section.name.length > 0)).toBe(true);
		api.close();
	});

	it('omits an empty in-scope section but counts filled sections across every group', async () => {
		const api = createTestApi();
		clearSectionFields(api, 2);

		const home = await homeFor(api, 7005, 'B');

		expect(home.sections).toEqual([]);
		expect(home.totalSections).toBe(4);
		api.close();
	});

	it('reports a zero filled count when no section has authored content', async () => {
		const api = createTestApi();
		api.db.update(topicFields).set({ text: '', notApplicable: false }).run();

		const home = await homeFor(api, 7006, 'B');

		expect(home.sections).toEqual([]);
		expect(home.totalSections).toBe(0);
		api.close();
	});

	it('changes the scope sections when the group changes', async () => {
		const api = createTestApi();
		await onboardLearner(api, { telegramId: 7002, firstName: 'Mei', group: 'D' });
		const { cookie } = await signIn(api, { telegramId: 7002, firstName: 'Mei' });

		const response = await getHome(api, cookie);
		const home = (await response.json()) as HomeResponse;

		expect(home.account.group).toBe('D');
		expect(home.sections.map((section) => section.number)).toEqual([4]);
		api.close();
	});

	it('counts learned, unlearned and untouched authored fields per section', async () => {
		const api = createTestApi();
		await onboardLearner(api, { telegramId: 7003, firstName: 'Mei', group: 'B' });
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
		await onboardLearner(api, { telegramId: 7004, firstName: 'Mei', group: 'B' });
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
